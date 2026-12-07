#!/usr/bin/env npx ts-node
/**
 * コース内の全レッスン MP4 を1本に連結し、概要欄用のチャプターリストを出す。
 *
 * 使い方:
 *   npm run concat -- 999_sample
 *   npm run concat -- 003_kiro --only 1-1,1-2,2-1
 *   npm run concat -- 999_sample --dry-run   # ドライラン用の動画を連結
 *
 * 出力:
 *   output/<courseId>_full.mp4
 *   output/<courseId>_chapters.txt   （00:00 レッスン題名 の形式）
 */

import { concatCourse } from './lib/concat';
import { loadCourse } from './lib/course';

function main(): void {
  const argv = process.argv.slice(2);
  const onlyIndex = argv.indexOf('--only');
  const only = onlyIndex >= 0 && argv[onlyIndex + 1] ? argv[onlyIndex + 1].split(',').map((s) => s.trim()).filter(Boolean) : null;
  const courseId = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--only');
  if (!courseId) {
    console.log('Usage: npm run concat -- <courseId> [--only 1-1,1-2] [--dry-run]');
    process.exit(1);
  }
  if (argv.includes('--dry-run')) process.env.COURSE_DRY_RUN = '1';

  const course = loadCourse(courseId);
  const lessons = only ? course.lessons.filter((l) => only.includes(l.id)) : course.lessons;
  if (lessons.length === 0) {
    console.error('対象のレッスンがありません。--only の指定を確認してください。');
    process.exit(1);
  }
  concatCourse(course, lessons);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
