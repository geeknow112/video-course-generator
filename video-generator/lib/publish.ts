/**
 * 成果物の公開（Qiita・GitHub・動画の一式）。
 *
 *  - Qiita: 用語の定義 → 章ごとの記事（Markdown + スライド画像）→ 自動検査 → qiita-devex12 に PR。
 *           既存の運用に合わせ、記事は queue/ に置く（マージが承認、公開は毎日12:00のスケジュール）。
 *           作業中のブランチに触れないよう、一時の worktree で作業する。
 *  - GitHub: docs/courses/<コースID>/README.md と画像を、このリポジトリの作業ツリーに作る（コミットは「4. 公開」で）。
 *  - 動画: アップロード用の一式（概要欄の文面・チャプター・クレジット）。
 *
 * push と PR を作れるのは、許可リスト（ALLOWED）に書いたリポジトリだけ。マージはしない。
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parse } from 'yaml';
import { Chapter, Glossary, Term, loadGlossary, planChapters } from './glossary';
import { buildSlidePdf } from './slides';

const REPO = path.resolve(__dirname, '..', '..');
const OUTPUT = path.resolve(__dirname, '..', 'output');

/** コースの設定で publish: false のものは、公開しない（参考動画を写したテストなど）。 */
export function assertPublishable(courseId: string): void {
  const c = parse(fs.readFileSync(path.join(REPO, 'courses', `${courseId}.yaml`), 'utf-8')) as { publish?: boolean };
  if (c.publish === false) throw new Error(`このコースは、公開しない設定です（courses/${courseId}.yaml の publish: false）`);
}

/** push・PR を許可するリポジトリ（これ以外には、何も出さない）。 */
const ALLOWED = {
  qiita: {
    path: path.resolve(REPO, '..', 'qiita-devex12'),
    slug: 'geeknow112/qiita-devex12',
    base: 'main',
    dir: 'queue',
    raw: 'https://raw.githubusercontent.com/geeknow112/qiita-devex12/main/images',
  },
};

export interface QaItem {
  level: 'error' | 'warn';
  message: string;
}

export interface Article {
  chapterId: string;
  slug: string;
  title: string;
  tags: string[];
  /** frontmatter つきの Markdown 全文 */
  markdown: string;
  /** 記事に使う画像（元ファイル → images/<slug>/<名前>） */
  images: { src: string; name: string }[];
  qa: QaItem[];
}

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
const gh = (cwd: string, args: string[]) => execFileSync('gh', args, { cwd, encoding: 'utf8', stdio: 'pipe' });

/** コース ID に対応する、用語のフォルダと定義を探す。 */
export function glossaryForCourse(courseId: string): { dir: string; g: Glossary } {
  const root = path.join(REPO, 'glossary');
  for (const d of fs.readdirSync(root)) {
    const f = path.join(root, d, '_chapters.yaml');
    if (!fs.existsSync(f)) continue;
    const meta = parse(fs.readFileSync(f, 'utf-8')) as { course?: { id?: string } };
    if (meta.course?.id === courseId) return { dir: d, g: loadGlossary(path.join(root, d)) };
  }
  throw new Error(`このコースの用語の定義がありません: ${courseId}（glossary/ に、course.id が一致するものが必要）`);
}

const slugOf = (courseId: string, chapterId: string) => `${courseId.replace(/^\d+_/, '')}-${chapterId}`.replace(/_/g, '-');

/** スライド画像の場所（UIの「スライド確認」で作ったもの）。 */
function shotPath(courseId: string, lessonId: string, page: number): string {
  return path.join(OUTPUT, '_slides', courseId, `${lessonId}_${String(page).padStart(2, '0')}.png`);
}

const FORBIDDEN = [/社長/, /御社/, /株式会社/, /Generated with Claude/, /Co-Authored-By/];

/** 章のタグ。_chapters.yaml の qiita_tags があればそれ、無ければ既定。「/」は使えない。 */
function tagsOf(chapter: Chapter & { qiita_tags?: string[] }, g: Glossary): string[] {
  const base = chapter.qiita_tags ?? [];
  return [...new Set([...base, ...(g.course.tags ?? [])])].slice(0, 5);
}

function quizOf(t: Term): { q: string; a: string }[] {
  const last = t.how_to_tell[t.how_to_tell.length - 1].point;
  const m = last.match(/「(.+?)」が出たら、?(.+)/);
  const out: { q: string; a: string }[] = [];
  if (m) out.push({ q: `試験の問題文に「${m[1]}」という言葉が出てきました。当てはまる用語は何ですか。`, a: `${m[2]}です。` });
  const keys = Object.keys(t.attrs);
  if (keys[0]) out.push({ q: `${t.name}の「${keys[0]}」は、何ですか。`, a: `${t.attrs[keys[0]]}です。` });
  return out;
}

/** 文を2つずつの段落にまとめる（1文ごとの改行は、読みにくい）。 */
function paragraphs(text: string): string {
  const sents = text.match(/[^。]+。?/g)?.map((x) => x.trim()).filter(Boolean) ?? [text];
  const out: string[] = [];
  for (let i = 0; i < sents.length; i += 2) out.push(sents.slice(i, i + 2).join(''));
  return out.join('\n\n');
}

const CREDIT = [
  '## 素材・出典',
  '',
  '- スライドのアイコン: [Lucide](https://lucide.dev/)（ISC License）',
  '- 用語の説明は、一般的な解説をもとに、独自に整理したものです。試験の最新の出題範囲は、公式の情報をご確認ください。',
].join('\n');

/** 1章ぶんの記事を作る。 */
function buildArticle(courseId: string, g: Glossary, chapterIndex: number): Article {
  const plan = planChapters(g)[chapterIndex];
  const { chapter, terms } = plan;
  const lessonId = `${chapterIndex + 1}-1`;
  const slug = slugOf(courseId, chapter.id);
  const base = `${ALLOWED.qiita.raw}/${slug}`;
  const images: { src: string; name: string }[] = [];
  const addImage = (page: number, name: string): string => {
    images.push({ src: shotPath(courseId, lessonId, page), name });
    return `${base}/${name}`;
  };

  const names = terms.map((t) => t.name);
  const label = g.course.label ? `【${g.course.label}】` : '';
  const title = `${names.join('・')}の違いを、一言で言い切る｜${chapter.title}${label}`;
  const attrKeys = Object.keys(terms[0].attrs);
  const compareUrl = addImage(2 + 3 * terms.length, 'compare.png');

  const sections: string[] = [];
  sections.push(
    [
      `${g.course.exam ?? 'ITの学習'}で、混同しやすい用語を、${names.map((n) => `**${n}**`).join('、')}の${terms.length}つに絞って整理します。`,
      '1つずつ、「例え → 仕組み → 試験での見分け方」の順に説明し、最後に、違いの一言まとめと、確認クイズ（答えは折りたたみ）を付けています。',
      '',
      '## 最初に結論：違いの一言',
      '',
      `> ${chapter.rule}`,
      '',
      `| 用語 | ${attrKeys.join(' | ')} |`,
      `| --- | ${attrKeys.map(() => '---').join(' | ')} |`,
      ...terms.map((t) => `| **${t.name}** | ${attrKeys.map((k) => t.attrs[k] ?? '').join(' | ')} |`),
      '',
      `![${names.join('・')}の違いのまとめ](${compareUrl})`,
    ].join('\n')
  );

  terms.forEach((t, i) => {
    const essenceUrl = addImage(3 + 3 * i, `${t.id}.png`);
    const last = t.how_to_tell[t.how_to_tell.length - 1];
    sections.push(
      [
        `## ${t.name}`,
        '',
        '### たとえば',
        '',
        t.hook,
        '',
        '### 仕組み',
        '',
        paragraphs(t.essence),
        '',
        `![${t.name}の仕組み](${essenceUrl})`,
        '',
        '### 試験での見分け方',
        '',
        ...t.how_to_tell.slice(0, -1).map((p) => `- ${p.point}`),
        '',
        `> **試験の鉄則**：${last.point}`,
      ].join('\n')
    );
  });

  const note = (chapter as Chapter & { field_note?: string }).field_note;
  if (note) sections.push(['## 現場での一言', '', `> ${note.trim()}`].join('\n'));
  sections.push(['## 章末の高速復習', '', ...terms.map((t) => `- **${t.name}**：${t.one_line.replace(new RegExp(`^${t.name}は、?`), '')}`)].join('\n'));

  const quiz: string[] = ['## 確認クイズ', ''];
  let n = 1;
  for (const t of terms) {
    for (const q of quizOf(t)) {
      quiz.push(`**Q${n}.** ${q.q}`, '', '<details><summary>答え</summary>', '', q.a, '', '</details>', '');
      n++;
    }
  }
  sections.push(quiz.join('\n'));
  sections.push(CREDIT);

  const tags = tagsOf(chapter as Chapter & { qiita_tags?: string[] }, g);
  const front = ['---', 'title: >-', `  ${title}`, 'tags:', ...tags.map((t) => `  - ${t}`), 'private: false', "updated_at: ''", 'id: null', 'organization_url_name: null', 'slide: false', 'ignorePublish: false', '---', ''].join('\n');
  const markdown = front + '\n' + sections.join('\n\n') + '\n';

  // 自動検査
  const qa: QaItem[] = [];
  const err = (m: string) => qa.push({ level: 'error', message: m });
  for (const im of images) if (!fs.existsSync(im.src)) err(`画像がありません（先に「スライド確認」で画像を作る）: ${path.basename(im.src)}`);
  if (images.length < 2) err('実画面の画像が足りません（最低2枚）');
  if (!markdown.includes('| --- |')) err('比較表がありません');
  if (!markdown.includes('<details>')) err('確認クイズがありません');
  if (tags.some((t) => t.includes('/'))) err('タグに「/」が入っています（Qiita で投稿が 403 になる）');
  if (tags.length > 5) err('タグが5個を超えています');
  for (const re of FORBIDDEN) if (re.test(markdown)) err(`公開してはいけない語が入っています: ${re.source}`);
  const ctas = (markdown.match(/Udemy|クーポン/g) ?? []).length;
  if (ctas > 1) err('CTA が2箇所以上あります（末尾の1箇所だけ）');
  const chars = markdown.replace(/\s/g, '').length;
  if (chars < 2500) qa.push({ level: 'warn', message: `本文が ${chars} 文字です（2500 文字以上が目安）` });
  if (!markdown.includes('Lucide')) err('素材のライセンス表記がありません');
  if (!note) qa.push({ level: 'warn', message: '「現場での一言」（実際の経験・数字）が未記入です。自動で組んだ解説だけだと、一般論の記事になります。_chapters.yaml の field_note に書いてください' });

  return { chapterId: chapter.id, slug, title, tags, markdown, images, qa };
}

export function buildArticles(courseId: string): Article[] {
  const { g } = glossaryForCourse(courseId);
  return planChapters(g).map((_, i) => buildArticle(courseId, g, i));
}

/** Qiita 用の PR を作る。作業中のブランチに触れないよう、一時の worktree で行う。 */
export function createQiitaPr(courseId: string, slug: string): { url: string; branch: string } {
  const article = buildArticles(courseId).find((a) => a.slug === slug);
  if (!article) throw new Error('記事が見つかりません');
  const errors = article.qa.filter((q) => q.level === 'error');
  if (errors.length > 0) throw new Error(`自動検査に不合格です:\n${errors.map((e) => '・' + e.message).join('\n')}`);

  const A = ALLOWED.qiita;
  const remote = git(A.path, ['remote', 'get-url', 'origin']).trim();
  if (!remote.includes(A.slug)) throw new Error(`許可していないリポジトリです: ${remote}`);

  git(A.path, ['fetch', '-q', 'origin', A.base]);
  const branch = `article/${slug}`;
  const exists =
    git(A.path, ['branch', '--list', branch]).trim() !== '' || git(A.path, ['ls-remote', '--heads', 'origin', branch]).trim() !== '';
  if (exists) throw new Error(`ブランチ ${branch} がすでにあります。重複を避けるため、作成しません（既存のPRを確認してください）`);

  const wt = path.join(os.tmpdir(), `qiita-wt-${slug}`);
  fs.rmSync(wt, { recursive: true, force: true });
  git(A.path, ['worktree', 'add', '-q', '-b', branch, wt, `origin/${A.base}`]);
  try {
    fs.mkdirSync(path.join(wt, A.dir), { recursive: true });
    fs.writeFileSync(path.join(wt, A.dir, `${slug}.md`), article.markdown, 'utf-8');
    fs.mkdirSync(path.join(wt, 'images', slug), { recursive: true });
    for (const im of article.images) fs.copyFileSync(im.src, path.join(wt, 'images', slug, im.name));
    git(wt, ['add', '--', `${A.dir}/${slug}.md`, `images/${slug}`]);
    git(wt, ['commit', '-q', '-m', `記事の下書き: ${article.title}`]);
    git(wt, ['push', '-q', '-u', 'origin', branch]);
    const body = [
      '## 概要',
      `用語の定義から自動で組み立てた記事の下書きです（${article.title}）。`,
      '',
      '## 確認してほしいこと',
      '- 用語の説明が、試験の範囲として正しいか',
      '- 図の見た目（画像）が、記事の中で読めるか',
      '- 公開してよいか（マージ後、queue/ の順番に、毎日12:00に公開されます）',
      '',
      '## 自動検査',
      '画像・比較表・確認クイズ・タグ・禁止語・ライセンス表記を、すべて通過しています。',
    ].join('\n');
    const out = gh(wt, ['pr', 'create', '--base', A.base, '--head', branch, '--title', `記事の下書き: ${article.title}`, '--body', body]).trim();
    return { url: out.split('\n').pop() ?? out, branch };
  } finally {
    try { git(A.path, ['worktree', 'remove', '--force', wt]); } catch { /* 後始末の失敗は、PR 作成の結果に影響しない */ }
  }
}

/** GitHub 用: docs/courses/<コースID>/README.md と画像を作る（コミットは「4. 公開」で）。 */
export function writeReadme(courseId: string): { files: string[] } {
  const { dir, g } = glossaryForCourse(courseId);
  const plan = planChapters(g);
  const outDir = path.join(REPO, 'docs', 'courses', courseId);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'images'), { recursive: true });
  const files: string[] = [];
  const lines: string[] = [`# ${g.course.title}`, '', '用語の定義から、台本・スライド・動画を自動で作る教材です。', '', '## 章と用語', ''];
  plan.forEach((p, ci) => {
    lines.push(`### 第${ci + 1}章 ${p.chapter.title}`, '', `${p.chapter.intro}`, '', `> ${p.chapter.rule}`, '', '| 用語 | 一言 |', '| --- | --- |');
    p.terms.forEach((t) => lines.push(`| ${t.name} | ${t.one_line} |`));
    const src = shotPath(courseId, `${ci + 1}-1`, 2 + 3 * p.terms.length);
    if (fs.existsSync(src)) {
      const name = `chapter${ci + 1}-compare.png`;
      fs.copyFileSync(src, path.join(outDir, 'images', name));
      files.push(`docs/courses/${courseId}/images/${name}`);
      lines.push('', `![第${ci + 1}章 違いのまとめ](images/${name})`);
    }
    lines.push('');
  });
  lines.push(
    '## 中身',
    '',
    `- 用語の定義: [\`glossary/${dir}/\`](../../../glossary/${dir}/)`,
    `- 台本: [\`scripts/${courseId}/\`](../../../scripts/${courseId}/)`,
    `- スライドの元: [\`slides/${courseId}/\`](../../../slides/${courseId}/)`,
    '',
    '## 素材・ライセンス',
    '',
    '- アイコン: [Lucide](https://lucide.dev/)（ISC License。`assets/lucide/LICENSE.txt`）',
    '- 動画の音声: AivisSpeech の「ほのか」を使う場合は、声のクレジット（声は x.com/dopoiro のAI）を、動画の概要欄に入れる',
    ''
  );
  fs.writeFileSync(path.join(outDir, 'README.md'), lines.join('\n'), 'utf-8');
  files.unshift(`docs/courses/${courseId}/README.md`);
  return { files };
}

/** Speaker Deck 用: 章ごとのスライドの PDF と、タイトル・説明文。アップロードは手動（公式の投稿 API が無いため）。 */
export function slidePdfs(courseId: string): { lesson: string; title: string; description: string; file: string; name: string }[] {
  const course = parse(fs.readFileSync(path.join(REPO, 'courses', `${courseId}.yaml`), 'utf-8')) as { title: string; lessons: { id: string; title: string; slide: string }[] };
  let g: Glossary | null = null;
  try { g = glossaryForCourse(courseId).g; } catch { g = null; }
  const plan = g ? planChapters(g) : null;
  const dir = path.join(OUTPUT, '_publish', courseId);
  return course.lessons.map((l, i) => {
    const name = `${courseId}_${l.id}.pdf`;
    const file = path.join(dir, name);
    buildSlidePdf(path.resolve(REPO, l.slide), file);
    if (!plan) {
      // 用語の定義が無いコース: コースの名前とレッスン名から作る
      return { lesson: l.id, title: `${course.title} ${l.id} ${l.title}`, description: `${course.title}
${l.title}

アイコン: Lucide（ISC License）`, file, name };
    }
    const { chapter, terms } = plan[i];
    const title = `第${i + 1}章 ${chapter.title}：${terms.map((t) => t.name).join('・')}の違い${g?.course.label ? `【${g.course.label}】` : ''}`;
    const description = [
      `${chapter.intro}`,
      '',
      `試験の鉄則：${chapter.rule}`,
      '',
      ...terms.map((t) => `・${t.name}：${t.one_line}`),
      '',
      'アイコン: Lucide（ISC License）',
    ].join('\n');
    return { lesson: l.id, title, description, file, name };
  });
}

/** 動画のアップロード用の一式（概要欄の文面・チャプター・クレジット）。 */
export function videoPack(courseId: string): { text: string; file: string; mp4: string | null } {
  const courseTitle = (parse(fs.readFileSync(path.join(REPO, 'courses', `${courseId}.yaml`), 'utf-8')) as { title: string }).title;
  const g = { course: { title: courseTitle } };
  const mp4 = path.join(OUTPUT, `${courseId}_full.mp4`);
  const chapters = path.join(OUTPUT, `${courseId}_chapters.txt`);
  const ch = fs.existsSync(chapters) ? fs.readFileSync(chapters, 'utf-8').trim() : '（総集編が未生成です。先に「2. 生成」を実行してください）';
  const text = [
    `タイトル案: ${g.course.title}`,
    '',
    '概要欄:',
    `${g.course.title}。混同しやすい用語を、例え → 仕組み → 見分け方、の順に、聞き流しで確認できます。`,
    '',
    'チャプター:',
    ch,
    '',
    '素材・クレジット:',
    '声は x.com/dopoiro のAI（AivisSpeech「ほのか」）',
    'アイコン: Lucide（ISC License）',
    '',
  ].join('\n');
  const dir = path.join(OUTPUT, '_publish', courseId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'video_pack.txt');
  fs.writeFileSync(file, text, 'utf-8');
  return { text, file, mp4: fs.existsSync(mp4) ? mp4 : null };
}
