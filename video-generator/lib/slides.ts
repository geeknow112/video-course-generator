/**
 * Marp スライド（.md）から HTML への変換。
 *
 * これまでパイプラインに入っておらず、手作業で HTML を作る必要があった。
 */

import { execFileSync, execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { splitPages } from './check-script';

const THEME_DIR = path.resolve(__dirname, '..', '..', 'slides', 'theme');

/** スライドの front matter の `theme:` に対応するカスタムテーマ CSS を、slides/theme/ から探す。 */
function findThemeCss(markdown: string): string | null {
  const fm = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const name = fm?.[1].match(/^theme:\s*([^\s#]+)/m)?.[1];
  if (!name || !fs.existsSync(THEME_DIR)) return null;
  for (const file of fs.readdirSync(THEME_DIR)) {
    if (!file.endsWith('.css')) continue;
    const css = fs.readFileSync(path.join(THEME_DIR, file), 'utf-8');
    if (new RegExp(`@theme\\s+${name}\\b`).test(css)) return path.join(THEME_DIR, file);
  }
  return null;
}

/** 台本のページ全文を、各スライドの `_footer` ディレクティブとして差し込む（字幕）。 */
export function injectSubtitles(markdown: string, script: string): string {
  const pages = splitPages(script);
  const m = markdown.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/);
  const head = m ? m[0] : '';
  const body = markdown.slice(head.length);

  let inFence = false;
  let index = 0;
  const out: string[] = [];
  const pushSubtitle = () => {
    const text = pages[index];
    if (text === undefined) return;
    // ▶ は「ここで箇条書きを1つ出す」という台本の目印。字幕には出さない
    const oneLine = text.replace(/▶/g, '').replace(/\s*\r?\n\s*/g, ' ').replace(/--/g, '－－');
    out.push(`<!-- _footer: ${JSON.stringify(oneLine)} -->`);
  };
  pushSubtitle();
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence && /^---[ \t]*$/.test(line)) {
      index++;
      out.push(line);
      pushSubtitle();
      continue;
    }
    out.push(line);
  }
  return head + out.join('\n');
}

/**
 * marp を起動するコマンド列を決める。
 * Windows では marp/npx の実体が .cmd で、Node 20 以降は shell 経由でないと
 * spawn が EINVAL になるため、シェル実行前提の文字列として返す。
 */
function marpCommand(): string {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  try {
    execFileSync(probe, ['marp'], { stdio: 'pipe' });
    return 'marp';
  } catch {
    return 'npx --yes @marp-team/marp-cli@latest';
  }
}

function quote(value: string): string {
  return `"${value}"`;
}

const ICON_DIR = path.resolve(__dirname, '..', '..', 'assets', 'lucide');

/** `{{icon:名前[:クラス]}}` を、線のアイコン（SVG）に置き換える。 */
export function expandIcons(markdown: string): string {
  return markdown.replace(/\{\{icon:([\w-]+)(?::([\w -]+))?\}\}/g, (_m, name: string, cls?: string) => {
    const file = path.join(ICON_DIR, `${name}.svg`);
    if (!fs.existsSync(file)) throw new Error(`アイコンがありません: ${name}（assets/lucide/）`);
    const svg = fs.readFileSync(file, 'utf-8')
      .replace(/\s+width="24"/, '')
      .replace(/\s+height="24"/, '')
      .replace('<svg', `<svg class="ic ${cls ?? ''}"`)
      .replace(/\s*[\r\n]+\s*/g, ' ');
    return svg;
  });
}

export interface BuildOptions {
  /** 指定すると、台本の各ページを字幕としてスライド下部に差し込む。 */
  subtitleScript?: string;
}

/**
 * スライドを PDF にする（Speaker Deck などへのアップロード用）。字幕は入れない。
 * アイコンの置き換えは、動画用の HTML と同じ。
 */
export function buildSlidePdf(sourcePath: string, pdfPath: string): void {
  if (!fs.existsSync(sourcePath)) throw new Error(`スライドのソースがありません: ${sourcePath}`);
  fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
  const markdown = fs.readFileSync(sourcePath, 'utf-8');
  const themeCss = findThemeCss(markdown);
  const temp = sourcePath.replace(/\.md$/i, '.__pdf.md');
  fs.writeFileSync(temp, expandIcons(markdown), 'utf-8');
  const command = [
    marpCommand(), quote(temp), '--pdf', '--html', '--allow-local-files',
    ...(themeCss ? ['--theme-set', quote(themeCss)] : []),
    '-o', quote(pdfPath),
  ].join(' ');
  try {
    execSync(command, { stdio: 'pipe' });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim();
    throw new Error(`PDF の変換に失敗しました: ${sourcePath}${stderr ? `\n${stderr}` : ''}`);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
  if (!fs.existsSync(pdfPath)) throw new Error(`PDF が出力されませんでした: ${pdfPath}`);
}

export function buildSlideHtml(sourcePath: string, htmlPath: string, options: BuildOptions = {}): void {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`スライドのソースがありません: ${sourcePath}`);
  }

  fs.mkdirSync(path.dirname(htmlPath), { recursive: true });

  const markdown = fs.readFileSync(sourcePath, 'utf-8');
  const themeCss = findThemeCss(markdown);

  // 加工したときは、画像などの相対パスを保つため、ソースと同じフォルダに一時ファイルを作る
  //  - 字幕: 台本の各ページを `_footer` として差し込む
  //  - 絵: `{{icon:名前}}` や `{{icon:名前:クラス}}` を、assets/lucide/ の SVG に置き換える（色は CSS で変えられる）
  let working = markdown;
  if (options.subtitleScript) working = injectSubtitles(working, fs.readFileSync(options.subtitleScript, 'utf-8'));
  working = expandIcons(working);
  let input = sourcePath;
  let temp: string | null = null;
  if (working !== markdown) {
    temp = sourcePath.replace(/\.md$/i, '.__build.md');
    fs.writeFileSync(temp, working, 'utf-8');
    input = temp;
  }

  const command = [
    marpCommand(),
    quote(input),
    '--html',
    '--allow-local-files',
    ...(themeCss ? ['--theme-set', quote(themeCss)] : []),
    '-o',
    quote(htmlPath),
  ].join(' ');

  try {
    execSync(command, { stdio: 'pipe' });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim();
    throw new Error(`Marp の変換に失敗しました: ${sourcePath}${stderr ? `\n${stderr}` : ''}`);
  } finally {
    if (temp && fs.existsSync(temp)) fs.unlinkSync(temp);
  }

  if (!fs.existsSync(htmlPath)) {
    throw new Error(`Marp が HTML を出力しませんでした: ${htmlPath}`);
  }
}
