/**
 * スライド HTML + 音声 + タイミング → MP4。
 *
 * スライドを1枚ずつ画像にし、音声のタイミングに合わせて 1/30 秒単位のコマ数で並べる。
 * 以前は Playwright で実時間で録画していたため、ページ読み込みの待ちや切り替えの待ちが積み重なり、
 * レクチャーによって数秒〜十数秒、スライドと音声がずれていた（#77）。
 * ffmpeg のパスは tools.ts が解決するので、ここに絶対パスは書かない。
 */

import { chromium } from '@playwright/test';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SlideTimings } from './prepare';
import { resolveFfmpeg } from './tools';
import { BG_LOOP_SEC, ensureBackground } from './background';

export const FPS = 30;

export interface RenderOptions {
  htmlPath: string;
  wavPath: string;
  timings: SlideTimings;
  outputPath: string;
  /** 進捗を出すか。バッチ実行では抑制する。 */
  verbose?: boolean;
}

/** WAV（PCM）の長さ（秒）を、ヘッダーから読む。 */
export function wavDuration(wavPath: string): number {
  const buf = fs.readFileSync(wavPath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`WAV ではありません: ${wavPath}`);
  }
  let pos = 12;
  let byteRate = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') byteRate = buf.readUInt32LE(pos + 16);
    if (id === 'data') {
      if (!byteRate) throw new Error(`WAV の fmt がありません: ${wavPath}`);
      return Math.min(size, buf.length - pos - 8) / byteRate;
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error(`WAV の data がありません: ${wavPath}`);
}

/**
 * スライドごとのコマ数を決める。
 * 切り替わりの時刻は、累積の時刻を丸めて決める（スライドごとに丸めると端数が積み重なるため）。
 * 最後のスライドは、音声の終わりまで表示する。
 */
export function frameCounts(timings: SlideTimings, audioSeconds: number, fps = FPS): number[] {
  const n = timings.slides.length;
  const boundaries = [0];
  let t = 0;
  for (let i = 0; i < n - 1; i++) {
    t += timings.slides[i].duration + timings.silence_duration;
    boundaries.push(t);
  }
  boundaries.push(Math.max(audioSeconds, t + 1 / fps));
  const frames = boundaries.map((b) => Math.round(b * fps));
  return frames.slice(1).map((f, i) => Math.max(1, f - frames[i]));
}

/** 1枚のスライドの撮影結果。箇条書きが順に出るスライドは、steps に「k 個目まで出た状態」が入る。 */
export interface CapturedSlide {
  /** 最初の状態（箇条書きは全部隠れている）。順に出ないスライドは、これが唯一の絵。 */
  base: string;
  /** 箇条書きが順に出るときだけ。k 番目の項目が出てくる途中のコマ（薄い→濃い）。 */
  fades: string[][];
  /** k 個目まで出た後の絵（最後は全部出た状態）。 */
  steps: string[];
  /** 箇条書き各項目の文字（読み上げとの突き合わせ用）。 */
  items: string[];
}

/** 箇条書きを順に出す効果を使うか。環境変数 COURSE_NO_REVEAL=1 で止められる。 */
const FADE_FRAMES = 6;
const revealEnabled = () => process.env.COURSE_NO_REVEAL !== '1';
/** スライドを透明にして、動く背景の動画に重ねるか。COURSE_NO_BG=1 で止められる（従来の静止画の背景）。 */
const bgEnabled = () => process.env.COURSE_NO_BG !== '1';
const shot = (page: import('@playwright/test').Page, file: string) => page.screenshot({ path: file, omitBackground: bgEnabled() });

/** スライドを1枚ずつ PNG にする。箇条書きが2個以上あるスライドは、1個ずつ出る途中の絵も撮る。 */
async function captureSlides(htmlPath: string, expected: number, tempDir: string, verbose: boolean): Promise<CapturedSlide[]> {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, locale: 'ja-JP' });

  try {
    await page.goto(`file://${htmlPath.split(path.sep).join('/')}`);
    await page.waitForLoadState('networkidle');

    // Marp の bespoke テンプレートは、ページ送りの操作バー（Page 1 of 13 など）を画面下に出す。
    // スクリーンショットに写り込むため、隠してから撮る
    await page.addStyleTag({ content: '.bespoke-marp-osc { display: none !important; }' });
    if (bgEnabled()) {
      // 背景は、動く背景の動画に任せる。スライドは透明にする
      await page.addStyleTag({ content: 'html, body, svg.bespoke-marp-slide, section { background: transparent !important; }' });
    }

    // 背景画像（![bg]）のあるスライドは、Marp が section を3つ作るため、id のある section だけ数える
    const slideCount = await page.evaluate(() => document.querySelectorAll('section[id]').length);
    if (verbose) console.log(`    HTML のスライド数: ${slideCount} / タイミングの件数: ${expected}`);
    if (slideCount !== expected) {
      // 枚数が合わないまま作ると、途中から別のスライドを映しながら話す動画になる
      throw new Error(
        `スライド数(${slideCount})とタイミングの件数(${expected})が一致しません。` +
          '台本の --- 区切りとスライドの枚数を合わせてください。'
      );
    }

    const setLi = (index: number, k: number, opacity: number, shift: number) =>
      page.evaluate(
        ({ index, k, opacity, shift }) => {
          const li = document.querySelectorAll('section[id]')[index].querySelectorAll('li')[k] as HTMLElement;
          li.style.opacity = String(opacity);
          li.style.transform = shift ? `translateX(${shift}px)` : 'none';
        },
        { index, k, opacity, shift }
      );

    const slides: CapturedSlide[] = [];
    for (let i = 0; i < slideCount; i++) {
      if (i > 0) await page.keyboard.press('ArrowRight');
      // 切り替えのアニメーションと描画が落ち着くまで待つ
      await page.waitForTimeout(400);
      const name = String(i + 1).padStart(3, '0');
      const liCount = revealEnabled()
        ? await page.evaluate((index) => document.querySelectorAll('section[id]')[index].querySelectorAll('li').length, i)
        : 0;

      if (liCount < 2) {
        const png = path.join(tempDir, `s${name}.png`);
        await shot(page, png);
        slides.push({ base: png, fades: [], steps: [], items: [] });
        continue;
      }

      // 箇条書きを全部隠した状態から、1個ずつ出す
      const items: string[] = await page.evaluate(
        (index) => Array.from(document.querySelectorAll('section[id]')[index].querySelectorAll('li')).map((li) => (li as HTMLElement).innerText),
        i
      );
      for (let k = 0; k < liCount; k++) await setLi(i, k, 0, 0);
      const base = path.join(tempDir, `s${name}_0.png`);
      await shot(page, base);
      const fades: string[][] = [];
      const steps: string[] = [];
      for (let k = 0; k < liCount; k++) {
        const fr: string[] = [];
        for (let f = 1; f <= FADE_FRAMES; f++) {
          const t = f / (FADE_FRAMES + 1);
          await setLi(i, k, t, Math.round((1 - t) * -48));
          const fp = path.join(tempDir, `s${name}_f${k}_${f}.png`);
          await shot(page, fp);
          fr.push(fp);
        }
        fades.push(fr);
        await setLi(i, k, 1, 0);
        const sp = path.join(tempDir, `s${name}_${k + 1}.png`);
        await shot(page, sp);
        steps.push(sp);
      }
      slides.push({ base, fades, steps, items });
    }
    return slides;
  } finally {
    await page.close();
    await browser.close();
  }
}

/** 静止画を、決めたコマ数ぶんだけの動画にする（音声なし）。 */
interface BgRef {
  file: string;
  /** この区間の頭が、動画全体の何コマ目か（背景のループの位置を、つなぎ目なく進めるため）。 */
  startFrame: number;
}

/** 背景の動画の、入力引数（ループ・開始位置つき）。 */
function bgInputArgs(bg: BgRef): string[] {
  const start = ((bg.startFrame / FPS) % BG_LOOP_SEC).toFixed(3);
  return ['-ss', start, '-stream_loop', '-1', '-i', bg.file];
}

function encodeStill(png: string, frames: number, out: string, bg?: BgRef): void {
  if (bg) {
    execFileSync(
      resolveFfmpeg(),
      [
        '-y', '-loglevel', 'error',
        ...bgInputArgs(bg),
        '-loop', '1', '-framerate', String(FPS), '-i', png,
        '-filter_complex', '[0:v][1:v]overlay=format=auto:shortest=1,format=yuv420p',
        '-frames:v', String(frames),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-bf', '0',
        '-r', String(FPS), '-an',
        out,
      ],
      { stdio: 'pipe' }
    );
    return;
  }
  execFileSync(
    resolveFfmpeg(),
    [
      '-y', '-loglevel', 'error',
      '-loop', '1', '-framerate', String(FPS), '-i', png,
      '-frames:v', String(frames),
      // コマの途中にキーフレームを入れない（画質の揺れを、切り替わりと見誤らないため）
      '-c:v', 'libx264', '-tune', 'stillimage', '-g', String(frames),
      '-pix_fmt', 'yuv420p', '-r', String(FPS), '-an',
      out,
    ],
    { stdio: 'pipe' }
  );
}

/** 連番の PNG（f01.png …）を、そのままのコマ数で動画にする（音声なし）。 */
function encodeSequence(pngs: string[], out: string, bg?: BgRef): void {
  const dir = path.dirname(pngs[0]);
  const prefix = path.join(dir, `seq_${path.basename(out, '.mp4')}_`);
  pngs.forEach((p, i) => fs.copyFileSync(p, `${prefix}${String(i + 1).padStart(3, '0')}.png`));
  if (bg) {
    execFileSync(
      resolveFfmpeg(),
      [
        '-y', '-loglevel', 'error',
        ...bgInputArgs(bg),
        '-framerate', String(FPS), '-i', `${prefix}%03d.png`,
        // 連番は有限なので、最後のコマを数コマ複製して、重ねる側が先に尽きて1コマ欠けるのを防ぐ
        '-filter_complex', '[1:v]tpad=stop_mode=clone:stop=4[f];[0:v][f]overlay=format=auto:shortest=1,format=yuv420p',
        '-frames:v', String(pngs.length),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-bf', '0',
        '-r', String(FPS), '-an',
        out,
      ],
      { stdio: 'pipe' }
    );
    return;
  }
  execFileSync(
    resolveFfmpeg(),
    [
      '-y', '-loglevel', 'error',
      '-framerate', String(FPS), '-i', `${prefix}%03d.png`,
      '-frames:v', String(pngs.length),
      '-c:v', 'libx264', '-tune', 'stillimage', '-g', String(pngs.length),
      '-pix_fmt', 'yuv420p', '-r', String(FPS), '-an',
      out,
    ],
    { stdio: 'pipe' }
  );
}

const normalize = (t: string) => t.replace(/[\s、。，．,.:：「」『』（）()・\-－ー]/g, '');

/** 2つの文字列が、どれだけ重なるか（文字2つ組の一致率、0〜1）。 */
function overlapScore(a: string, b: string): number {
  const grams = (t: string) => new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2)));
  const ga = grams(a);
  const gb = grams(b);
  if (ga.size === 0) return 0;
  let hit = 0;
  ga.forEach((g) => { if (gb.has(g)) hit++; });
  return hit / ga.size;
}

/**
 * 箇条書きの各項目を、読み上げのどこで話すかを探し、その語を読み始める時刻（スライド先頭からの秒）を返す。
 * まず項目の見出し語（「：」の前）を含む文を探し、その文の中の語の位置を、文字数の比で時刻に直す
 * （「一つ目は、常に検証すること」なら、「常に検証」は文の頭ではなく、途中で読む）。
 * 見つからない項目があれば null（呼び出し側が、等間隔にする）。
 * pageSeconds は、そのページの音声の長さ（最後の文の長さを出すのに使う）。
 */
export function matchRevealSeconds(
  items: string[],
  sentences: { start: number; text: string; reveal?: boolean }[],
  pageSeconds?: number
): number[] | null {
  if (sentences.length === 0) return null;
  // 台本に目印（▶）があれば、推定せず、その位置をそのまま使う。数が合わなければ使えない
  const marks = sentences.filter((s) => s.reveal).map((s) => s.start);
  if (marks.length > 0) return marks.length === items.length ? marks : null;
  const secs: number[] = [];
  for (const item of items) {
    const key = normalize(item.split(/[：:]/)[0]);
    if (!key) return null;
    let idx = sentences.findIndex((s) => normalize(s.text).includes(key));
    let offsetRatio = 0;
    if (idx >= 0) {
      const t = normalize(sentences[idx].text);
      offsetRatio = t.indexOf(key) / Math.max(1, t.length);
    } else {
      const full = normalize(item);
      let best = -1;
      let bestScore = 0;
      sentences.forEach((s, i) => {
        const sc = overlapScore(full, normalize(s.text));
        if (sc > bestScore) { bestScore = sc; best = i; }
      });
      if (bestScore < 0.3) return null;
      idx = best;
    }
    const start = sentences[idx].start;
    const end = idx + 1 < sentences.length ? sentences[idx + 1].start : pageSeconds ?? start;
    secs.push(start + Math.max(0, end - start) * offsetRatio);
  }
  return secs;
}

/**
 * 1枚のスライドの、時間の割り振り。
 * 読み上げの文の位置が分かれば、項目の話し始めの少し前に出す。分からなければ、
 * スライドの長さの 20% から 85% の間に、等間隔で1個ずつ出す。
 * 短すぎて割り振れないときは null（最後の状態を、そのまま映す）。
 */
export function revealPlan(
  totalFrames: number,
  items: string[],
  sentences?: { start: number; text: string; reveal?: boolean }[]
): { start: number; hold: number }[] | null {
  const n = items.length;
  if (n < 2) return null;
  const secs = sentences ? matchRevealSeconds(items, sentences, totalFrames / FPS) : null;
  let starts: number[];
  if (secs) {
    const lead = 0.25; // 語を読み始める少し前に出す（秒）。動きに約0.2秒かかるため
    starts = secs.map((t) => Math.max(1, Math.round((t - lead) * FPS)));
    // 同じ文に当たった項目や、近すぎる項目は、少しずつずらす
    for (let k = 1; k < n; k++) starts[k] = Math.max(starts[k], starts[k - 1] + FADE_FRAMES + 8);
  } else {
    starts = Array.from({ length: n }, (_, k) => Math.round(totalFrames * (0.2 + 0.65 * (k / n))));
  }
  const plan = starts.map((st, k) => ({
    start: st,
    hold: (k + 1 < n ? starts[k + 1] : totalFrames) - st - FADE_FRAMES,
  }));
  if (starts[0] < 1 || plan.some((p) => p.hold < 1)) return null;
  return plan;
}

/** 出来上がった動画で、画面が切り替わった時刻（秒）を調べる。 */
function sceneCuts(file: string): number[] {
  const r = spawnSync(
    resolveFfmpeg(),
    ['-hide_banner', '-i', file, '-vf', "select='gt(scene,0.004)',showinfo", '-an', '-f', 'null', '-'],
    { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 }
  );
  return [...(r.stderr ?? '').matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
}

/**
 * 予定の切り替わり（絵が変わる境目）が、実際の動画で1コマ以内にあるかを確かめる。
 * 同じ絵が続く境目は、切り替わりが無くてよい。
 */
export function checkSync(starts: number[], changed: boolean[], cuts: number[], fps = FPS): string[] {
  const slack = 1 / fps + 0.002;
  const issues: string[] = [];
  starts.forEach((t, i) => {
    if (i === 0 || !changed[i]) return;
    if (!cuts.some((c) => Math.abs(c - t) <= slack)) {
      issues.push(`${i + 1}枚目の切り替わりが、予定（${t.toFixed(3)}秒）から1コマ以内にありません`);
    }
  });
  return issues;
}

/** 出来上がった動画の長さが、並べたコマ数と一致するか（1コマ以内）。 */
function checkFrameTotal(expectedFrames: number, file: string, parts: { seg: string; n: number }[] = []): string[] {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file], { encoding: 'utf-8' });
  const sec = Number((r.stdout ?? '').trim());
  if (!sec) return ['動画の長さを読めませんでした'];
  const diff = Math.abs(sec * FPS - expectedFrames);
  if (diff <= 1.5) return [];
  const out = [`動画のコマ数(${Math.round(sec * FPS)})が、並べた数(${expectedFrames})と合いません`];
  // どの区間が足りないかを調べて、原因をその場で分かるようにする
  parts.forEach((p, i) => {
    const r2 = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', p.seg], { encoding: 'utf-8' });
    const got = Number((r2.stdout ?? '').trim());
    if (got !== p.n) out.push(`  区間${i + 1}: 予定 ${p.n} コマ → 実際 ${got} コマ`);
  });
  return out;
}

export async function renderLessonVideo(options: RenderOptions): Promise<void> {
  const { htmlPath, wavPath, timings, outputPath, verbose = false } = options;

  if (!fs.existsSync(htmlPath)) throw new Error(`スライド HTML がありません: ${htmlPath}`);
  if (!fs.existsSync(wavPath)) throw new Error(`音声 WAV がありません: ${wavPath}`);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'course-render-'));

  try {
    const bgFile = bgEnabled() ? await ensureBackground(verbose) : null;
    const slides = await captureSlides(htmlPath, timings.slides.length, tempDir, verbose);
    const frames = frameCounts(timings, wavDuration(wavPath));
    const pngs = slides.map((sl) => sl.base);

    // スライドごとの区間（静止画の長さ、または順に出す箇条書きの連なり）を作る
    const segs: string[] = [];
    let seq = 0;
    let cursor = 0; // ここまでに並べたコマ数（背景のループの位置に使う）
    const bgAt = (): BgRef | undefined => (bgFile ? { file: bgFile, startFrame: cursor } : undefined);
    const expectFrames: { seg: string; n: number }[] = [];
    const still = (png: string, n: number) => {
      const seg = path.join(tempDir, `seg${String(++seq).padStart(4, '0')}.mp4`);
      encodeStill(png, n, seg, bgAt());
      cursor += n;
      segs.push(seg);
      expectFrames.push({ seg, n });
    };
    slides.forEach((sl, i) => {
      const plan = revealPlan(frames[i], sl.items, timings.slides[i].sentences);
      if (!plan) {
        // 順に出さない。出す効果があるスライドで短すぎるときは、全部出た状態を映す
        still(sl.steps.length ? sl.steps[sl.steps.length - 1] : sl.base, frames[i]);
        return;
      }
      still(sl.base, plan[0].start);
      plan.forEach((p, k) => {
        const seg = path.join(tempDir, `seg${String(++seq).padStart(4, '0')}.mp4`);
        encodeSequence(sl.fades[k], seg, bgAt());
        cursor += sl.fades[k].length;
        segs.push(seg);
        expectFrames.push({ seg, n: sl.fades[k].length });
        still(sl.steps[k], p.hold);
      });
    });

    const list = path.join(tempDir, 'list.txt');
    fs.writeFileSync(list, segs.map((s) => `file '${s.split(path.sep).join('/')}'`).join('\n'));
    const videoOnly = path.join(tempDir, 'video.mp4');
    execFileSync(resolveFfmpeg(), ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', videoOnly], {
      stdio: 'pipe',
    });

    // 音声は1本のまま、最後に1回だけ符号化する
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    execFileSync(
      resolveFfmpeg(),
      ['-y', '-loglevel', 'error', '-i', videoOnly, '-i', wavPath, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-b:a', '192k', outputPath],
      { stdio: 'pipe' }
    );

    // 同期の確認：絵が変わる境目ごとに、実際の切り替わりが1コマ以内にあるか
    const starts: number[] = [];
    let acc = 0;
    for (const f of frames) {
      starts.push(acc / FPS);
      acc += f;
    }
    const images = pngs.map((p) => fs.readFileSync(p));
    const changed = images.map((img, i) => i === 0 || !img.equals(images[i - 1]));
    // 動く背景があると、画面は毎コマ少しずつ変わるため、切り替わりの検出が使えない。
    // 代わりに、区間を並べたコマ数と、出来上がった動画のコマ数が一致するか（累積のずれがないか）を見る。
    // 切り替わりの時刻そのものは、qa.ts が音声の無音位置で確かめる
    const issues = bgFile
      ? checkFrameTotal(cursor, outputPath, expectFrames)
      : checkSync(starts, changed, sceneCuts(outputPath));
    if (issues.length > 0) {
      throw new Error(`同期の確認で不合格: ${outputPath}\n` + issues.join('\n'));
    }
    if (verbose) console.log(`    同期の確認: 合格（切り替わり ${changed.filter(Boolean).length - 1} か所）`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
