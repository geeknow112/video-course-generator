/**
 * 動く背景（ループ動画）を作る。スライドは透明にして、この上に重ねる。
 * ゆっくり動くネットワーク図形と、ゆれる光。一度作れば、全ての動画で使い回す（output/_bg/ に保存）。
 *
 * ループが切れ目なくつながるよう、すべての動きを「周期 LOOP_SEC の整数倍」の正弦波で作る。
 */

import { chromium } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveFfmpeg } from './tools';

export const BG_LOOP_SEC = 12;
const FPS = 30;
const VERSION = 'v1';

export function backgroundPath(): string {
  return path.resolve(__dirname, '..', 'output', '_bg', `network_${VERSION}.mp4`);
}

/** 背景の動画が無ければ作る。あれば、そのパスを返す。 */
export async function ensureBackground(verbose = false): Promise<string> {
  const out = backgroundPath();
  if (fs.existsSync(out)) return out;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'course-bg-'));
  const total = BG_LOOP_SEC * FPS;
  if (verbose) console.log(`    背景の動画を作ります（初回のみ。${total}コマ）`);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  try {
    await page.setContent('<body style="margin:0;background:#07080f"><canvas id="c" width="1920" height="1080"></canvas></body>');
    await page.evaluate(
      ({ total, loopSec }) => {
        // 乱数は固定（毎回同じ背景になる）
        let seed = 12345;
        const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
        const N = 48;
        const nodes = Array.from({ length: N }, () => ({
          x: rnd() * 1920, y: rnd() * 1080,
          ax: 20 + rnd() * 60, ay: 20 + rnd() * 60,
          kx: 1 + Math.floor(rnd() * 2), ky: 1 + Math.floor(rnd() * 2),
          px: rnd() * Math.PI * 2, py: rnd() * Math.PI * 2,
          r: 3 + rnd() * 6, hot: rnd() < 0.12,
        }));
        const glows = [
          { x: 0.82, y: 0.38, r: 760, c: '99,102,241', a: 0.3, k: 1, p: 0 },
          { x: 0.15, y: 0.85, r: 640, c: '239,68,68', a: 0.10, k: 1, p: 2 },
          { x: 0.5, y: 0.1, r: 560, c: '56,189,248', a: 0.08, k: 2, p: 4 },
        ];
        const c = document.getElementById('c') as HTMLCanvasElement;
        const g = c.getContext('2d')!;
        (window as unknown as { draw: (i: number) => string }).draw = (i: number) => {
          const ph = (i / total) * Math.PI * 2; // 0〜2π で1周 = ループ
          g.fillStyle = '#07080f';
          g.fillRect(0, 0, 1920, 1080);
          for (const gl of glows) {
            const cx = (gl.x + 0.05 * Math.sin(ph * gl.k + gl.p)) * 1920;
            const cy = (gl.y + 0.05 * Math.cos(ph * gl.k + gl.p)) * 1080;
            const grad = g.createRadialGradient(cx, cy, 0, cx, cy, gl.r);
            grad.addColorStop(0, `rgba(${gl.c},${gl.a})`);
            grad.addColorStop(1, `rgba(${gl.c},0)`);
            g.fillStyle = grad;
            g.fillRect(0, 0, 1920, 1080);
          }
          const pts = nodes.map((n) => ({
            x: n.x + n.ax * Math.sin(ph * n.kx + n.px),
            y: n.y + n.ay * Math.sin(ph * n.ky + n.py),
            r: n.r, hot: n.hot,
          }));
          g.lineWidth = 2;
          for (let a = 0; a < pts.length; a++) {
            for (let b = a + 1; b < pts.length; b++) {
              const d = Math.hypot(pts[a].x - pts[b].x, pts[a].y - pts[b].y);
              if (d < 300) {
                g.strokeStyle = `rgba(100,116,160,${0.35 * (1 - d / 300)})`;
                g.beginPath(); g.moveTo(pts[a].x, pts[a].y); g.lineTo(pts[b].x, pts[b].y); g.stroke();
              }
            }
          }
          for (const p of pts) {
            g.fillStyle = p.hot ? 'rgba(239,68,68,0.9)' : 'rgba(120,134,175,0.75)';
            g.beginPath(); g.arc(p.x, p.y, p.hot ? p.r + 3 : p.r, 0, Math.PI * 2); g.fill();
          }
          return c.toDataURL('image/png');
        };
        void loopSec;
      },
      { total, loopSec: BG_LOOP_SEC }
    );
    for (let i = 0; i < total; i++) {
      const url: string = await page.evaluate((n) => (window as unknown as { draw: (i: number) => string }).draw(n), i);
      fs.writeFileSync(path.join(dir, `b${String(i + 1).padStart(4, '0')}.png`), Buffer.from(url.split(',')[1], 'base64'));
    }
  } finally {
    await page.close();
    await browser.close();
  }

  execFileSync(
    resolveFfmpeg(),
    ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'b%04d.png'), '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-an', out],
    { stdio: 'pipe' }
  );
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}
