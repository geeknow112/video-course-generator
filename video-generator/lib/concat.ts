/**
 * コース内の全レッスン MP4 を1本に連結し、概要欄用のチャプターリストを作る（総集編）。
 *
 * 連結は ffmpeg の concat デマルチプレクサ（-c copy）で、再符号化しない（無劣化）。
 * 各レッスンは同じ工程・同じ設定で作っているため、コーデックの条件が揃っている前提。
 */

import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { Course, Lesson, OUTPUT_ROOT, isDryRun, lessonPaths, outputCourseKey } from './course';
import { resolveFfmpeg } from './tools';

export interface ConcatResult {
  fullMp4: string;
  chaptersTxt: string;
  totalSeconds: number;
  chapters: { start: number; title: string }[];
}

/** MP4 の長さ（秒）。ffprobe が無くても動くよう、ffmpeg の出力の Duration 行を読む。 */
export function mediaDuration(file: string): number {
  const r = spawnSync(resolveFfmpeg(), ['-hide_banner', '-i', file], { encoding: 'utf-8' });
  const m = (r.stderr ?? '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) throw new Error(`動画の長さを読めません: ${file}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** 秒 → チャプター表記。1時間未満は `MM:SS`、以上は `H:MM:SS`（動画サイトが認識する形式）。 */
export function formatChapterTime(seconds: number, useHours: boolean): string {
  const total = Math.floor(seconds + 1e-6);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return useHours ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 開始時刻と題名の並びから、`00:00 題名` 形式のテキストを作る。 */
export function buildChapterText(chapters: { start: number; title: string }[], totalSeconds: number): string {
  const useHours = totalSeconds >= 3600;
  return chapters.map((c) => `${formatChapterTime(c.start, useHours)} ${c.title}`).join('\n') + '\n';
}

export function concatCourse(course: Course, lessons: Lesson[], verbose = true): ConcatResult {
  const missing = lessons.filter((l) => !fs.existsSync(lessonPaths(course, l).outputMp4));
  if (missing.length > 0) {
    throw new Error(
      `MP4 が無いレッスンがあります: ${missing.map((l) => l.id).join(', ')}\n` +
        '先に npm run course で動画を生成してください。'
    );
  }

  const key = outputCourseKey(course);
  const fullMp4 = path.join(OUTPUT_ROOT, `${key}_full.mp4`);
  const chaptersTxt = path.join(OUTPUT_ROOT, `${key}_chapters.txt`);
  fs.mkdirSync(OUTPUT_ROOT, { recursive: true });

  // 開始時刻は、連結する各 MP4 の実尺の累計
  const chapters: { start: number; title: string }[] = [];
  let acc = 0;
  for (const lesson of lessons) {
    const mp4 = lessonPaths(course, lesson).outputMp4;
    chapters.push({ start: acc, title: lesson.title });
    acc += mediaDuration(mp4);
  }

  const list = path.join(OUTPUT_ROOT, `${key}_concat_list.tmp`);
  fs.writeFileSync(
    list,
    lessons.map((l) => `file '${lessonPaths(course, l).outputMp4.split(path.sep).join('/')}'`).join('\n'),
    'utf-8'
  );
  try {
    execFileSync(resolveFfmpeg(), ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', fullMp4], {
      stdio: 'pipe',
    });
  } finally {
    if (fs.existsSync(list)) fs.unlinkSync(list);
  }

  fs.writeFileSync(chaptersTxt, buildChapterText(chapters, acc), 'utf-8');

  if (verbose) {
    console.log(`  総集編: ${fullMp4} (${(acc / 60).toFixed(1)}分)`);
    console.log(`  チャプター: ${chaptersTxt}`);
    if (!isDryRun()) {
      if (lessons.length < 3) console.log('  注意: チャプターは3つ以上必要です。');
      const short = chapters.filter((c, i) => (i + 1 < chapters.length ? chapters[i + 1].start : acc) - c.start < 10);
      if (short.length > 0) console.log(`  注意: 10秒未満のチャプターがあります（無効になる場合があります）: ${short.map((c) => c.title).join(', ')}`);
    }
  }
  return { fullMp4, chaptersTxt, totalSeconds: acc, chapters };
}
