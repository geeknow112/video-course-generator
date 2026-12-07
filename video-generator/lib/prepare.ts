/**
 * ページ単位 WAV の結合と、動画生成用タイミング JSON の作成。
 *
 * generate_slide_audio.py が書く <lessonId>.json を入力に、
 *   - <lessonId>_combined.wav
 *   - <lessonId>_timings.json
 * を作る。
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { Course, Lesson, lessonPaths } from './course';
import { resolveFfmpeg } from './tools';

interface PageInfo {
  page: number;
  wav: string;
  duration: number;
  text: string;
  /** 文ごとの開始時刻（ページ先頭からの秒）。無い旧形式のメタデータもある。 */
  sentences?: { start: number; text: string; reveal?: boolean }[];
}

interface LectureMeta {
  lecture_id: string;
  total_pages: number;
  total_duration: number;
  pages: PageInfo[];
}

export interface SlideTimings {
  silence_duration: number;
  total_duration: number;
  slides: {
    slide: number;
    start: number;
    duration: number;
    text: string;
    sentences?: { start: number; text: string; reveal?: boolean }[];
  }[];
}

/**
 * メタデータに記録された WAV の場所を解決する。
 * 生成時の絶対パスがそのまま入っているため、まず audioDir から組み立て直し、
 * 見つからないときだけ記録された値を使う。
 */
function resolveWav(audioDir: string, lessonId: string, page: PageInfo): string {
  const byConvention = path.join(audioDir, `${lessonId}_page${String(page.page).padStart(2, '0')}.wav`);
  if (fs.existsSync(byConvention)) return byConvention;
  if (page.wav && fs.existsSync(page.wav)) return page.wav;
  throw new Error(`WAV が見つかりません: ${byConvention}`);
}

/** 指定の長さの無音 WAV を、元の WAV と同じ形式（周波数・チャンネル・ビット数）で作る。 */
function writeSilenceWav(like: string, seconds: number, out: string): void {
  const buf = fs.readFileSync(like);
  let pos = 12;
  let fmt: Buffer | null = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = buf.subarray(pos + 8, pos + 8 + size);
    if (id === 'data') break;
    pos += 8 + size + (size % 2);
  }
  if (!fmt) throw new Error(`WAV の fmt がありません: ${like}`);
  const sampleRate = fmt.readUInt32LE(4);
  const blockAlign = fmt.readUInt16LE(12);
  const dataSize = Math.round(sampleRate * seconds) * blockAlign;
  const head = Buffer.alloc(12 + 8 + fmt.length + 8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(4 + 8 + fmt.length + 8 + dataSize, 4);
  head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii');
  head.writeUInt32LE(fmt.length, 16);
  fmt.copy(head, 20);
  head.write('data', 20 + fmt.length, 'ascii');
  head.writeUInt32LE(dataSize, 24 + fmt.length);
  fs.writeFileSync(out, Buffer.concat([head, Buffer.alloc(dataSize)]));
}

export function prepareLesson(course: Course, lesson: Lesson): void {
  const paths = lessonPaths(course, lesson);

  if (!fs.existsSync(paths.audioMeta)) {
    throw new Error(
      `音声メタデータがありません: ${paths.audioMeta}\n先に音声生成ステップを実行してください。`
    );
  }

  const meta: LectureMeta = JSON.parse(fs.readFileSync(paths.audioMeta, 'utf-8'));
  const wavFiles = meta.pages.map((page) => resolveWav(paths.audioDir, lesson.id, page));

  // ffmpeg の concat デマルチプレクサ用リスト
  const listPath = path.join(paths.audioDir, 'wav_list.txt');
  // ページの間に、コースの silenceDuration ぶんの無音を入れる。
  // 動画側はスライドをその分だけ遅れて切り替えるため、音声にも入れないと、後ろのスライドほど絵が遅れる
  const silencePath = path.join(paths.audioDir, 'silence.tmp.wav');
  const gap = course.silenceDuration > 0;
  if (gap) writeSilenceWav(wavFiles[0], course.silenceDuration, silencePath);
  const toLine = (wav: string) => `file '${wav.split(path.sep).join('/')}'`;
  const listBody = wavFiles
    .flatMap((wav, i) => (gap && i > 0 ? [toLine(silencePath), toLine(wav)] : [toLine(wav)]))
    .join('\n');
  fs.writeFileSync(listPath, listBody, 'utf-8');

  try {
    execFileSync(
      resolveFfmpeg(),
      ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', paths.combinedWav],
      { stdio: 'pipe' }
    );
  } finally {
    if (fs.existsSync(listPath)) fs.unlinkSync(listPath);
    if (fs.existsSync(silencePath)) fs.unlinkSync(silencePath);
  }

  let start = 0;
  const timings: SlideTimings = {
    silence_duration: course.silenceDuration,
    total_duration: meta.total_duration,
    slides: meta.pages.map((page) => {
      const slide = {
        slide: page.page,
        start,
        duration: page.duration,
        text: page.text.length > 50 ? `${page.text.substring(0, 50)}...` : page.text,
        sentences: page.sentences,
      };
      start += page.duration + (gap ? course.silenceDuration : 0);
      return slide;
    }),
  };

  fs.writeFileSync(paths.timings, JSON.stringify(timings, null, 2), 'utf-8');
}
