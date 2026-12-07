/**
 * 用語の定義（glossary/<名前>/）から、コース一式（台本・スライド・コース YAML）を自動で作る。
 *
 *   npm run build-course -- it-terms
 *
 * 1章 = 1レッスン。レッスンの中身（1ページ = 台本1区切り = スライド1枚）:
 *   章扉（進捗バー） → 用語ごとに [フック → 本質と仕組み → 見分け方] → 対比のまとめ → 章末の高速復習
 * デザインは、テーマ clean（黒の無地・単色の線アイコン・同じ形のカード・1場面1色）。
 * 台本の「▶」は、その位置でカードを1つ出す目印（読み上げない）。位置は、読み上げの文・読点で等間隔に決める。
 * 並び・対比・復習・目印は、すべてここで規則として決める。文章は、用語の定義から取る。
 */

import * as fs from 'fs';
import * as path from 'path';
import { Diagram, Glossary, Term, loadGlossary, planChapters, toSpeech, validateGlossary } from './lib/glossary';

const REPO = path.resolve(__dirname, '..');
const ICON_DIR = path.join(REPO, 'assets', 'lucide');

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));
const ic = (name: string | undefined, cls = '') => (name ? `{{icon:${name}${cls ? ':' + cls : ''}}}` : '');

interface Page {
  slide: string;
  speech: string;
}

const COLORS = ['blue', 'green', 'yellow', 'red'] as const;

/** 読み上げの文を、「。」と「、」で区切った断片にする。 */
function clauses(text: string): string[] {
  return text.match(/[^。、]+[。、]?/g)?.map((c) => c.trim()).filter(Boolean) ?? [text];
}

/**
 * 文章の中に、目印（▶）を n 個、等間隔に入れる。最初の目印は、最初の断片の頭。
 * カードが n 枚あるとき、そのカードが出る位置になる。
 */
function placeMarkers(text: string, n: number): string {
  if (n <= 0) return text;
  const cs = clauses(text);
  if (cs.length < n) throw new Error(`目印を ${n} 個入れたいが、読み上げの断片が ${cs.length} 個しかありません: ${text.slice(0, 30)}`);
  const at = new Set(Array.from({ length: n }, (_, i) => Math.floor((i * cs.length) / n)));
  return cs.map((c, i) => (at.has(i) ? `▶${c}` : c)).join('');
}

function progressBar(done: number, total: number): string {
  return `<div class="progress"><i style="width:${Math.round((done / total) * 100)}%"></i></div>`;
}

/** カードのラベルの改行。「|」があればそこで、なければ6文字以上のとき、半分で折る。 */
function lbl(label: string): string {
  if (label.includes('|')) return label.split('|').map(esc).join('<br>');
  if (label.length <= 5) return esc(label);
  const mid = Math.ceil(label.length / 2);
  return `${esc(label.slice(0, mid))}<br>${esc(label.slice(mid))}`;
}

const DEFAULT_ICONS = ['file-text', 'user', 'server', 'network', 'shield'];

/** 流れ図（flow）: カードを横に並べ、間に矢印。カードは、読み上げに合わせて1枚ずつ出る。 */
function flowHtml(d: Diagram): string {
  const nodes = d.nodes ?? [];
  const parts: string[] = [];
  const cards = nodes.map((n, i) => `<li class="card fl${i === 0 ? ' on' : ''}">${ic(d.icons?.[i] ?? DEFAULT_ICONS[i % DEFAULT_ICONS.length])}<div class="lb wrap">${lbl(n)}</div></li>`);
  // 矢印は、カードの順（DOM の順 = 出る順）に合わせて、order で間に置く
  const arrows = nodes.slice(0, -1).map((_, i) => `<span class="arrow o${i * 2 + 2}"${d.arrows?.[i] ? '' : ''}>${ic('arrow-right')}</span>`);
  const ordered = cards.map((c, i) => c.replace('<li class="card', `<li class="card o${i * 2 + 1}`));
  parts.push(`<div class="row center" style="gap:28px"><ul class="plain">${ordered.join('')}</ul>${arrows.join('')}</div>`);
  if (d.note) parts.push(`<p class="sub" style="text-align:center;margin-top:44px">${esc(d.note)}</p>`);
  return parts.join('\n');
}

/** 広がり図（spread）: 中心のカードから、複数のカードへ。 */
function spreadHtml(d: Diagram): string {
  const targets = d.targets ?? [];
  const cards = targets.map((t) => `<li class="card" style="min-height:0;flex-direction:row;gap:22px;padding:22px 40px">${ic(d.target_icon ?? 'monitor-smartphone', 'sm')}<div class="lb">${esc(t)}</div></li>`);
  return [
    '<div class="row center" style="gap:50px">',
    `<div class="card red">${ic(d.center_icon ?? 'bug')}<div class="lb">${(d.center ?? '').split('|').map(esc).join('<br>')}</div></div>`,
    `<div class="col" style="align-items:center"><div class="tx" style="color:var(--yellow);font-size:34px;font-weight:800">${esc(d.label ?? '')}</div><span class="arrow on" style="width:120px;height:120px">${ic('arrow-right')}</span></div>`,
    `<div class="col" style="gap:20px"><ul class="plain">${cards.join('')}</ul></div>`,
    '</div>',
    d.note ? `<p class="sub" style="text-align:center;margin-top:44px">${esc(d.note)}</p>` : '',
  ].join('\n');
}

function diagramHtml(d: Diagram): string {
  if (d.type === 'flow') return flowHtml(d);
  if (d.type === 'spread') return spreadHtml(d);
  throw new Error(`未対応の図解: ${d.type}`);
}

/** 図解のカード枚数（読み上げの目印の数）。 */
function diagramCards(d: Diagram): number {
  return d.type === 'flow' ? (d.nodes ?? []).length : (d.targets ?? []).length;
}

function buildLesson(g: Glossary, chapterIndex: number, totalTerms: number, termsBefore: number): { title: string; slides: string; script: string; pages: Page[] } {
  const plan = planChapters(g)[chapterIndex];
  const { chapter, terms } = plan;
  const sp = (t: string) => toSpeech(t, g);
  const pages: Page[] = [];
  const tag = (i: number) => `<small>【第${chapterIndex + 1}章 ${termsBefore + i}/${totalTerms}】</small>`;

  // 章扉
  pages.push({
    slide: [
      '<!-- _class: blue -->',
      '',
      '<div class="stage">',
      '<div class="row center" style="gap:100px;justify-content:flex-start">',
      '<div class="col">',
      `<div class="sub">第${chapterIndex + 1}章</div>`,
      `<div class="big white">${esc(chapter.title)}</div>`,
      `<div class="mid acc" style="font-size:54px">この章で押さえる ${terms.length} 語</div>`,
      progressBar(termsBefore, totalTerms),
      `<div class="sub">${termsBefore + 1}〜${termsBefore + terms.length} / ${totalTerms} 語</div>`,
      '</div>',
      `<span class="tri" style="width:360px;height:360px;color:var(--blue)">${ic(chapter.icon ?? 'shield')}</span>`,
      '</div>',
      '</div>',
    ].join('\n'),
    speech: sp(`第${chapterIndex + 1}章、${chapter.title}。${chapter.intro}`),
  });

  terms.forEach((t, i) => {
    const color = COLORS[i % COLORS.length];
    const head = `# ${tag(i + 1)}${esc(t.name)}`;
    // 1. フック（日常の例え）
    pages.push({
      slide: [
        `<!-- _class: ${color} -->`,
        '',
        head,
        '',
        '<p>たとえば、こんな場面</p>',
        '',
        '<div class="stage">',
        '<div class="row center" style="gap:90px">',
        `<div class="mid hook-text" style="font-size:84px">${t.hook_short.split('|').map(esc).join('<br>')}</div>`,
        `<div class="card on" style="min-height:300px;padding:50px 70px">${ic(t.hook_icon ?? t.icon, 'xl')}</div>`,
        '</div>',
        '</div>',
      ].join('\n'),
      speech: sp(t.hook),
    });
    // 2. 本質と仕組み（図解。カードが読み上げに合わせて出る）
    const n = diagramCards(t.diagram);
    pages.push({
      slide: [`<!-- _class: ${color} -->`, '', head, '', `<p><span class="acc">${esc(t.name)}</span>とは</p>`, '', '<div class="stage">', diagramHtml(t.diagram), '</div>'].join('\n'),
      speech: placeMarkers(sp(t.essence), n),
    });
    // 3. 試験・実務での見分け方
    const points = t.how_to_tell.slice(0, -1);
    const last = t.how_to_tell[t.how_to_tell.length - 1];
    pages.push({
      slide: [
        `<!-- _class: ${color} -->`,
        '',
        head,
        '',
        `<p>${esc(t.one_line)}</p>`,
        '',
        '<div class="stage">',
        '<div class="row center" style="gap:40px">',
        '<ul class="plain">',
        ...points.map((p) => `<li class="card on" style="min-width:420px">${ic('circle-check', 'sm')}<div class="lb">${esc(p.point)}</div></li>`),
        '</ul>',
        '</div>',
        `<div class="row center" style="margin-top:60px"><div class="badge">試験の鉄則：${esc(last.point)}</div></div>`,
        '</div>',
      ].join('\n'),
      speech: sp(points.map((p) => `▶${p.say}`).join('\n') + '\n' + last.say),
    });
  });

  // 対比のまとめ（比較の画面）
  const attrKeys = Object.keys(terms[0].attrs);
  pages.push({
    slide: [
      '<!-- _class: red -->',
      '',
      `# <small>【第${chapterIndex + 1}章】</small>違いのまとめ`,
      '',
      '<div class="stage">',
      '<div class="row center" style="gap:34px;align-items:stretch">',
      '<ul class="plain">',
      ...terms.map(
        (t, i) =>
          `<li class="card ${COLORS[i % COLORS.length]}" style="align-items:flex-start;text-align:left;padding:36px 44px">${ic(t.icon)}<div class="lb">${esc(t.name)}</div>${attrKeys
            .map((k) => `<div class="tx">${esc(k)}</div><div class="lb" style="font-size:36px;color:#fff">${esc(t.attrs[k] ?? '')}</div>`)
            .join('')}</li>`
      ),
      '</ul>',
      '</div>',
      `<div class="row center" style="margin-top:56px"><div class="badge">試験の鉄則：${esc(chapter.rule)}</div></div>`,
      '</div>',
    ].join('\n'),
    speech: sp(`三つの違いを、一言で言い切ります。\n${terms.map((t) => `▶${t.one_line}`).join('\n')}\n${chapter.rule}`),
  });

  // 章末の高速復習
  pages.push({
    slide: [
      '<!-- _class: green -->',
      '',
      `# <small>【第${chapterIndex + 1}章】</small>章末の復習`,
      '',
      '<div class="stage">',
      '<ul class="plain">',
      ...terms.map(
        (t, i) =>
          `<li class="line">${ic(t.icon, COLORS[i % COLORS.length])}<span class="nm ${COLORS[i % COLORS.length]}">${esc(t.name)}</span><span class="ds">${esc(t.one_line.replace(new RegExp(`^${t.name}は、?`), ''))}</span></li>`
      ),
      '</ul>',
      '</div>',
    ].join('\n'),
    speech: sp(`章末の復習です。\n${terms.map((t) => `▶${t.one_line}`).join('\n')}`),
  });

  const frontMatter = ['---', 'marp: true', 'theme: clean', 'paginate: false', '---', ''].join('\n');
  return {
    title: chapter.title,
    pages,
    slides: frontMatter + pages.map((p) => p.slide).join('\n\n---\n\n') + '\n',
    script: pages.map((p) => p.speech).join('\n---\n') + '\n',
  };
}

function main(): void {
  const name = process.argv[2];
  if (!name) {
    console.log('Usage: npm run build-course -- <用語フォルダ名>   例: it-terms');
    return;
  }
  const g = loadGlossary(path.join(REPO, 'glossary', name));
  const issues = validateGlossary(g);
  const iconNames = [
    ...g.terms.flatMap((t) => [t.icon, t.hook_icon, ...(t.diagram?.icons ?? []), t.diagram?.center_icon, t.diagram?.target_icon]),
    ...g.chapters.map((c) => c.icon),
  ].filter((n): n is string => !!n);
  for (const n of new Set(iconNames)) {
    if (!fs.existsSync(path.join(ICON_DIR, `${n}.svg`))) issues.push({ where: `アイコン ${n}`, message: 'assets/lucide/ にありません' });
  }
  if (issues.length > 0) {
    console.error('用語の定義に不備があります。直すまで、台本は作りません。');
    for (const i of issues) console.error(`  ${i.where}: ${i.message}`);
    process.exit(1);
  }

  const plan = planChapters(g);
  const totalTerms = plan.reduce((n, p) => n + p.terms.length, 0);
  const id = g.course.id;
  const scriptDir = path.join(REPO, 'scripts', id);
  const slideDir = path.join(REPO, 'slides', id);
  fs.mkdirSync(scriptDir, { recursive: true });
  fs.mkdirSync(slideDir, { recursive: true });

  const lessons: string[] = [];
  let before = 0;
  plan.forEach((p, ci) => {
    const lessonId = `${ci + 1}-1`;
    const lesson = buildLesson(g, ci, totalTerms, before);
    before += p.terms.length;
    const file = `${lessonId}_${lesson.title}`;
    fs.writeFileSync(path.join(scriptDir, `${file}.txt`), lesson.script, 'utf-8');
    fs.writeFileSync(path.join(slideDir, `${file}.md`), lesson.slides, 'utf-8');
    lessons.push(`  - id: ${lessonId}\n    title: ${lesson.title}\n    script: scripts/${id}/${file}.txt\n    slide: slides/${id}/${file}.md`);
    console.log(`  ${lessonId} ${lesson.title}: ${lesson.pages.length}ページ / 用語 ${p.terms.map((t) => t.name).join('・')}`);
  });

  const yaml = [
    `# 自動生成（npm run build-course -- ${name}）。直接は編集しない。用語の定義（glossary/${name}/）を直す。`,
    `id: ${id}`,
    `title: ${g.course.title}`,
    `host: ${g.course.host}`,
    'clarity: 1',
    `speakerId: ${g.course.speaker}`,
    'silenceDuration: 0.6      # ページの切り替わりの間（秒）',
    'background: none',
    'voice:',
    '  speedScale: 1.1',
    '  intonationScale: 1.0',
    '  pitchScale: 0',
    '  pauseLengthScale: 1.0',
    'subtitle: false',
    'lessons:',
    ...lessons,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(REPO, 'courses', `${id}.yaml`), yaml, 'utf-8');
  console.log(`\n作成: courses/${id}.yaml（全 ${totalTerms} 語）。次: npm run course -- ${id} --concat`);
}

main();
