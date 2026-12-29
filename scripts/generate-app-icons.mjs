#!/usr/bin/env node
/**
 * Generates crisp anti-aliased RGBA PNG app icons for openRunner from our vector SVGs
 * using local headless Chrome Canvas (zero native npm build deps, exact pixel sizes & true alpha).
 *
 * Primary icon: R6 (Warm Alabaster + Obsidian + Vermilion Two-Arm Running R)
 * Dynamic Android launcher aliases: R6 (default), R5, T4, T4D
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const assetsDir = path.join(repoRoot, 'apps', 'mobile', 'assets');
const nativeIconsDir = path.join(repoRoot, 'apps', 'mobile', 'native', 'android-icons');

const SAFE_SCALE = 0.76; // Places artwork comfortably inside Android's 72dp/108dp adaptive mask

function wrapScaled(inner, scale = SAFE_SCALE) {
  return `<g transform="translate(512 512) scale(${scale}) translate(-512 -512)">${inner}</g>`;
}

const R6_FG_INNER = `
  <path d="M492 368 C588 364, 672 394, 668 456 C666 492, 636 508, 578 510" fill="none" stroke="#FF4D24" stroke-width="64" stroke-linecap="round"/>
  <path d="M446 558 C554 590, 646 650, 722 758" fill="none" stroke="#FF4D24" stroke-width="68" stroke-linecap="round"/>
  <circle cx="530" cy="242" r="52" fill="#141820"/>
  <path d="M266 462 C336 394, 412 364, 492 368" fill="none" stroke="#141820" stroke-width="64" stroke-linecap="round"/>
  <path d="M492 368 C466 478, 422 614, 302 758" fill="none" stroke="#141820" stroke-width="68" stroke-linecap="round"/>
`;

const R5_FG_INNER = `
  <circle cx="530" cy="242" r="52" fill="#FFFFFF"/>
  <path d="M492 368 C588 364, 672 394, 668 456 C666 492, 636 508, 578 510" fill="none" stroke="#FFFFFF" stroke-width="64" stroke-linecap="round"/>
  <path d="M446 558 C554 590, 646 650, 722 758" fill="none" stroke="#FFFFFF" stroke-width="68" stroke-linecap="round"/>
  <path d="M266 462 C336 394, 412 364, 492 368" fill="none" stroke="#FFFFFF" stroke-width="64" stroke-linecap="round"/>
  <path d="M492 368 C466 478, 422 614, 302 758" fill="none" stroke="#FFFFFF" stroke-width="68" stroke-linecap="round"/>
`;

const R_MONO_INNER = `
  <circle cx="530" cy="242" r="50" fill="#FFFFFF"/>
  <path d="M492 368 C588 364, 672 394, 668 456 C666 492, 636 508, 578 510" fill="none" stroke="#FFFFFF" stroke-width="62" stroke-linecap="round"/>
  <path d="M446 558 C554 590, 646 650, 722 758" fill="none" stroke="#FFFFFF" stroke-width="66" stroke-linecap="round"/>
  <path d="M266 462 C336 394, 412 364, 492 368" fill="none" stroke="#FFFFFF" stroke-width="62" stroke-linecap="round"/>
  <path d="M492 368 C466 478, 422 614, 302 758" fill="none" stroke="#FFFFFF" stroke-width="66" stroke-linecap="round"/>
`;

const T4_FG_INNER = `
  <path d="M254 744 C254 484, 412 316, 734 316" fill="none" stroke="#141820" stroke-width="68" stroke-linecap="round"/>
  <path d="M398 744 C398 558, 502 454, 734 454" fill="none" stroke="#FF4D24" stroke-width="68" stroke-linecap="round"/>
  <path d="M540 744 C540 634, 606 592, 734 592" fill="none" stroke="#141820" stroke-width="46" stroke-linecap="round" opacity="0.18"/>
`;

const T4D_FG_INNER = `
  <path d="M254 744 C254 484, 412 316, 734 316" fill="none" stroke="#F8FAFC" stroke-width="68" stroke-linecap="round"/>
  <path d="M398 744 C398 558, 502 454, 734 454" fill="none" stroke="#FF4D24" stroke-width="68" stroke-linecap="round"/>
  <path d="M540 744 C540 634, 606 592, 734 592" fill="none" stroke="#F8FAFC" stroke-width="46" stroke-linecap="round" opacity="0.22"/>
`;

const T4_MONO_INNER = `
  <path d="M254 744 C254 484, 412 316, 734 316" fill="none" stroke="#FFFFFF" stroke-width="68" stroke-linecap="round"/>
  <path d="M398 744 C398 558, 502 454, 734 454" fill="none" stroke="#FFFFFF" stroke-width="68" stroke-linecap="round" opacity="0.72"/>
  <path d="M540 744 C540 634, 606 592, 734 592" fill="none" stroke="#FFFFFF" stroke-width="44" stroke-linecap="round" opacity="0.38"/>
`;

const BG_ALABASTER = `<rect width="1024" height="1024" fill="#F7F5F0"/>`;
const BG_VERMILION = `
  <defs>
    <linearGradient id="bgVerm" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FF632D"/>
      <stop offset="100%" stop-color="#D92312"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#bgVerm)"/>
`;
const BG_OBSIDIAN = `<rect width="1024" height="1024" fill="#11141B"/>`;

function svgDoc(inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${inner}</svg>`;
}

const JOBS = [
  // Primary R6 Expo Assets
  {
    out: path.join(assetsDir, 'icon.png'),
    size: 1024,
    svg: svgDoc(BG_ALABASTER + R6_FG_INNER),
  },
  {
    out: path.join(assetsDir, 'android-icon-foreground.png'),
    size: 1024,
    svg: svgDoc(wrapScaled(R6_FG_INNER)),
  },
  {
    out: path.join(assetsDir, 'android-icon-background.png'),
    size: 1024,
    svg: svgDoc(BG_ALABASTER),
  },
  {
    out: path.join(assetsDir, 'android-icon-monochrome.png'),
    size: 1024,
    svg: svgDoc(wrapScaled(R_MONO_INNER)),
  },
  {
    out: path.join(assetsDir, 'splash-icon.png'),
    size: 1024,
    svg: svgDoc(R6_FG_INNER),
  },
  {
    out: path.join(assetsDir, 'favicon.png'),
    size: 192,
    svg: svgDoc(`<clipPath id="fav"><rect width="1024" height="1024" rx="220"/></clipPath><g clip-path="url(#fav)">${BG_ALABASTER}${R6_FG_INNER}</g>`),
  },

  // Dynamic Android Adaptive Icon sets (512x512 drawable-nodpi -> crisp at xxxhdpi 432px)
  // 1. R6
  { out: path.join(nativeIconsDir, 'ic_launcher_fg_r6.png'), size: 512, svg: svgDoc(wrapScaled(R6_FG_INNER)) },
  { out: path.join(nativeIconsDir, 'ic_launcher_bg_r6.png'), size: 512, svg: svgDoc(BG_ALABASTER) },
  { out: path.join(nativeIconsDir, 'ic_launcher_mono_r6.png'), size: 512, svg: svgDoc(wrapScaled(R_MONO_INNER)) },
  { out: path.join(nativeIconsDir, 'ic_launcher_legacy_r6.png'), size: 512, svg: svgDoc(BG_ALABASTER + R6_FG_INNER) },

  // 2. R5
  { out: path.join(nativeIconsDir, 'ic_launcher_fg_r5.png'), size: 512, svg: svgDoc(wrapScaled(R5_FG_INNER)) },
  { out: path.join(nativeIconsDir, 'ic_launcher_bg_r5.png'), size: 512, svg: svgDoc(BG_VERMILION) },
  { out: path.join(nativeIconsDir, 'ic_launcher_mono_r5.png'), size: 512, svg: svgDoc(wrapScaled(R_MONO_INNER)) },
  { out: path.join(nativeIconsDir, 'ic_launcher_legacy_r5.png'), size: 512, svg: svgDoc(BG_VERMILION + R5_FG_INNER) },

  // 3. T4
  { out: path.join(nativeIconsDir, 'ic_launcher_fg_t4.png'), size: 512, svg: svgDoc(wrapScaled(T4_FG_INNER)) },
  { out: path.join(nativeIconsDir, 'ic_launcher_bg_t4.png'), size: 512, svg: svgDoc(BG_ALABASTER) },
  { out: path.join(nativeIconsDir, 'ic_launcher_mono_t4.png'), size: 512, svg: svgDoc(wrapScaled(T4_MONO_INNER)) },
  { out: path.join(nativeIconsDir, 'ic_launcher_legacy_t4.png'), size: 512, svg: svgDoc(BG_ALABASTER + T4_FG_INNER) },

  // 4. T4D
  { out: path.join(nativeIconsDir, 'ic_launcher_fg_t4d.png'), size: 512, svg: svgDoc(wrapScaled(T4D_FG_INNER)) },
  { out: path.join(nativeIconsDir, 'ic_launcher_bg_t4d.png'), size: 512, svg: svgDoc(BG_OBSIDIAN) },
  { out: path.join(nativeIconsDir, 'ic_launcher_mono_t4d.png'), size: 512, svg: svgDoc(wrapScaled(T4_MONO_INNER)) },
  { out: path.join(nativeIconsDir, 'ic_launcher_legacy_t4d.png'), size: 512, svg: svgDoc(BG_OBSIDIAN + T4D_FG_INNER) },
];

function findChrome() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    throw new Error('Could not find Chrome or Edge to rasterize SVGs.');
  }

  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(nativeIconsDir, { recursive: true });

  let resolveDone;
  let rejectDone;
  const donePromise = new Promise((res, rej) => {
    resolveDone = res;
    rejectDone = rej;
  });

  const payloadJobs = JOBS.map((j, idx) => ({ idx, size: j.size, svg: j.svg }));
  let writtenCount = 0;

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      const html = `<!DOCTYPE html><html><body><script>
        const jobs = ${JSON.stringify(payloadJobs)};
        async function run() {
          for (const job of jobs) {
            const blob = new Blob([job.svg], { type: 'image/svg+xml;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const img = new Image();
            await new Promise((resolve, reject) => {
              img.onload = resolve;
              img.onerror = reject;
              img.src = url;
            });
            const canvas = document.createElement('canvas');
            canvas.width = job.size;
            canvas.height = job.size;
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, job.size, job.size);
            ctx.drawImage(img, 0, 0, job.size, job.size);
            URL.revokeObjectURL(url);
            const dataUrl = canvas.toDataURL('image/png');
            await fetch('/upload/' + job.idx, { method: 'POST', body: dataUrl });
          }
          await fetch('/done', { method: 'POST' });
        }
        run().catch(e => fetch('/error', { method: 'POST', body: String(e) }));
      </script></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (req.method === 'POST' && req.url?.startsWith('/upload/')) {
      const idx = Number(req.url.slice('/upload/'.length));
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const dataUrl = Buffer.concat(chunks).toString('utf8');
        const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
        const buf = Buffer.from(b64, 'base64');
        fs.writeFileSync(JOBS[idx].out, buf);
        writtenCount += 1;
        res.writeHead(200);
        res.end('ok');
      });
      return;
    }

    if (req.method === 'POST' && req.url === '/done') {
      res.writeHead(200);
      res.end('ok');
      resolveDone();
      return;
    }

    if (req.method === 'POST' && req.url === '/error') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200);
        res.end('ok');
        rejectDone(new Error(Buffer.concat(chunks).toString('utf8')));
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'or-icons-'));

  const child = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      `--user-data-dir=${profileDir}`,
      `http://127.0.0.1:${port}/`,
    ],
    { stdio: 'ignore' },
  );

  const timeout = setTimeout(() => {
    rejectDone(new Error('Timed out rendering icon PNGs in Chrome headless.'));
  }, 30000);

  try {
    await donePromise;
    clearTimeout(timeout);
    console.log(`Generated ${writtenCount}/${JOBS.length} crisp RGBA icon PNGs.`);
  } finally {
    child.kill();
    server.close();
    setTimeout(() => {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {
        // Ignore locked profile cleanup on Windows
      }
    }, 300);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
