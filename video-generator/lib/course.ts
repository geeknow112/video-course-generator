/**
 * コース定義（courses/<id>.yaml）の読み込みとパス解決。
 *
 * 以前はレッスン一覧が batch-003-kiro.ts / batch_generate_003_kiro.py /
 * run-all.bat の3箇所に直書きされていた。定義はここ一箇所に集約する。
 */

import * as fs from 'fs';
import * as path from 'path';
import { parse as parseYaml } from 'yaml';

export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const COURSES_DIR = path.join(REPO_ROOT, 'courses');
export const OUTPUT_ROOT = path.resolve(__dirname, '..', 'output');

/**
 * ドライラン（VOICEVOX なしの検証）か。course.ts の --dry-run が COURSE_DRY_RUN=1 を立てる。
 * 本番の audio/ や output/ にダミー音声を混ぜないため、置き場所を分ける。
 */
export function isDryRun(): boolean {
  return process.env.COURSE_DRY_RUN === '1';
}

/** output/ 配下の、このコースの出力フォルダ名（ドライランは別名）。 */
export function outputCourseKey(course: { id: string }): string {
  return isDryRun() ? `${course.id}_dryrun` : course.id;
}

export interface Lesson {
  id: string;
  title: string;
  /** 台本ファイル（リポジトリ相対）。VOICEVOX に渡す。 */
  script: string;
  /** Marp スライドのソース（リポジトリ相対）。 */
  slide: string;
}

/**
 * VOICEVOX の音声パラメータ上書き。
 * 未指定のキーは scripts/generate_slide_audio.py の既定値（2026-08-30 に決定したcenter案）のまま。
 * コースごとに声色を変えたい場合（例: 話者を変える）にだけ使う。
 */
export interface VoiceParams {
  speedScale?: number;
  intonationScale?: number;
  pitchScale?: number;
  volumeScale?: number;
  pauseLengthScale?: number;
  prePhonemeLength?: number;
  postPhonemeLength?: number;
}

export interface Subtitle {
  /** 台本のページ全文を、スライド下部の字幕枠（Marp の footer）に自動で入れる。 */
  enabled: boolean;
}

export interface Course {
  id: string;
  title: string;
  /** VOICEVOX の話者 ID。既定は 2（四国めたん ノーマル）。 */
  speakerId: number;
  /** 音声エンジンの接続先。未指定なら環境変数 VOICEVOX_HOST、なければ VOICEVOX の http://localhost:50021。AivisSpeech は http://127.0.0.1:10101。 */
  host?: string;
  /** 音をクリアにする後処理（ffmpeg）。1=弱 2=中 3=強。未指定ならかけない。 */
  clarity?: 1 | 2 | 3;
  /** 音声パラメータの個別上書き。未指定ならPython側の既定値を使う。 */
  voice?: VoiceParams;
  /** スライド間に挟む無音の秒数。 */
  silenceDuration: number;
  /** 動く背景を使うか。'none' なら、スライドの背景そのままで動画にする。 */
  background?: 'none' | 'network';
  /**
   * 音声の置き場所。
   *   nested … audio/<courseId>/<lessonId>/（新規コースはこちら）
   *   legacy … audio/<lessonId>/（003_kiro が生成済みのため維持する）
   */
  audioLayout: 'nested' | 'legacy';
  /** 字幕。explainer テーマのコースで使う。未指定なら無効（既存コースは変わらない）。 */
  subtitle?: Subtitle;
  lessons: Lesson[];
}

interface RawCourse {
  id?: string;
  title?: string;
  speakerId?: number;
  host?: string;
  /** 音をクリアにする後処理（ffmpeg）。1=弱 2=中 3=強。未指定ならかけない。 */
  clarity?: 1 | 2 | 3;
  voice?: VoiceParams;
  silenceDuration?: number;
  background?: 'none' | 'network';
  audioLayout?: string;
  subtitle?: boolean | Partial<Subtitle>;
  lessons?: Partial<Lesson>[];
}

export function courseConfigPath(courseId: string): string {
  return path.join(COURSES_DIR, `${courseId}.yaml`);
}

export function listCourseIds(): string[] {
  if (!fs.existsSync(COURSES_DIR)) return [];
  return fs
    .readdirSync(COURSES_DIR)
    .filter((name) => name.endsWith('.yaml'))
    .map((name) => name.replace(/\.yaml$/, ''))
    .sort();
}

function parseSubtitle(raw: RawCourse['subtitle']): Subtitle | undefined {
  if (raw === undefined || raw === false) return undefined;
  if (raw === true) return { enabled: true };
  return { enabled: raw.enabled ?? true };
}

export function loadCourse(courseId: string): Course {
  const configPath = courseConfigPath(courseId);
  if (!fs.existsSync(configPath)) {
    const known = listCourseIds();
    throw new Error(
      `コース定義が見つかりません: ${configPath}\n` +
        (known.length ? `利用可能: ${known.join(', ')}` : 'courses/ が空です。scan-course.ts で生成してください。')
    );
  }

  const raw = parseYaml(fs.readFileSync(configPath, 'utf-8')) as RawCourse;
  if (!raw || !Array.isArray(raw.lessons) || raw.lessons.length === 0) {
    throw new Error(`${configPath} に lessons がありません。`);
  }

  const lessons: Lesson[] = raw.lessons.map((lesson, index) => {
    if (!lesson.id || !lesson.script || !lesson.slide) {
      throw new Error(`${configPath}: lessons[${index}] に id / script / slide が必要です。`);
    }
    return {
      id: String(lesson.id),
      title: lesson.title ?? String(lesson.id),
      script: lesson.script,
      slide: lesson.slide,
    };
  });

  const layout = raw.audioLayout === 'legacy' ? 'legacy' : 'nested';

  return {
    id: raw.id ?? courseId,
    title: raw.title ?? courseId,
    speakerId: raw.speakerId ?? 2,
    host: raw.host,
    clarity: raw.clarity,
    voice: raw.voice,
    silenceDuration: raw.silenceDuration ?? 0.5,
    background: raw.background,
    audioLayout: layout,
    subtitle: parseSubtitle(raw.subtitle),
    lessons,
  };
}

/** リポジトリ相対のパスを絶対パスにする。 */
export function resolveRepoPath(relative: string): string {
  return path.resolve(REPO_ROOT, relative);
}

export interface LessonPaths {
  script: string;
  slideSource: string;
  slideHtml: string;
  audioDir: string;
  audioMeta: string;
  combinedWav: string;
  timings: string;
  outputMp4: string;
}

export function lessonPaths(course: Course, lesson: Lesson): LessonPaths {
  const audioRoot = path.join(REPO_ROOT, 'audio', isDryRun() ? '_dryrun' : '');
  const audioDir =
    course.audioLayout === 'legacy'
      ? path.join(audioRoot, lesson.id)
      : path.join(audioRoot, course.id, lesson.id);

  const slideSource = resolveRepoPath(lesson.slide);
  // Marp の出力はソースと同じ場所に置く。スライドが参照する画像などの
  // 相対パスをそのまま解決させるため。
  const slideHtml = slideSource.replace(/\.md$/i, '.html');

  return {
    script: resolveRepoPath(lesson.script),
    slideSource,
    slideHtml,
    audioDir,
    audioMeta: path.join(audioDir, `${lesson.id}.json`),
    combinedWav: path.join(audioDir, `${lesson.id}_combined.wav`),
    timings: path.join(audioDir, `${lesson.id}_timings.json`),
    outputMp4: path.join(OUTPUT_ROOT, outputCourseKey(course), `${lesson.id}.mp4`),
  };
}
