/**
 * 動画の生成と見た目の確認を、ブラウザで行うローカル UI。
 *   npm run ui           → http://127.0.0.1:3939
 * できること: コース選択 → 生成（本番 / dry-run）→ ログ → 総集編の再生 → 数秒おきのコマ一覧 → チャプター表示。
 * 外部ライブラリなし。127.0.0.1 のみで待ち受ける。
 */
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { spawn, spawnSync, execFileSync, ChildProcess } from 'child_process';
import { parse as parseYaml } from 'yaml';
import { assertPublishable, buildArticles, createQiitaPr, slidePdfs, videoPack, writeReadme } from './lib/publish';

const PORT = Number(process.env.UI_PORT || 3939);
const ROOT = __dirname;
const REPO = path.resolve(ROOT, '..');
const ENGINE_EXE = process.env.AIVIS_ENGINE ||
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'AivisSpeech', 'AivisSpeech-Engine', 'run.exe');
const PROTECTED = new Set(['main', 'master']);
const COURSES = path.resolve(ROOT, '..', 'courses');
const OUTPUT = path.join(ROOT, 'output');
const FRAMES = path.join(OUTPUT, '_frames');
const ID_RE = /^[\w.-]+$/;

let job: { proc: ChildProcess; log: string; running: boolean; id: string } | null = null;

function send(res: http.ServerResponse, code: number, body: string | Buffer, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function listCourses(): string[] {
  return fs.readdirSync(COURSES).filter(f => f.endsWith('.yaml')).map(f => f.replace(/\.yaml$/, '')).sort();
}

function fileInfo(p: string) {
  return fs.existsSync(p) ? { exists: true, mtime: fs.statSync(p).mtimeMs } : { exists: false, mtime: 0 };
}

function duration(mp4: string): number {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4], { encoding: 'utf8' });
  return parseFloat(r.stdout) || 0;
}

function startJob(id: string, mode: 'real' | 'dry' | 'slides') {
  const args = ['run', 'course', '--', id];
  if (mode === 'real') args.push('--force', '--concat');
  else if (mode === 'slides') args.push('--slides-only');
  else args.push('--dry-run');
  const proc = spawn('npm.cmd', args, { cwd: ROOT, shell: true });
  job = { proc, log: `> npm ${args.join(' ')}\n`, running: true, id };
  const add = (b: Buffer) => { if (job) job.log += b.toString('utf8'); };
  proc.stdout?.on('data', add);
  proc.stderr?.on('data', add);
  proc.on('close', code => { if (job) { job.log += `\n=== 終了 (code ${code}) ===\n`; job.running = false; } });
}

function makeFrames(id: string, step: number): string[] {
  const mp4 = path.join(OUTPUT, `${id}_full.mp4`);
  const dir = path.join(FRAMES, id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const total = duration(mp4);
  const names: string[] = [];
  for (let t = 1; t < total; t += step) {
    const name = `t${String(Math.round(t)).padStart(5, '0')}.png`;
    spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(t), '-i', mp4, '-frames:v', '1', '-vf', 'scale=960:-1', path.join(dir, name)]);
    if (fs.existsSync(path.join(dir, name))) names.push(name);
  }
  return names;
}

/** slides/<id>/*.html を、スライド1枚ずつの画像にする（output/_slides/<id>/）。 */
async function makeSlideShots(id: string): Promise<{ lesson: string; files: string[] }[]> {
  const { chromium } = await import('@playwright/test');
  const course = parseYaml(fs.readFileSync(path.join(COURSES, `${id}.yaml`), 'utf-8')) as { lessons: { id: string; slide: string }[] };
  const outDir = path.join(OUTPUT, '_slides', id);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  const result: { lesson: string; files: string[] }[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    for (const lesson of course.lessons) {
      const html = path.resolve(REPO, lesson.slide.replace(/\.md$/i, '.html'));
      if (!fs.existsSync(html)) continue;
      await page.goto('file:///' + html.split(path.sep).join('/'));
      await page.waitForTimeout(800);
      await page.addStyleTag({ content: '.bespoke-marp-osc,.bespoke-progress-parent{display:none!important}' });
      const n = await page.evaluate(() => document.querySelectorAll('svg.bespoke-marp-slide').length);
      const files: string[] = [];
      for (let i = 0; i < n; i++) {
        const name = `${lesson.id}_${String(i + 1).padStart(2, '0')}.png`;
        await page.screenshot({ path: path.join(outDir, name) });
        files.push(name);
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(300);
      }
      result.push({ lesson: lesson.id, files });
    }
  } finally { await browser.close(); }
  return result;
}

function serveFile(req: http.IncomingMessage, res: http.ServerResponse, p: string, type: string) {
  if (!fs.existsSync(p)) return send(res, 404, 'not found', 'text/plain');
  const size = fs.statSync(p).size;
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? parseInt(m[1], 10) : 0;
    const end = m && m[2] ? parseInt(m[2], 10) : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    fs.createReadStream(p, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
    fs.createReadStream(p).pipe(res);
  }
}

// ---- 音声エンジン ----
function courseHost(id: string): string {
  const y = parseYaml(fs.readFileSync(path.join(COURSES, `${id}.yaml`), 'utf-8')) as { host?: string };
  return y.host || 'http://localhost:50021';
}

async function engineStatus(id: string) {
  const host = courseHost(id);
  try {
    const r = await fetch(`${host}/version`, { signal: AbortSignal.timeout(2000) });
    return { host, up: r.ok, version: r.ok ? await r.text() : '', canStart: false };
  } catch {
    const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(host);
    return { host, up: false, version: '', canStart: local && fs.existsSync(ENGINE_EXE) };
  }
}

// ---- Git / PR（force push・main への直接コミットは拒否）----
const git = (args: string[]) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: 'pipe' });
const gh = (args: string[]) => execFileSync('gh', args, { cwd: REPO, encoding: 'utf8', stdio: 'pipe' });

function gitState() {
  const branch = git(['branch', '--show-current']).trim();
  const files = git(['status', '--porcelain', '-uall']).split('\n').filter(Boolean)
    .map(l => ({ code: l.slice(0, 2), path: l.slice(3).replace(/^"|"$/g, '') }));
  let pr: unknown = null;
  try { pr = JSON.parse(gh(['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,url,state,baseRefName'])); } catch { /* gh 未ログインなど */ }
  let ahead = 0;
  try { ahead = Number(git(['rev-list', '--count', '@{u}..HEAD']).trim()); } catch { ahead = -1; } // -1: 未 push
  return { branch, files, pr, ahead, protected: PROTECTED.has(branch) };
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}

const BRANCH_RE = /^[\w][\w./-]{0,80}$/;

async function gitAction(action: string, body: Record<string, unknown>): Promise<unknown> {
  const st = gitState();
  if (action === 'commit') {
    const paths = Array.isArray(body.paths) ? (body.paths as string[]) : [];
    const message = String(body.message || '').trim();
    const branch = String(body.branch || '').trim();
    const known = new Set(st.files.map(f => f.path));
    if (!message) throw new Error('コミットメッセージが空です');
    if (paths.length === 0 || !paths.every(p => known.has(p))) throw new Error('対象ファイルが不正です');
    let target = st.branch;
    if (branch && branch !== st.branch) {
      if (!BRANCH_RE.test(branch) || PROTECTED.has(branch)) throw new Error('ブランチ名が不正です');
      git(['switch', '-c', branch]);
      target = branch;
    }
    if (PROTECTED.has(target)) throw new Error('main には直接コミットしません。新しいブランチ名を入れてください');
    git(['add', '--', ...paths]);
    return { out: git(['commit', '-m', message]) };
  }
  if (action === 'push') {
    if (st.protected) throw new Error('main は push しません');
    return { out: git(['push', '-u', 'origin', st.branch]) };
  }
  if (action === 'pr') {
    if (st.protected) throw new Error('main からは PR を作りません');
    const title = String(body.title || '').trim();
    const base = String(body.base || 'main');
    if (!title || !BRANCH_RE.test(base)) throw new Error('タイトルかベースが不正です');
    return { out: gh(['pr', 'create', '--base', base, '--head', st.branch, '--title', title, '--body', String(body.body || '')]) };
  }
  throw new Error('不明な操作です');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const p = url.pathname;
  const id = url.searchParams.get('id') || '';

  // DNS リバインディング対策: Host は自分自身だけ。更新系は独自ヘッダ必須（他サイトからの送信は、事前確認で止まる）
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host || '')) return send(res, 403, 'forbidden', 'text/plain');
  if (req.method === 'POST' && req.headers['x-ui'] !== '1') return send(res, 403, 'forbidden', 'text/plain');

  if (p === '/api/engine') {
    if (!ID_RE.test(id) || !listCourses().includes(id)) return send(res, 400, '{}');
    return send(res, 200, JSON.stringify(await engineStatus(id)));
  }
  if (p === '/api/engine/start' && req.method === 'POST') {
    const s = await engineStatus(id);
    if (!s.canStart) return send(res, 400, JSON.stringify({ error: '起動できません（すでに起動中、または手動起動が必要です）' }));
    spawn(ENGINE_EXE, [], { detached: true, stdio: 'ignore' }).unref();
    return send(res, 200, '{"ok":true}');
  }
  if (p === '/api/git') {
    try { return send(res, 200, JSON.stringify(gitState())); } catch (e) { return send(res, 500, JSON.stringify({ error: String(e) })); }
  }
  if (p.startsWith('/api/git/') && req.method === 'POST') {
    try { return send(res, 200, JSON.stringify(await gitAction(p.slice('/api/git/'.length), await readBody(req)))); }
    catch (e) {
      const err = e as { stderr?: string; message?: string };
      return send(res, 400, JSON.stringify({ error: (err.stderr || err.message || String(e)).toString() }));
    }
  }

  if (p === '/') return send(res, 200, fs.readFileSync(path.join(ROOT, 'ui', 'index.html')), 'text/html; charset=utf-8');
  if (p === '/api/courses') return send(res, 200, JSON.stringify(listCourses()));
  if (p === '/api/latest') {
    // 出力フォルダの更新が最も新しいコース（既定で選ぶ）
    const m = (c: string) => Math.max(fileInfo(path.join(OUTPUT, c)).mtime, fileInfo(path.join(OUTPUT, `${c}_full.mp4`)).mtime);
    const latest = listCourses().sort((a, b) => m(b) - m(a))[0] || '';
    return send(res, 200, JSON.stringify({ latest }));
  }

  if (p === '/api/status') {
    if (id && !ID_RE.test(id)) return send(res, 400, '{}');
    const chaptersPath = path.join(OUTPUT, `${id}_chapters.txt`);
    const frameDir = path.join(FRAMES, id);
    return send(res, 200, JSON.stringify({
      running: !!job?.running, jobId: job?.id || null, log: job?.log || '',
      video: fileInfo(path.join(OUTPUT, `${id}_full.mp4`)),
      chapters: fs.existsSync(chaptersPath) ? fs.readFileSync(chaptersPath, 'utf8') : '',
      frames: fs.existsSync(frameDir) ? fs.readdirSync(frameDir).filter(f => f.endsWith('.png')).sort() : [],
      shots: fs.existsSync(path.join(OUTPUT, '_slides', id)) ? fs.readdirSync(path.join(OUTPUT, '_slides', id)).filter(f => f.endsWith('.png')).sort() : [],
      lessons: fs.existsSync(path.join(OUTPUT, id)) ? fs.readdirSync(path.join(OUTPUT, id)).filter(f => f.endsWith('.mp4')).map(f => f.replace(/\.mp4$/, '')).sort() : [],
    }));
  }

  if (p === '/api/run' && req.method === 'POST') {
    if (!ID_RE.test(id) || !listCourses().includes(id)) return send(res, 400, '{"error":"bad id"}');
    if (job?.running) return send(res, 409, '{"error":"実行中です"}');
    const m = url.searchParams.get('mode');
    startJob(id, m === 'dry' ? 'dry' : m === 'slides' ? 'slides' : 'real');
    return send(res, 200, '{"ok":true}');
  }

  // ---- 配信（Qiita・GitHub・動画の一式）。push・PR は、許可リストのリポジトリだけ ----
  if (p.startsWith('/api/publish/') && req.method === 'POST') {
    if (!ID_RE.test(id) || !listCourses().includes(id)) return send(res, 400, '{"error":"bad id"}');
    const fail = (e: unknown) => {
      const err = e as { stderr?: string; message?: string };
      return send(res, 400, JSON.stringify({ error: (err.stderr || err.message || String(e)).toString() }));
    };
    try {
      assertPublishable(id);
      if (p === '/api/publish/articles') {
        // 画像が無ければ、スライドを画像にしてから作る
        if (!fs.existsSync(path.join(OUTPUT, '_slides', id))) await makeSlideShots(id);
        const arts = buildArticles(id).map((a) => ({
          slug: a.slug, title: a.title, tags: a.tags, qa: a.qa, chars: a.markdown.replace(/\s/g, '').length,
          images: a.images.map((i) => i.name), markdown: a.markdown,
        }));
        return send(res, 200, JSON.stringify({ articles: arts }));
      }
      if (p === '/api/publish/qiita-pr') {
        const body = await readBody(req);
        return send(res, 200, JSON.stringify(createQiitaPr(id, String(body.slug || ''))));
      }
      if (p === '/api/publish/readme') {
        if (!fs.existsSync(path.join(OUTPUT, '_slides', id))) await makeSlideShots(id);
        return send(res, 200, JSON.stringify(writeReadme(id)));
      }
      if (p === '/api/publish/slidepdf') return send(res, 200, JSON.stringify({ decks: slidePdfs(id) }));
      if (p === '/api/publish/videopack') return send(res, 200, JSON.stringify(videoPack(id)));
    } catch (e) { return fail(e); }
  }

  // 動画にする前の確認用: スライド HTML を1枚ずつ画像にする
  if (p === '/api/slideshots' && req.method === 'POST') {
    if (!ID_RE.test(id) || !listCourses().includes(id)) return send(res, 400, '{"error":"bad id"}');
    try { return send(res, 200, JSON.stringify({ shots: await makeSlideShots(id) })); }
    catch (e) { return send(res, 500, JSON.stringify({ error: String(e) })); }
  }
  if (p === '/slideshot') {
    const f = url.searchParams.get('f') || '';
    if (!ID_RE.test(id) || !/^[\w.-]+\.png$/.test(f)) return send(res, 400, '');
    return serveFile(req, res, path.join(OUTPUT, '_slides', id, f), 'image/png');
  }

  if (p === '/api/frames' && req.method === 'POST') {
    if (!ID_RE.test(id)) return send(res, 400, '{}');
    if (!fs.existsSync(path.join(OUTPUT, `${id}_full.mp4`))) return send(res, 404, '{"error":"総集編がありません。先に生成してください"}');
    const step = Math.min(120, Math.max(3, Number(url.searchParams.get('step')) || 15));
    return send(res, 200, JSON.stringify({ frames: makeFrames(id, step) }));
  }

  if (p === '/pdf') {
    const f = url.searchParams.get('f') || '';
    if (!ID_RE.test(id) || !/^[\w.-]+\.pdf$/.test(f)) return send(res, 400, '');
    return serveFile(req, res, path.join(OUTPUT, '_publish', id, f), 'application/pdf');
  }
  if (p === '/chapters') {
    if (!ID_RE.test(id)) return send(res, 400, '');
    const f = path.join(OUTPUT, `${id}_chapters.txt`);
    return fs.existsSync(f) ? send(res, 200, fs.readFileSync(f), 'text/plain; charset=utf-8') : send(res, 404, 'not found', 'text/plain');
  }
  if (p === '/lesson') {
    const l = url.searchParams.get('l') || '';
    if (!ID_RE.test(id) || !ID_RE.test(l)) return send(res, 400, '');
    return serveFile(req, res, path.join(OUTPUT, id, `${l}.mp4`), 'video/mp4');
  }
  if (p === '/video') {
    if (!ID_RE.test(id)) return send(res, 400, '');
    return serveFile(req, res, path.join(OUTPUT, `${id}_full.mp4`), 'video/mp4');
  }
  if (p === '/frame') {
    const f = url.searchParams.get('f') || '';
    if (!ID_RE.test(id) || !/^t\d+\.png$/.test(f)) return send(res, 400, '');
    return serveFile(req, res, path.join(FRAMES, id, f), 'image/png');
  }
  send(res, 404, 'not found', 'text/plain');
});

server.listen(PORT, '127.0.0.1', () => console.log(`動画ツール UI: http://127.0.0.1:${PORT}`));

