/**
 * 動画の自動検査。生成の最後に走らせ、人の目で見る前に、機械で分かる不具合を止める。
 *
 * 見るもの:
 *  1. スライドのレイアウト: 画面からのはみ出し、字幕の切れ、見出しと本文の重なり
 *  2. 音声と映像: 長さの差、サンプルレート
 *  3. 切り替えの同期: スライドが替わる時刻の直前に、音声が無音になっているか
 *  4. 箇条書きの出るタイミング: 読み上げの文と、どれだけずれているか
 */

import { chromium } from '@playwright/test';
import { spawnSync } from 'child_process';
import * as path from 'path';
import { SlideTimings } from './prepare';
import { FPS, frameCounts, matchRevealSeconds, wavDuration } from './render';
import { resolveFfmpeg } from './tools';

export interface QaIssue {
  level: 'error' | 'warn';
  where: string;
  message: string;
}

export interface QaInput {
  lessonId: string;
  htmlPath: string;
  wavPath: string;
  mp4Path: string;
  timings: SlideTimings;
}

/** スライドのレイアウトを、実際の描画から調べる。 */
async function checkLayout(input: QaInput): Promise<{ issues: QaIssue[]; items: string[][] }> {
  const issues: QaIssue[] = [];
  const items: string[][] = [];
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, locale: 'ja-JP' });
  try {
    await page.goto(`file://${input.htmlPath.split(path.sep).join('/')}`);
    await page.waitForLoadState('networkidle');
    await page.addStyleTag({ content: '.bespoke-marp-osc { display: none !important; }' });
    const count = await page.evaluate(() => document.querySelectorAll('section[id]').length);
    for (let i = 0; i < count; i++) {
      if (i > 0) await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(350);
      const found: string[] = await page.evaluate((index) => {
        const out: string[] = [];
        const sec = document.querySelectorAll('section[id]')[index] as HTMLElement;
        const sr = sec.getBoundingClientRect();
        const scale = sr.width / 1920;
        const rel = (el: Element) => {
          const r = el.getBoundingClientRect();
          return { l: (r.left - sr.left) / scale, t: (r.top - sr.top) / scale, r: (r.right - sr.left) / scale, b: (r.bottom - sr.top) / scale };
        };
        // 1. 画面からのはみ出し
        sec.querySelectorAll('h1, h2, p, li, .keypoint, table, .diagram, footer, header').forEach((el) => {
          const r = rel(el);
          if (r.r > 1920 + 2 || r.b > 1080 + 2 || r.l < -2 || r.t < -2) {
            out.push(`画面からはみ出し: <${el.tagName.toLowerCase()}> 「${(el.textContent || '').trim().slice(0, 20)}」`);
          }
        });
        // 2. 字幕の切れ（枠に収まらない）
        const f = sec.querySelector('footer') as HTMLElement | null;
        if (f && f.scrollHeight > f.clientHeight + 2) out.push('字幕が枠に収まらず、切れています');
        // 3. 見出しと本文の重なり
        const h1 = sec.querySelector('h1');
        if (h1) {
          const hr = rel(h1);
          sec.querySelectorAll('.keypoint, ul, ol, table, .diagram, section > p').forEach((el) => {
            const r = rel(el);
            if (r.r - r.l < 1) return;
            const overlap = Math.min(hr.b, r.b) - Math.max(hr.t, r.t);
            if (overlap > 4 && Math.min(hr.r, r.r) - Math.max(hr.l, r.l) > 4 && !el.closest('h1')) {
              out.push(`見出しと重なっています: <${el.tagName.toLowerCase()}>`);
            }
          });
        }
        // 4. 本文どうしの重なり（隣り合う要素）
        const blocks = Array.from(sec.querySelectorAll(':scope > .keypoint, :scope > ul, :scope > ol, :scope > table, :scope > .diagram, :scope > p'));
        for (let a = 0; a < blocks.length; a++) {
          for (let b = a + 1; b < blocks.length; b++) {
            const A = rel(blocks[a]);
            const B = rel(blocks[b]);
            if (Math.min(A.b, B.b) - Math.max(A.t, B.t) > 4 && Math.min(A.r, B.r) - Math.max(A.l, B.l) > 4) {
              out.push('本文のブロックどうしが重なっています');
            }
          }
        }
        return out;
      }, i);
      items.push(await page.evaluate((index) => Array.from(document.querySelectorAll('section[id]')[index].querySelectorAll('li')).map((li) => (li as HTMLElement).innerText), i));
      for (const m of new Set(found)) issues.push({ level: 'error', where: `${input.lessonId} ${i + 1}枚目`, message: m });
    }
  } finally {
    await page.close();
    await browser.close();
  }
  return { issues, items };
}

/** ffmpeg の silencedetect で、無音区間（開始, 終了）の一覧を得る。 */
function silences(file: string): { start: number; end: number }[] {
  const r = spawnSync(resolveFfmpeg(), ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.1', '-f', 'null', '-'], {
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const text = r.stderr ?? '';
  const starts = [...text.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...text.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  return starts.map((s, i) => ({ start: s, end: ends[i] ?? Infinity }));
}

function probe(file: string, entries: string): string {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', entries, '-of', 'compact=p=0:nk=1', file], { encoding: 'utf-8' });
  return (r.stdout ?? '').trim();
}

/** 音声と映像、切り替えの同期、箇条書きのタイミングを調べる。 */
function checkSync(input: QaInput): QaIssue[] {
  const issues: QaIssue[] = [];
  const where = input.lessonId;
  const { timings } = input;

  // 長さの差
  const v = Number(probe(input.mp4Path, 'stream=duration').split('\n')[0]);
  const wav = wavDuration(input.wavPath);
  const dur = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=duration', '-of', 'csv=p=0', input.mp4Path], { encoding: 'utf-8' });
  const a = Number((dur.stdout ?? '').trim());
  if (a && Math.abs(a - wav) > 0.3) issues.push({ level: 'error', where, message: `動画の音声(${a.toFixed(2)}秒)が元の音声(${wav.toFixed(2)}秒)と合いません` });
  if (a && v && Math.abs(a - v) > 0.3) issues.push({ level: 'error', where, message: `映像(${v.toFixed(2)}秒)と音声(${a.toFixed(2)}秒)の長さが違います` });

  // スライドの切り替え: 切り替わる時刻の直前に、無音があるか
  const frames = frameCounts(timings, wav);
  const sil = silences(input.wavPath);
  let acc = 0;
  frames.forEach((f, i) => {
    const startSec = acc / FPS;
    acc += f;
    if (i === 0) return;
    // 切り替え時刻を含む、または直前で終わる無音がある（前のページの終わり〜次の頭）
    const ok = sil.some((s) => s.start <= startSec + 0.15 && s.end >= startSec - 0.15);
    if (!ok) issues.push({ level: 'error', where, message: `${i + 1}枚目の切り替え(${startSec.toFixed(2)}秒)で、音声が無音になっていません（絵と声がずれている）` });
  });

  // 箇条書きの出る時刻と、読み上げの文の時刻
  return issues;
}

/** 箇条書きの項目が、読み上げの文と突き合わせられるかを調べる（出る時刻の根拠があるか）。 */
export function checkReveal(lessonId: string, slideItems: string[][], timings: SlideTimings): QaIssue[] {
  const issues: QaIssue[] = [];
  slideItems.forEach((items, i) => {
    if (items.length < 2) return;
    const sentences = timings.slides[i]?.sentences;
    if (!sentences) {
      issues.push({ level: 'warn', where: `${lessonId} ${i + 1}枚目`, message: '読み上げの文の時刻がなく、箇条書きを等間隔で出しています（音声を作り直すと合います）' });
      return;
    }
    const marks = sentences.filter((x) => x.reveal).length;
    if (marks > 0 && marks !== items.length) {
      issues.push({ level: 'error', where: `${lessonId} ${i + 1}枚目`, message: `台本の目印（▶）が ${marks} 個、箇条書きが ${items.length} 個です。数を合わせてください` });
      return;
    }
    if (!matchRevealSeconds(items, sentences, timings.slides[i]?.duration)) {
      issues.push({ level: 'warn', where: `${lessonId} ${i + 1}枚目`, message: '箇条書きの項目と、読み上げの文を対応づけられません（等間隔で出しています）' });
    }
  });
  return issues;
}

export async function qaLesson(input: QaInput): Promise<QaIssue[]> {
  const layout = await checkLayout(input);
  return [...layout.issues, ...checkSync(input), ...checkReveal(input.lessonId, layout.items, input.timings)];
}

/** 台本の長さの検査（音声を作る前）。字幕を出すコースでは、1ページ 100 文字前後までにする。 */
export function checkScriptLength(lessonId: string, pages: string[], limit = 130): QaIssue[] {
  return pages
    .map((p, i) => ({ n: p.replace(/\s/g, '').length, i }))
    .filter((x) => x.n > limit)
    .map((x) => ({ level: 'warn' as const, where: `${lessonId} ${x.i + 1}ページの台本`, message: `${x.n}文字あります（${limit}文字以内が目安。字幕が3行を超えます）` }));
}
