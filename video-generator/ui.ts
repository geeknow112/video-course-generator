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

function startJob(id: string, mode: 'real' | 'dry') {
  const args = ['run', 'course', '--', id];
  if (mode === 'real') args.push('--force', '--concat');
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

  if (p === '/') return send(res, 200, PAGE, 'text/html; charset=utf-8');
  if (p === '/api/courses') return send(res, 200, JSON.stringify(listCourses()));

  if (p === '/api/status') {
    if (id && !ID_RE.test(id)) return send(res, 400, '{}');
    const chaptersPath = path.join(OUTPUT, `${id}_chapters.txt`);
    const frameDir = path.join(FRAMES, id);
    return send(res, 200, JSON.stringify({
      running: !!job?.running, jobId: job?.id || null, log: job?.log || '',
      video: fileInfo(path.join(OUTPUT, `${id}_full.mp4`)),
      chapters: fs.existsSync(chaptersPath) ? fs.readFileSync(chaptersPath, 'utf8') : '',
      frames: fs.existsSync(frameDir) ? fs.readdirSync(frameDir).filter(f => f.endsWith('.png')).sort() : [],
    }));
  }

  if (p === '/api/run' && req.method === 'POST') {
    if (!ID_RE.test(id) || !listCourses().includes(id)) return send(res, 400, '{"error":"bad id"}');
    if (job?.running) return send(res, 409, '{"error":"実行中です"}');
    startJob(id, url.searchParams.get('mode') === 'dry' ? 'dry' : 'real');
    return send(res, 200, '{"ok":true}');
  }

  if (p === '/api/frames' && req.method === 'POST') {
    if (!ID_RE.test(id)) return send(res, 400, '{}');
    if (!fs.existsSync(path.join(OUTPUT, `${id}_full.mp4`))) return send(res, 404, '{"error":"総集編がありません。先に生成してください"}');
    const step = Math.min(120, Math.max(3, Number(url.searchParams.get('step')) || 15));
    return send(res, 200, JSON.stringify({ frames: makeFrames(id, step) }));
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

const PAGE = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>動画ツール</title>
<style>
:root{color-scheme:dark}
body{margin:0;background:#0f172a;color:#e2e8f0;font:15px/1.6 'Yu Gothic','Meiryo',sans-serif;padding:20px 28px}
h1{font-size:20px;margin:0 0 14px} h2{font-size:15px;margin:22px 0 8px;color:#7dd3fc}
select,button,input{background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:6px;padding:7px 14px;font:inherit}
button{cursor:pointer} button.primary{background:#0284c7;border-color:#0284c7} button:disabled{opacity:.4;cursor:default}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
pre{background:#020617;border:1px solid #334155;border-radius:8px;padding:12px;max-height:280px;overflow:auto;white-space:pre-wrap;margin:0}
video{width:100%;max-width:960px;border-radius:8px;background:#000}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}
.grid figure{margin:0;cursor:pointer} .grid img{width:100%;border-radius:6px;border:1px solid #334155} .grid figcaption{font-size:12px;color:#94a3b8}
#big{position:fixed;inset:0;background:#000d;display:none;align-items:center;justify-content:center} #big img{max-width:96vw;max-height:96vh}
.muted{color:#94a3b8;font-size:13px}
</style></head><body>
<h1>動画ツール（準備・生成・確認・公開）</h1>
<h2>1. 音声エンジン</h2>
<div class="row"><span id="engine" class="muted">確認中…</span><button id="estart" style="display:none">エンジンを起動</button></div>
<h2>2. 生成</h2>
<div class="row">
  <select id="course"></select>
  <button class="primary" id="real">生成（--force --concat）</button>
  <button id="dry">dry-run（音声エンジン不要）</button>
  <span id="state" class="muted"></span>
</div>
<pre id="log">（まだ実行していません）</pre>
<h2>3. 総集編</h2>
<video id="video" controls></video>
<h2>チャプター</h2><pre id="chapters">（なし）</pre>
<h2>コマ一覧</h2>
<div class="row"><label>間隔 <input id="step" type="number" value="15" min="3" max="120" style="width:70px"> 秒</label>
<button id="mk">コマを書き出す</button><span class="muted">字幕の切れ・余白・図の崩れを目で確認します</span></div>
<div class="grid" id="grid" style="margin-top:12px"></div>
<h2>4. 公開（コミット → push → PR）</h2>
<div class="muted" id="gstate">確認中…</div>
<div id="gfiles" style="margin:8px 0"></div>
<div class="row" style="margin-bottom:8px"><input id="gbranch" placeholder="新しいブランチ名（main のときは必須）" style="width:320px"></div>
<div class="row" style="margin-bottom:8px"><input id="gmsg" placeholder="コミットメッセージ" style="width:560px"><button id="gcommit">コミット</button></div>
<div class="row" style="margin-bottom:8px"><button id="gpush">push</button><span class="muted">main への直接コミット・push、force push はできません</span></div>
<div class="row" style="margin-bottom:8px"><input id="ptitle" placeholder="PR タイトル" style="width:420px"><input id="pbase" value="main" style="width:120px"></div>
<textarea id="pbody" placeholder="PR 本文" rows="5" style="width:560px;background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:6px;padding:8px;font:inherit"></textarea>
<div class="row" style="margin-top:8px"><button id="gpr">PR を作成</button></div>
<pre id="gout" style="margin-top:10px;display:none"></pre>
<div id="big"><img></div>
<script>
const $=id=>document.getElementById(id); let busy=false, lastMtime=0;
const id=()=>$('course').value;
async function j(u,o){const r=await fetch(u,o);return r.json()}
async function init(){const c=await j('/api/courses');$('course').innerHTML=c.map(x=>'<option>'+x+'</option>').join('');
  const q=new URLSearchParams(location.search).get('id'); if(q&&c.includes(q))$('course').value=q; refresh(true)}
async function refresh(force){
  const s=await j('/api/status?id='+encodeURIComponent(id()));
  busy=s.running; $('real').disabled=$('dry').disabled=busy;
  $('state').textContent=busy?'実行中: '+s.jobId:(s.video.exists?'総集編あり':'総集編なし');
  if(s.log){const el=$('log'),bottom=el.scrollTop+el.clientHeight>=el.scrollHeight-20;el.textContent=s.log;if(bottom)el.scrollTop=el.scrollHeight}
  if(s.video.exists&&(force||s.video.mtime!==lastMtime)){lastMtime=s.video.mtime;$('video').src='/video?id='+encodeURIComponent(id())+'&v='+s.video.mtime}
  $('chapters').textContent=s.chapters||'（なし）';
  showFrames(s.frames);
}
function showFrames(f){const k=$('grid').dataset.k||'';const key=id()+f.join();if(k===key)return;$('grid').dataset.k=key;
  $('grid').innerHTML=f.map(n=>{const t=parseInt(n.slice(1));const m=Math.floor(t/60),s=t%60;
    return '<figure data-f="'+n+'"><img loading="lazy" src="/frame?id='+encodeURIComponent(id())+'&f='+n+'&v='+Date.now()+'"><figcaption>'+m+':'+String(s).padStart(2,'0')+'</figcaption></figure>'}).join('')}
$('grid').onclick=e=>{const f=e.target.closest('figure');if(!f)return;const t=parseInt(f.dataset.f.slice(1));
  $('video').currentTime=t; $('big').querySelector('img').src=f.querySelector('img').src; $('big').style.display='flex'}
$('big').onclick=()=>$('big').style.display='none';
const post=(u,b)=>j(u,{method:'POST',headers:{'X-UI':'1','Content-Type':'application/json'},body:JSON.stringify(b||{})});
async function run(mode){const r=await post('/api/run?id='+encodeURIComponent(id())+'&mode='+mode);if(r.error)alert(r.error);refresh()}
async function engine(){const e=await j('/api/engine?id='+encodeURIComponent(id()));
  $('engine').textContent=e.up?('起動中: '+e.host+' (v'+e.version.replace(/"/g,'')+')'):('停止中: '+e.host);
  $('estart').style.display=e.canStart?'':'none'}
$('estart').onclick=async()=>{$('estart').disabled=true;const r=await post('/api/engine/start?id='+encodeURIComponent(id()));if(r.error)alert(r.error);
  for(let i=0;i<30;i++){await new Promise(r=>setTimeout(r,2000));await engine();if($('estart').style.display==='none')break}$('estart').disabled=false};
let gs=null;
async function gitRefresh(){gs=await j('/api/git');if(gs.error){$('gstate').textContent=gs.error;return}
  const pr=(gs.pr&&gs.pr.length)?gs.pr.map(x=>'PR #'+x.number+' '+x.state+' '+x.url).join(' / '):'PR なし';
  $('gstate').textContent='ブランチ: '+gs.branch+(gs.protected?'（保護: 直接コミット不可）':'')+' / 未 push: '+(gs.ahead<0?'未公開ブランチ':gs.ahead+'件')+' / '+pr;
  $('gfiles').innerHTML=gs.files.length?gs.files.map((f,i)=>'<label style="display:block"><input type="checkbox" data-i="'+i+'"'+(f.code==='??'?'':' checked')+'> <span class="muted">'+f.code+'</span> '+f.path.replace(/</g,'&lt;')+'</label>').join(''):'<span class="muted">変更なし</span>'}
const gout=t=>{$('gout').style.display='block';$('gout').textContent=t};
async function gact(a,b,ask){if(ask&&!confirm(ask))return;const r=await post('/api/git/'+a,b);gout(r.error?'エラー: '+r.error:(r.out||'完了'));gitRefresh()}
$('gcommit').onclick=()=>{const paths=[...document.querySelectorAll('#gfiles input:checked')].map(c=>gs.files[c.dataset.i].path);
  gact('commit',{paths,message:$('gmsg').value,branch:$('gbranch').value},'選択した '+paths.length+' 件をコミットします。よろしいですか？')};
$('gpush').onclick=()=>gact('push',{},'ブランチ '+gs.branch+' を push します。よろしいですか？');
$('gpr').onclick=()=>gact('pr',{title:$('ptitle').value,base:$('pbase').value,body:$('pbody').value},'PR を作成します（外部に公開されます）。よろしいですか？');
$('real').onclick=()=>run('real'); $('dry').onclick=()=>run('dry'); $('course').onchange=()=>{lastMtime=0;refresh(true)};
$('mk').onclick=async()=>{$('mk').disabled=true;$('mk').textContent='書き出し中…';
  const r=await post('/api/frames?id='+encodeURIComponent(id())+'&step='+$('step').value);if(r.error)alert(r.error);
  $('mk').disabled=false;$('mk').textContent='コマを書き出す';refresh()};
$('course').addEventListener('change',engine);
setInterval(()=>refresh(false),2000); setInterval(engine,10000); init().then(()=>{engine();gitRefresh()});
</script></body></html>`;
