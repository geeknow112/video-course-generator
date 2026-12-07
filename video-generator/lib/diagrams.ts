/**
 * 図解の部品。用語の定義（diagram: {type, ...}）から、暗い背景用の SVG を返す。
 * スライドごとに人が SVG を書かない。文字の羅列ではなく、箱と矢印で「流れ」「広がり」を見せる。
 *
 * 配色（3色）: 背景 #0b1220 / メイン #38bdf8 / アクセント #fde047（強調）と #ef4444（危険）
 */

import { Diagram } from './glossary';

const W = 1000;

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));

/** 長い語を、2行に分ける。 */
function lines(label: string, max = 5): string[] {
  if (label.length <= max) return [label];
  const mid = Math.ceil(label.length / 2);
  return [label.slice(0, mid), label.slice(mid)];
}

function box(x: number, y: number, w: number, h: number, label: string, kind: 'normal' | 'danger' | 'accent' = 'normal'): string {
  const stroke = { normal: '#38bdf8', danger: '#ef4444', accent: '#fde047' }[kind];
  const fill = { normal: '#0c4a6e', danger: '#450a0a', accent: '#422006' }[kind];
  const ls = lines(label);
  const fs = ls.some((l) => l.length > 5) ? 28 : 32;
  const ty = y + h / 2 + (ls.length === 1 ? fs / 3 : -fs / 4);
  const text = ls
    .map((l, i) => `<tspan x="${x + w / 2}" dy="${i === 0 ? 0 : fs * 1.25}">${esc(l)}</tspan>`)
    .join('');
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${fill}" stroke="${stroke}" stroke-width="5"/>` +
    `<text x="${x + w / 2}" y="${ty}" font-size="${fs}" font-weight="800" text-anchor="middle" fill="#fff">${text}</text>`;
}

const defs = '<defs><marker id="ar" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto"><path d="M0,0 L12,6 L0,12 z" fill="#fff"/></marker></defs>';

function flow(d: Diagram): string {
  const nodes = d.nodes ?? [];
  const n = nodes.length;
  const bw = n <= 3 ? 250 : 190;
  const gap = (W - 20 - n * bw) / (n - 1);
  const y = 70;
  const h = 120;
  let svg = defs;
  nodes.forEach((label, i) => {
    const x = 10 + i * (bw + gap);
    const kind = i === n - 1 ? 'danger' : i === 0 ? 'normal' : 'accent';
    svg += box(x, y, bw, h, label, kind);
    if (i < n - 1) {
      const x1 = x + bw + 4;
      const x2 = x + bw + gap - 8;
      svg += `<line x1="${x1}" y1="${y + h / 2}" x2="${x2}" y2="${y + h / 2}" stroke="#fff" stroke-width="6" marker-end="url(#ar)"/>`;
      const a = d.arrows?.[i];
      if (a) svg += `<text x="${(x1 + x2) / 2}" y="${y + h / 2 - 18}" font-size="26" font-weight="800" text-anchor="middle" fill="#fde047">${esc(a)}</text>`;
    }
  });
  if (d.note) svg += `<text x="${W / 2}" y="${y + h + 62}" font-size="30" font-weight="800" text-anchor="middle" fill="#cbd5e1">${esc(d.note)}</text>`;
  return `<svg viewBox="0 0 ${W} 280" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif">${svg}</svg>`;
}

function spread(d: Diagram): string {
  const targets = d.targets ?? [];
  const n = targets.length;
  const bh = 74;
  const gap = 22;
  const total = n * bh + (n - 1) * gap;
  const top = 40;
  const cy = top + total / 2;
  let svg = defs + box(40, cy - 60, 260, 120, d.center ?? '', 'danger');
  targets.forEach((t, i) => {
    const y = top + i * (bh + gap);
    svg += box(640, y, 250, bh, t, 'normal');
    svg += `<line x1="306" y1="${cy}" x2="632" y2="${y + bh / 2}" stroke="#fff" stroke-width="5" marker-end="url(#ar)"/>`;
  });
  if (d.label) svg += `<text x="400" y="${top - 6 > 0 ? top - 6 : 12}" font-size="26" font-weight="800" text-anchor="middle" fill="#fde047">${esc(d.label)}</text>`;
  const h = top + total + 70;
  if (d.note) svg += `<text x="${W / 2}" y="${top + total + 46}" font-size="30" font-weight="800" text-anchor="middle" fill="#cbd5e1">${esc(d.note)}</text>`;
  return `<svg viewBox="0 0 ${W} ${h}" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif">${svg}</svg>`;
}

export function renderDiagram(d: Diagram): string {
  if (d.type === 'flow') return flow(d);
  if (d.type === 'spread') return spread(d);
  throw new Error(`未対応の図解: ${(d as Diagram).type}`);
}
