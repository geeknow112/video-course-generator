/**
 * 動画の生成と見た目の確認を、ブラウザで行うローカル UI。
 *   npm run ui           → http://127.0.0.1:3939
 * できること: コース選択 → 生成（本番 / dry-run）→ ログ → 総集編の再生 → 数秒おきのコマ一覧 → チャプター表示。
 * 外部ライブラリなし。127.0.0.1 のみで待ち受ける。
 */
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { spawn, spawnSync, ChildProcess } from 'child_process';

const PORT = Number(process.env.UI_PORT || 3939);
const ROOT = __dirname;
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

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const p = url.pathname;
  const id = url.searchParams.get('id') || '';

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
<h1>動画ツール（生成・確認）</h1>
<div class="row">
  <select id="course"></select>
  <button class="primary" id="real">生成（--force --concat）</button>
  <button id="dry">dry-run（音声エンジン不要）</button>
  <span id="state" class="muted"></span>
</div>
<h2>ログ</h2><pre id="log">（まだ実行していません）</pre>
<h2>総集編</h2>
<video id="video" controls></video>
<h2>チャプター</h2><pre id="chapters">（なし）</pre>
<h2>コマ一覧</h2>
<div class="row"><label>間隔 <input id="step" type="number" value="15" min="3" max="120" style="width:70px"> 秒</label>
<button id="mk">コマを書き出す</button><span class="muted">字幕の切れ・余白・図の崩れを目で確認します</span></div>
<div class="grid" id="grid" style="margin-top:12px"></div>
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
async function run(mode){const r=await j('/api/run?id='+encodeURIComponent(id())+'&mode='+mode,{method:'POST'});if(r.error)alert(r.error);refresh()}
$('real').onclick=()=>run('real'); $('dry').onclick=()=>run('dry'); $('course').onchange=()=>{lastMtime=0;refresh(true)};
$('mk').onclick=async()=>{$('mk').disabled=true;$('mk').textContent='書き出し中…';
  const r=await j('/api/frames?id='+encodeURIComponent(id())+'&step='+$('step').value,{method:'POST'});if(r.error)alert(r.error);
  $('mk').disabled=false;$('mk').textContent='コマを書き出す';refresh()};
setInterval(()=>refresh(false),2000); init();
</script></body></html>`;
