/**
 * 用語の定義（glossary/<名前>/*.yaml）の読み込み・検査・並び替え。
 *
 * 台本の「構成」は、ここで規則として確定する（LLM には任せない）:
 *  - 章は _chapters.yaml の順（前の章の知識が次の章の前提になる一本道）
 *  - 章の中は order の順に並べたうえで、対比のある用語（contrast）を必ず連続させる
 *  - 1用語は「フック → 本質と仕組み → 試験・実務での見分け方」の3段階が必須
 */

import * as fs from 'fs';
import * as path from 'path';
import { parse } from 'yaml';

export interface Diagram {
  type: 'flow' | 'spread';
  nodes?: string[];
  /** 各ノードの絵（assets/lucide/<名前>.svg）。 */
  icons?: string[];
  arrows?: string[];
  center?: string;
  center_icon?: string;
  target_icon?: string;
  targets?: string[];
  label?: string;
  note?: string;
}

export interface Term {
  id: string;
  name: string;
  /** 読み上げ用の読み（カタカナ）。英字略語の読み間違いを防ぐ。 */
  reading: string;
  chapter: string;
  order: number;
  contrast: string[];
  hook_short: string;
  /** 絵（assets/lucide/<名前>.svg の線のアイコン）。比較・復習で使う。 */
  icon?: string;
  /** フックの絵。無ければ icon。 */
  hook_icon?: string;
  hook: string;
  essence: string;
  how_to_tell: { point: string; say: string }[];
  one_line: string;
  attrs: Record<string, string>;
  diagram: Diagram;
}

export interface Chapter {
  id: string;
  title: string;
  intro: string;
  icon?: string;
  /** 試験の鉄則（章の比較ページの下に、バッジで強調する）。 */
  rule: string;
}

export interface Glossary {
  course: { id: string; title: string; speaker: number; host: string; label?: string; exam?: string; tags?: string[] };
  chapters: Chapter[];
  terms: Term[];
  readings: Record<string, string>;
}

const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, '').trim();

export function loadGlossary(dir: string): Glossary {
  const chaptersFile = path.join(dir, '_chapters.yaml');
  const meta = parse(fs.readFileSync(chaptersFile, 'utf-8')) as {
    course: Glossary['course'];
    chapters: Chapter[];
  };
  const readingsFile = path.join(dir, '_readings.yaml');
  const readings: Record<string, string> = fs.existsSync(readingsFile) ? parse(fs.readFileSync(readingsFile, 'utf-8')) ?? {} : {};
  const terms = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.yaml') && !f.startsWith('_'))
    .map((f) => {
      const t = parse(fs.readFileSync(path.join(dir, f), 'utf-8')) as Term;
      t.hook = clean(t.hook);
      t.essence = clean(t.essence);
      t.contrast = t.contrast ?? [];
      return t;
    });
  return { course: meta.course, chapters: meta.chapters, terms, readings };
}

export interface GlossaryIssue {
  where: string;
  message: string;
}

/** 必須欄・対比の相手・文字数を調べる。1件でもあれば、台本は作らない。 */
export function validateGlossary(g: Glossary): GlossaryIssue[] {
  const issues: GlossaryIssue[] = [];
  const ids = new Set(g.terms.map((t) => t.id));
  const chapterIds = new Set(g.chapters.map((c) => c.id));
  for (const c of g.chapters) {
    if (!c.rule) issues.push({ where: `章 ${c.id}`, message: '試験の鉄則（rule）が空です' });
    if (!c.intro) issues.push({ where: `章 ${c.id}`, message: '章の紹介（intro）が空です' });
  }
  for (const t of g.terms) {
    const w = `用語 ${t.id}`;
    for (const k of ['name', 'reading', 'hook_short', 'hook', 'essence', 'one_line'] as const) {
      if (!t[k]) issues.push({ where: w, message: `${k} が空です（3段階の解説は必須）` });
    }
    if (!chapterIds.has(t.chapter)) issues.push({ where: w, message: `chapter「${t.chapter}」が _chapters.yaml にありません` });
    if (!Array.isArray(t.how_to_tell) || t.how_to_tell.length < 2 || t.how_to_tell.length > 4) {
      issues.push({ where: w, message: 'how_to_tell（見分け方）は 2〜4 個にしてください' });
    }
    for (const c of t.contrast) {
      if (!ids.has(c)) issues.push({ where: w, message: `contrast の相手「${c}」が定義されていません` });
      else if (!g.terms.find((x) => x.id === c)?.contrast.includes(t.id)) issues.push({ where: w, message: `「${c}」の contrast に ${t.id} がありません（対比は双方向）` });
    }
    if (t.one_line && t.one_line.length > 45) issues.push({ where: w, message: `one_line が ${t.one_line.length} 文字です（10秒で読める 45 文字以内）` });
    if (!t.attrs || Object.keys(t.attrs).length < 2) issues.push({ where: w, message: 'attrs（比較の項目）は 2 個以上必要です' });
    if (!t.diagram || !['flow', 'spread'].includes(t.diagram.type)) issues.push({ where: w, message: 'diagram.type は flow か spread にしてください（文字の羅列は不可）' });
    const spoken = t.hook.length + t.essence.length + (t.how_to_tell ?? []).reduce((n, h) => n + h.say.length, 0);
    if (spoken < 380) issues.push({ where: w, message: `本文が ${spoken} 文字です。1用語 60〜90 秒には 380 文字以上が必要です` });
  }
  return issues;
}

/**
 * 章ごとに、用語を並べる。
 * 1. 章の順（_chapters.yaml）
 * 2. 章の中は order の順
 * 3. 対比のある用語は、連続させる（最初に出た用語の位置に、相手を寄せる）
 */
export function planChapters(g: Glossary): { chapter: Chapter; terms: Term[] }[] {
  return g.chapters.map((chapter) => {
    const inChapter = g.terms.filter((t) => t.chapter === chapter.id).sort((a, b) => a.order - b.order);
    const placed = new Set<string>();
    const out: Term[] = [];
    for (const t of inChapter) {
      if (placed.has(t.id)) continue;
      out.push(t);
      placed.add(t.id);
      // 対比の相手を、すぐ後ろに連続させる（相手の相手も、たどる）
      const queue = [...t.contrast];
      while (queue.length) {
        const id = queue.shift()!;
        const other = inChapter.find((x) => x.id === id);
        if (!other || placed.has(id)) continue;
        out.push(other);
        placed.add(id);
        queue.push(...other.contrast);
      }
    }
    return { chapter, terms: out };
  });
}

/** 読み上げ用に、英字の略語などを読みに置き換える（字幕・スライドは元の表記のまま）。 */
export function toSpeech(text: string, g: Glossary): string {
  const pairs = Object.entries(g.readings).sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [from, to] of pairs) out = out.split(from).join(to);
  return out;
}
