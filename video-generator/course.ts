#!/usr/bin/env npx ts-node
/**
 * コース一括生成。台本とスライドから MP4 まで一気に通す。
 *
 * 使い方:
 *   npm run course -- 001_cicd
 *   npm run course -- 003_kiro --only 1-1,1-2
 *   npm run course -- 001_cicd --from slides
 *   npm run course -- 001_cicd --force
 *   npm run course -- 999_sample --dry-run          # VOICEVOX なしの検証（ダミー音声）
 *   npm run course -- 999_sample --speed 1.2 --padding 0.3 --force
 *   npm run course -- 999_sample --concat           # 全レッスン後に総集編とチャプターも作る
 *   npm run course -- --list
 *
 * 工程:
 *   audio   台本 → VOICEVOX → ページ単位 WAV（要 VOICEVOX 起動）
 *   prepare WAV 結合 → 結合 WAV + タイミング JSON
 *   slides  Marp .md → .html
 *   video   Playwright で録画 → ffmpeg で音声と結合 → MP4
 *
 * 生成済みの成果物はスキップする。作り直したいときは --force。
 */

import * as fs from 'fs';
import { generateLessonAudio } from './lib/audio';
import { Course, Lesson, isDryRun, lessonPaths, listCourseIds, loadCourse } from './lib/course';
import { concatCourse } from './lib/concat';
import { prepareLesson } from './lib/prepare';
import { renderLessonVideo } from './lib/render';
import { buildSlideHtml } from './lib/slides';
import { checkScriptFile, formatIssues } from './lib/check-script';
import { SlideTimings } from './lib/prepare';
import { assertVoicevoxRunning } from './lib/tools';

const STEPS = ['audio', 'prepare', 'slides', 'video'] as const;
type Step = (typeof STEPS)[number];

interface Options {
  courseId: string;
  only: string[] | null;
  from: Step;
  force: boolean;
  /** VOICEVOX を使わず、ダミー音声で最後まで通す。 */
  dryRun: boolean;
  /** 全レッスンの生成後に、総集編とチャプターを作る。 */
  concat: boolean;
  /** スライド HTML だけを作り直して終わる（音声・動画は作らない）。動画にする前の見た目の確認用。 */
  slidesOnly: boolean;
  /** speedScale の上書き（CLI > 環境変数 COURSE_SPEED > YAML の voice.speedScale）。 */
  speed: number | null;
  /** スライド間の余白秒数の上書き（CLI > 環境変数 COURSE_PADDING > YAML の silenceDuration）。 */
  padding: number | null;
}

/** 値を取るオプション。コース ID の判定で、その値を読み飛ばすために使う。 */
const VALUE_FLAGS = ['--only', '--from', '--speed', '--padding'];

function numberOption(argv: string[], flag: string, envName: string): number | null {
  const index = argv.indexOf(flag);
  const raw = index >= 0 ? argv[index + 1] : process.env[envName];
  if (raw === undefined || raw === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    console.error(`${index >= 0 ? flag : envName} には 0 以上の数値を指定してください: ${raw}`);
    process.exit(1);
  }
  return value;
}

function parseArgs(argv: string[]): Options | null {
  if (argv.includes('--list')) {
    const ids = listCourseIds();
    console.log(ids.length ? ids.join('\n') : 'courses/ にコース定義がありません。');
    return null;
  }

  const courseId = argv.find((arg, i) => !arg.startsWith('--') && !VALUE_FLAGS.includes(argv[i - 1]));
  if (!courseId) {
    console.log('Usage: npm run course -- <courseId> [--only 1-1,1-2] [--from audio|prepare|slides|video] [--force]');
    console.log('                                    [--speed 1.2] [--padding 0.3] [--dry-run] [--concat]');
    console.log('       npm run course -- --list');
    process.exit(1);
  }

  const onlyIndex = argv.indexOf('--only');
  const only = onlyIndex >= 0 && argv[onlyIndex + 1]
    ? argv[onlyIndex + 1].split(',').map((id) => id.trim()).filter(Boolean)
    : null;

  const fromIndex = argv.indexOf('--from');
  const fromValue = fromIndex >= 0 ? argv[fromIndex + 1] : undefined;
  if (fromValue && !STEPS.includes(fromValue as Step)) {
    console.error(`--from に指定できるのは ${STEPS.join(' / ')} です。`);
    process.exit(1);
  }

  return {
    courseId,
    only,
    from: (fromValue as Step) ?? 'audio',
    force: argv.includes('--force'),
    dryRun: argv.includes('--dry-run'),
    concat: argv.includes('--concat'),
    slidesOnly: argv.includes('--slides-only'),
    speed: numberOption(argv, '--speed', 'COURSE_SPEED'),
    padding: numberOption(argv, '--padding', 'COURSE_PADDING'),
  };
}

function shouldRun(step: Step, from: Step): boolean {
  return STEPS.indexOf(step) >= STEPS.indexOf(from);
}

/** 台本の --- 区切り数。スライド枚数との突き合わせに使う。 */
function countScriptSections(scriptPath: string): number {
  const body = fs.readFileSync(scriptPath, 'utf-8');
  return body.split(/\r?\n---\r?\n/).map((s) => s.trim()).filter(Boolean).length;
}

interface LessonResult {
  id: string;
  status: 'done' | 'skipped' | 'failed';
  detail: string;
}

async function runLesson(
  course: Course,
  lesson: Lesson,
  options: Options,
  needsAudio: boolean
): Promise<LessonResult> {
  const paths = lessonPaths(course, lesson);
  const performed: string[] = [];

  if (!fs.existsSync(paths.script)) {
    return { id: lesson.id, status: 'failed', detail: `台本がありません: ${lesson.script}` };
  }

  // 0. 台本の検査：制作メモの混入や、スライドとの枚数のずれがあれば、音声を作る前に止める
  const scriptIssues = checkScriptFile(paths.script, paths.slideSource);
  if (scriptIssues.length > 0) {
    return { id: lesson.id, status: 'failed', detail: `台本の検査で不合格\n${formatIssues(scriptIssues)}` };
  }

  // スライドだけ作って終わる（見た目の確認用）。字幕は台本から入る
  if (options.slidesOnly) {
    console.log(`  [slides]  ${lesson.id}`);
    buildSlideHtml(paths.slideSource, paths.slideHtml, { subtitleScript: course.subtitle?.enabled ? paths.script : undefined });
    return { id: lesson.id, status: 'done', detail: 'slides' };
  }

  // 1. 音声
  if (shouldRun('audio', options.from) && (needsAudio || options.force)) {
    console.log(`  [audio]   ${lesson.id} (${countScriptSections(paths.script)}ページ)`);
    fs.mkdirSync(paths.audioDir, { recursive: true });
    generateLessonAudio(course, lesson);
    performed.push('audio');
  }

  // 2. WAV 結合 + タイミング
  const preparedAlready = fs.existsSync(paths.combinedWav) && fs.existsSync(paths.timings);
  if (shouldRun('prepare', options.from) && (options.force || !preparedAlready)) {
    console.log(`  [prepare] ${lesson.id}`);
    prepareLesson(course, lesson);
    performed.push('prepare');
  }

  // 3. スライド HTML
  // 字幕を台本から作るコースは、台本の更新でも作り直す
  const subtitleScript = course.subtitle?.enabled ? paths.script : undefined;
  const slideFresh =
    fs.existsSync(paths.slideHtml) &&
    fs.existsSync(paths.slideSource) &&
    fs.statSync(paths.slideHtml).mtimeMs >= fs.statSync(paths.slideSource).mtimeMs &&
    (!subtitleScript || fs.statSync(paths.slideHtml).mtimeMs >= fs.statSync(subtitleScript).mtimeMs);
  if (shouldRun('slides', options.from) && (options.force || !slideFresh)) {
    console.log(`  [slides]  ${lesson.id}`);
    buildSlideHtml(paths.slideSource, paths.slideHtml, { subtitleScript });
    performed.push('slides');
  }

  // 4. 動画
  if (shouldRun('video', options.from) && (options.force || !fs.existsSync(paths.outputMp4))) {
    if (!fs.existsSync(paths.timings)) {
      return { id: lesson.id, status: 'failed', detail: 'タイミング JSON がありません（prepare 未実行）' };
    }
    console.log(`  [video]   ${lesson.id}`);
    const timings: SlideTimings = JSON.parse(fs.readFileSync(paths.timings, 'utf-8'));
    await renderLessonVideo({
      htmlPath: paths.slideHtml,
      wavPath: paths.combinedWav,
      timings,
      outputPath: paths.outputMp4,
      verbose: true,
    });
    performed.push('video');

    // 5. 自動検査。人の目で見る前に、機械で分かる不具合（はみ出し・重なり・音と絵のずれ）を止める
    if (!isDryRun()) {
      const issues = await qaLesson({
        lessonId: lesson.id,
        htmlPath: paths.slideHtml,
        wavPath: paths.combinedWav,
        mp4Path: paths.outputMp4,
        timings,
      });
      for (const q of issues) console.log(`    [検査${q.level === 'error' ? '・不合格' : '・注意'}] ${q.where}: ${q.message}`);
      const errors = issues.filter((q) => q.level === 'error');
      if (errors.length > 0) {
        return { id: lesson.id, status: 'failed', detail: `自動検査で不合格（${errors.length}件）\n${errors.map((q) => `${q.where}: ${q.message}`).join('\n')}` };
      }
      console.log(`    自動検査: 合格${issues.length ? `（注意 ${issues.length}件）` : ''}`);
    }
  }

  if (performed.length === 0) {
    return { id: lesson.id, status: 'skipped', detail: '生成済み' };
  }
  return { id: lesson.id, status: 'done', detail: performed.join(' → ') };
}

import { qaLesson } from './lib/qa';

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (!options) return;

  if (options.dryRun) process.env.COURSE_DRY_RUN = '1';

  const course = loadCourse(options.courseId);
  // コースの指定で、動く背景を止める（背景は、テーマの無地のまま）
  if (course.background === 'none') process.env.COURSE_NO_BG = '1';
  // 速度と余白の上書き。音声は生成済みだとスキップされるため、反映には --force が要る
  if (options.speed !== null) course.voice = { ...course.voice, speedScale: options.speed };
  if (options.padding !== null) course.silenceDuration = options.padding;
  const lessons = options.only
    ? course.lessons.filter((lesson) => options.only!.includes(lesson.id))
    : course.lessons;

  if (lessons.length === 0) {
    console.error('対象のレッスンがありません。--only の指定を確認してください。');
    process.exit(1);
  }

  console.log(`=== ${course.title} (${course.id}) ===`);
  console.log(`対象 ${lessons.length}レッスン / 音声配置: ${course.audioLayout}`);
  console.log(
    `速度 ${course.voice?.speedScale ?? '既定(1.2)'} / 余白 ${course.silenceDuration}秒` +
      (isDryRun() ? ' / ドライラン（ダミー音声。audio/_dryrun と output/*_dryrun に出力）' : '') +
      '\n'
  );

  // 音声が必要なレッスンを先に洗い出す。
  // 1件も無ければ VOICEVOX を起動していなくても最後まで通せる。
  const audioNeeded = new Map<string, boolean>();
  for (const lesson of lessons) {
    const paths = lessonPaths(course, lesson);
    audioNeeded.set(lesson.id, !fs.existsSync(paths.audioMeta));
  }

  const willGenerateAudio =
    !options.slidesOnly &&
    shouldRun('audio', options.from) &&
    (options.force || Array.from(audioNeeded.values()).some(Boolean));

  if (willGenerateAudio && !isDryRun()) {
    await assertVoicevoxRunning(course.host);
  }

  const results: LessonResult[] = [];
  for (const lesson of lessons) {
    try {
      results.push(await runLesson(course, lesson, options, audioNeeded.get(lesson.id) ?? false));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`  [error]   ${lesson.id}: ${message}`);
      results.push({ id: lesson.id, status: 'failed', detail: message });
    }
  }

  const done = results.filter((r) => r.status === 'done');
  const skipped = results.filter((r) => r.status === 'skipped');
  const failed = results.filter((r) => r.status === 'failed');

  console.log('\n=== 結果 ===');
  console.log(`  生成 ${done.length} / スキップ ${skipped.length} / 失敗 ${failed.length}`);
  for (const result of failed) {
    console.log(`  失敗: ${result.id} — ${result.detail}`);
  }

  if (failed.length > 0) process.exit(1);

  if (options.concat) {
    console.log('\n=== 総集編 ===');
    concatCourse(course, lessons);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
