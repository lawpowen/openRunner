#!/usr/bin/env node
/**
 * OpenRunner Full-App Reusable E2E Functional Audit
 *
 * Serves `apps/mobile/dist` locally with a mock `/health` endpoint and drives
 * Headless Chrome via Playwright through all 7 core user journeys across both:
 *   1. Mobile `390x844` (`volt` / 02 碳板极速)
 *   2. Desktop `1280x800` (`ekiden` / 10 东京驿传)
 *
 * Usage:
 *   node scripts/e2e-app-audit.mjs
 *   node scripts/e2e-app-audit.mjs --out-dir /path/to/screenshots
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(REPO_ROOT, 'apps', 'mobile', 'dist');

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  return fallback;
}

const OUT_DIR = getArg(
  '--out-dir',
  process.env.E2E_SCREENSHOT_DIR
    ? path.resolve(process.env.E2E_SCREENSHOT_DIR)
    : path.join(REPO_ROOT, 'release-artifacts', 'e2e-audit'),
);
const SKIP_SCREENSHOTS = args.includes('--no-screenshots');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

async function loadPlaywright() {
  for (const modName of ['playwright', 'playwright-core']) {
    try {
      const mod = await import(modName);
      if (mod?.chromium) return mod;
    } catch {
      // Try next candidate
    }
  }

  // Fallback: locate cached Playwright from npx cache (Windows / Unix)
  const cacheRoots = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'npm-cache', '_npx') : null,
    process.env.HOME ? path.join(process.env.HOME, '.npm', '_npx') : null,
  ].filter(Boolean);

  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root)) {
      for (const pkg of ['playwright', 'playwright-core']) {
        const candidate = path.join(root, entry, 'node_modules', pkg, 'index.mjs');
        const cjsCandidate = path.join(root, entry, 'node_modules', pkg, 'index.js');
        const target = fs.existsSync(candidate)
          ? candidate
          : fs.existsSync(cjsCandidate)
            ? cjsCandidate
            : null;
        if (target) {
          const mod = await import(pathToFileURL(target).href);
          const resolved = mod?.chromium ? mod : mod?.default;
          if (resolved?.chromium) return resolved;
        }
      }
    }
  }

  throw new Error(
    'Playwright not found. Install via `npx playwright --version` or `npm i -D playwright`.',
  );
}

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function startStaticServer(distDir) {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(
      `Web SPA bundle not found at ${distDir}. Run \`npx expo export --platform web\` in apps/mobile first.`,
    );
  }

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);

      // Mock Hub /health endpoint
      if (urlPath === '/health') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(
          JSON.stringify({
            ok: true,
            service: 'openrunner-hub',
            version: '0.1.0',
            revision: 1,
            hasSyncToken: false,
            llmUpstreamConfigured: false,
            geminiProxyConfigured: false,
            geminiProxyPublic: false,
            hasWeb: true,
            apkFiles: [],
          }),
        );
        return;
      }

      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      let filePath = path.resolve(distDir, rel);
      if (!filePath.startsWith(path.resolve(distDir))) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(filePath).pipe(res);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function assert(cond, message) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function checkNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    innerWidth: window.innerWidth,
  }));
  const overflow = metrics.scrollWidth - metrics.innerWidth;
  if (overflow > 1) {
    throw new Error(
      `Horizontal overflow at [${label}]: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth} (+${overflow}px)`,
    );
  }
  return metrics;
}

async function saveShot(page, name) {
  if (SKIP_SCREENSHOTS) return null;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const filePath = path.join(OUT_DIR, `${name}.png`);
  await page.screenshot({ path: filePath, fullPage: false });
  return filePath;
}

async function clickVisibleText(page, text, opts = {}) {
  const exact = opts.exact ?? true;
  const loc = page.getByText(text, { exact });
  const count = await loc.count();
  for (let i = count - 1; i >= 0; i--) {
    const item = loc.nth(i);
    if (await item.isVisible().catch(() => false)) {
      await item.scrollIntoViewIfNeeded().catch(() => {});
      await item.click({ timeout: opts.timeout ?? 8000 });
      return;
    }
  }
  // Wait for first visible occurrence
  await loc.first().waitFor({ state: 'visible', timeout: opts.timeout ?? 8000 });
  await loc.first().scrollIntoViewIfNeeded().catch(() => {});
  await loc.first().click({ timeout: opts.timeout ?? 8000 });
}

async function clickTestId(page, testId, timeout = 10000) {
  const loc = page.getByTestId(testId).last();
  await loc.waitFor({ state: 'visible', timeout });
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  await loc.click({ timeout });
}

async function clickBottomTab(page, tabText) {
  // Bottom nav tabs all declare accessibilityRole="tab" + accessibilityLabel={tab.label}
  const roleTab = page.getByRole('tab', { name: tabText });
  const roleCount = await roleTab.count();
  let best = null;
  let maxY = -1;
  for (let i = 0; i < roleCount; i++) {
    const el = roleTab.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    const box = await el.boundingBox().catch(() => null);
    if (box && box.y > maxY) {
      maxY = box.y;
      best = el;
    }
  }
  if (!best) {
    throw new Error(`Bottom tab "${tabText}" not visible`);
  }
  await best.click();
  await wait(350);
}

async function closeActiveModal(page) {
  const labeledClose = page.getByLabel('关闭').last();
  if (await labeledClose.isVisible().catch(() => false)) {
    await labeledClose.click();
    await wait(300);
    return;
  }
  // Fallback for modals whose close button uses an icon without accessibilityLabel:
  // click the topmost visible close icon button or press Escape.
  const clicked = await page.evaluate(() => {
    const modals = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]'));
    const topModal = modals[modals.length - 1];
    if (!topModal) return false;
    const buttons = Array.from(topModal.querySelectorAll('[role="button"], button, div[tabindex="0"]'));
    // Header close button sits near the top-right of the modal sheet
    const headerBtns = buttons
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter((x) => x.rect.width >= 20 && x.rect.width <= 64 && x.rect.height >= 20 && x.rect.height <= 64)
      .sort((a, b) => a.rect.top - b.rect.top || b.rect.right - a.rect.right);
    if (headerBtns[0]) {
      headerBtns[0].el.click();
      return true;
    }
    return false;
  });
  if (!clicked) {
    await page.keyboard.press('Escape');
  }
  await wait(300);
}

async function parseMovingClockSeconds(page) {
  return page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const texts = [];
    let node;
    while ((node = walker.nextNode())) {
      const val = (node.nodeValue || '').trim();
      if (val) texts.push(val);
    }
    const idx = texts.findIndex((t) => t === '移动耗时' || t === 'MOVING' || t === 'TIME');
    if (idx === -1) return { found: false, raw: null, seconds: -1 };
    // Clock text is adjacent (before or after the label)
    const candidates = [texts[idx + 1], texts[idx - 1], texts[idx + 2]].filter(Boolean);
    for (const c of candidates) {
      const m = c.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      if (m) {
        const secs = m[3]
          ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
          : Number(m[1]) * 60 + Number(m[2]);
        return { found: true, raw: c, seconds: secs };
      }
    }
    return { found: false, raw: candidates.join(' | '), seconds: -1 };
  });
}

async function runProfileAudit(browser, baseUrl, profile) {
  const { name, skinButtonText, viewport } = profile;
  const prefix = `e2e_v23_${name}_${viewport.width}x${viewport.height}`;
  const context = await browser.newContext({
    viewport,
    locale: 'zh-CN',
    permissions: ['clipboard-read', 'clipboard-write'],
  });

  // Polyfill navigator.clipboard cleanly in headless HTTP origin so copy prompt never throws
  await context.addInitScript(() => {
    let memClip = '';
    const mockClipboard = {
      writeText: async (txt) => {
        memClip = String(txt ?? '');
        window.__openrunnerLastCopied = memClip;
      },
      readText: async () => memClip,
    };
    try {
      Object.defineProperty(navigator, 'clipboard', {
        value: mockClipboard,
        configurable: true,
      });
    } catch {
      // Ignore if non-configurable
    }
  });

  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const screenshots = [];
  const journeyResults = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message || String(err));
  });

  const recordShot = async (key, desc) => {
    const file = await saveShot(page, `${prefix}_${key}`);
    if (file) screenshots.push({ key, desc, file });
  };

  try {
    await page.goto(baseUrl, { waitUntil: 'networkidle', timeout: 30000 });
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.reload({ waitUntil: 'networkidle', timeout: 30000 });
    await wait(700);

    // =========================================================================
    // JOURNEY 1: Onboarding Wizard -> Clean Empty PlanScreen
    // =========================================================================
    await page.getByText('选择语言、单位与视觉风格').waitFor({ state: 'visible', timeout: 15000 });
    await clickVisibleText(page, skinButtonText, { exact: false });
    await wait(250);
    await checkNoHorizontalOverflow(page, `${name}:J1-step1`);

    await clickVisibleText(page, '下一步 →', { exact: false });
    await page.getByText('建立你的跑者档案与配速带').waitFor({ state: 'visible', timeout: 8000 });

    // Fill runner nickname, recent 10K race time, and primary shoe
    await page.getByPlaceholder('例如：陈跑跑 / Powen').fill('林辰');
    await clickVisibleText(page, '10 公里', { exact: true });
    await page.locator('input[placeholder*="46:30"]').fill('4500');
    await page.getByPlaceholder('型号（如：飞影 PB / Superblast）').fill('Superblast 2');
    await page.getByPlaceholder('品牌').fill('ASICS');
    await checkNoHorizontalOverflow(page, `${name}:J1-step2`);

    await clickVisibleText(page, '下一步 →', { exact: false });
    await page.getByText('连接 AI 模型与私有同步（可跳过）').waitFor({ state: 'visible', timeout: 8000 });
    await clickVisibleText(page, '先跳过，下一步 →', { exact: false });
    await page.getByText('配置完成，开启正式训练').waitFor({ state: 'visible', timeout: 8000 });

    await clickVisibleText(page, '开始正式使用（进入训练计划）', { exact: true });
    await page.getByText('暂无训练计划').waitFor({ state: 'visible', timeout: 12000 });
    await page.getByText('使用 AI 教练生成计划').waitFor({ state: 'visible', timeout: 8000 });
    await checkNoHorizontalOverflow(page, `${name}:J1-empty-plan`);
    await recordShot('J1_empty_plan', 'Clean empty PlanScreen post-onboarding');
    journeyResults.push({ id: 'J1', name: 'Onboarding -> Clean PlanScreen', ok: true });

    // =========================================================================
    // JOURNEY 2: Create Plan From Scratch -> Copy Prompt -> In-App Generate -> Auto-Apply + Proposal
    // =========================================================================
    await clickVisibleText(page, '使用 AI 教练生成计划', { exact: true });
    await page.getByTestId('builder-goal-GENERAL').waitFor({ state: 'visible', timeout: 10000 });
    await checkNoHorizontalOverflow(page, `${name}:J2-builder-default`);

    // Verify default mode is GENERAL (无赛事·综合提升) and NO fake race name exists anywhere
    const bodyTextDefault = await page.evaluate(() => document.body.innerText);
    assert(
      !bodyTextDefault.includes('City Waterfront Half Marathon') &&
        !bodyTextDefault.includes('秋季城市半程马拉松'),
      'Builder screen must not contain hardcoded fake race names',
    );
    assert(bodyTextDefault.includes('无赛事·综合提升'), 'GENERAL goal chip must be visible');

    // Switch to Half Marathon & verify empty race name by default
    await clickTestId(page, 'builder-goal-HM');
    const raceNameInput = page.getByTestId('builder-race-name-input');
    await raceNameInput.waitFor({ state: 'visible', timeout: 5000 });
    assert((await raceNameInput.inputValue()) === '', 'Race name input must default to empty string');

    // Fill structured parameters (including pure-digit auto-formatted Start Date & Race Date)
    const { startDigits, startExpected, raceDigits, raceExpected } = await page.evaluate(() => {
      const now = new Date();
      const jsDay = now.getDay();
      const offsetToMonday = jsDay === 0 ? -6 : 1 - jsDay;
      const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetToMonday, 12, 0, 0);
      const race = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 27, 12, 0, 0);
      const pad = (n) => String(n).padStart(2, '0');
      const fmtIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const fmtDigits = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
      return {
        startDigits: fmtDigits(mon),
        startExpected: fmtIso(mon),
        raceDigits: fmtDigits(race),
        raceExpected: fmtIso(race),
      };
    });
    const startDateInput = page.getByTestId('builder-start-date-input');
    await startDateInput.fill(startDigits);
    assert(
      (await startDateInput.inputValue()) === startExpected,
      `Expected startDate pure digits ${startDigits} to auto-format to ${startExpected}`,
    );
    const raceDateInput = page.getByTestId('builder-race-date-input');
    await raceDateInput.fill(raceDigits);
    assert(
      (await raceDateInput.inputValue()) === raceExpected,
      `Expected raceDate pure digits ${raceDigits} to auto-format to ${raceExpected}`,
    );

    await raceNameInput.fill('杭州春季半马');
    await clickTestId(page, 'builder-weeks-4');
    await clickTestId(page, 'builder-days-5');
    await clickTestId(page, 'builder-longrun-Saturday');
    await page.getByTestId('builder-notes-input').fill('周二间歇，雨天可切跑步机');
    await recordShot('J2_plan_builder_form', 'Structured Plan Builder form filled');

    // Test Copy Prompt for External AI
    await clickTestId(page, 'builder-copy-prompt-btn');
    await page.getByText('已复制生成 Prompt', { exact: false }).waitFor({ state: 'visible', timeout: 6000 });
    const copiedPrompt = await page.evaluate(() => window.__openrunnerLastCopied || '');
    assert(
      copiedPrompt.includes('杭州春季半马') && !copiedPrompt.includes('Autumn Waterfront'),
      'Copied external AI prompt should contain user parameters without fake race defaults',
    );

    // Test In-App AI Generate
    await clickTestId(page, 'builder-generate-inapp-btn');
    await page.getByTestId('builder-view-plan-btn').waitFor({ state: 'visible', timeout: 25000 });
    await checkNoHorizontalOverflow(page, `${name}:J2-generated`);
    await recordShot('J2_plan_generated', 'In-App AI plan generated and auto-applied');

    // Verify proposal record was written to Proposals tab (resolved & auto-applied)
    await clickTestId(page, 'ai-tab-proposals');
    await page.getByText('已处理提案 (1)', { exact: false }).waitFor({ state: 'visible', timeout: 8000 });
    await page.getByText('已生效', { exact: true }).first().waitFor({ state: 'visible', timeout: 8000 });
    await checkNoHorizontalOverflow(page, `${name}:J2-proposals-applied`);

    // Go back to Plan Builder and use 前往计划页查看 →
    await clickTestId(page, 'ai-tab-prompt');
    await clickTestId(page, 'builder-view-plan-btn');
    await page.getByText('暂无训练计划').waitFor({ state: 'hidden', timeout: 8000 });
    await checkNoHorizontalOverflow(page, `${name}:J2-active-plan`);
    await recordShot('J2_active_plan', 'Active generated plan live on PlanScreen');
    journeyResults.push({
      id: 'J2',
      name: 'Create Plan From Scratch -> Copy Prompt -> In-App Generate -> Plan & Proposal',
      ok: true,
    });

    // =========================================================================
    // JOURNEY 3: Existing Plan -> Pending Proposal -> Approve & Sync
    // =========================================================================
    await clickBottomTab(page, 'AI 教练');
    await clickTestId(page, 'ai-tab-prompt');
    await clickTestId(page, 'builder-mode-generate');
    await clickTestId(page, 'builder-goal-GENERAL');
    await clickTestId(page, 'builder-weeks-4');
    await clickTestId(page, 'builder-generate-inapp-btn');

    // With an active plan, new plan MUST land in Proposals (1) as pending, NOT silently overwrite
    await page.getByTestId('builder-view-proposals-btn').waitFor({ state: 'visible', timeout: 25000 });
    const tabPropText = await page.getByTestId('ai-tab-proposals').innerText();
    assert(tabPropText.includes('(1)'), `Expected Proposals tab badge "(1)", got "${tabPropText}"`);
    await checkNoHorizontalOverflow(page, `${name}:J3-pending-card`);

    await clickTestId(page, 'builder-view-proposals-btn');
    await page.getByText('待确认', { exact: true }).first().waitFor({ state: 'visible', timeout: 8000 });
    await recordShot('J3_proposals_pending', 'Pending proposal waiting for approval');

    // Approve pending proposal
    await clickVisibleText(page, '确认并激活该训练计划', { exact: false });
    await wait(500);
    // Approving calls onPlanApplied which switches to PlanScreen; navigate back to Proposals to confirm badge cleared
    await clickBottomTab(page, 'AI 教练');
    await clickTestId(page, 'ai-tab-proposals');
    await page.getByText('已处理提案 (2)', { exact: false }).waitFor({ state: 'visible', timeout: 8000 });
    const tabPropCleared = await page.getByTestId('ai-tab-proposals').innerText();
    assert(!tabPropCleared.includes('(1)'), `Expected Proposals badge cleared, got "${tabPropCleared}"`);
    await checkNoHorizontalOverflow(page, `${name}:J3-proposals-cleared`);
    journeyResults.push({
      id: 'J3',
      name: 'Existing Plan -> Pending Proposal (1) -> Approve & Badge Cleared',
      ok: true,
    });

    // =========================================================================
    // JOURNEY 4: Plan & Workout Lifecycle (Weeks, Manual Complete, Rest Day)
    // =========================================================================
    await clickBottomTab(page, '计划');
    await wait(400);

    // Switch weeks via PhaseTimelineBar week switcher
    const w2Btn = page.getByText('W2', { exact: true }).first();
    if (await w2Btn.isVisible().catch(() => false)) {
      await w2Btn.click();
      await wait(250);
      await page.getByText('W1', { exact: true }).first().click();
      await wait(250);
    } else {
      // Open collapsible week selector if compact pill mode
      const wkTrigger = page.getByText('第 1 周', { exact: false }).first();
      if (await wkTrigger.isVisible().catch(() => false)) {
        await wkTrigger.click();
        await wait(200);
        const wk2 = page.getByText('第 2 周', { exact: false }).first();
        if (await wk2.isVisible().catch(() => false)) {
          await wk2.click();
          await wait(250);
          await page.getByText('第 1 周', { exact: false }).first().click();
          await wait(250);
        }
      }
    }

    // Open a running workout detail modal (find a card with '详情' or '完整详情')
    const detailBtn = page.getByText('详情', { exact: true }).first();
    const fullDetailBtn = page.getByText('完整详情', { exact: true }).first();
    if (await fullDetailBtn.isVisible().catch(() => false)) {
      await fullDetailBtn.click();
    } else {
      await detailBtn.click();
    }
    await wait(350);

    // Capture workout title before marking complete so we can verify Journey 5 doesn't auto-load it
    const completedWorkoutCheck = await page.evaluate(() => {
      const text = document.body.innerText;
      return {
        hasStart: text.includes('开始训练'),
        hasMarkDone: text.includes('标记完成'),
        hasLogRun: text.includes('补录实跑'),
      };
    });
    assert(completedWorkoutCheck.hasStart, 'Planned workout modal must show 开始训练');

    // Step 4a: Mark completed manually first -> verify 开始训练 is HIDDEN & 恢复为待执行 appears
    await clickVisibleText(page, '标记完成', { exact: true });
    await wait(350);
    const afterManualComplete = await page.evaluate(() => document.body.innerText);
    assert(!afterManualComplete.includes('开始训练'), '开始训练 must be HIDDEN after marking completed');
    assert(afterManualComplete.includes('恢复为待执行'), '恢复为待执行 must appear after completion');

    // Step 4b: Also log a quick manual result via 补录成绩 / 绑定导入文件 so linkedActivity exists -> verify 查看本次记录 & 分享卡片 & 恢复为待执行
    await clickVisibleText(page, '补录成绩 / 绑定导入文件', { exact: true });
    await page.getByText('保存成绩并标记完成', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    await clickVisibleText(page, '保存成绩并标记完成', { exact: true });
    await wait(450);

    // Re-open WorkoutDetailModal explicitly via 完整详情 so we verify the modal itself
    await clickVisibleText(page, '完整详情', { exact: true });
    await page.getByLabel('关闭').last().waitFor({ state: 'visible', timeout: 8000 });
    await wait(350);
    const linkedModalText = await page.evaluate(() => document.body.innerText);
    assert(!linkedModalText.includes('开始训练'), '开始训练 must remain HIDDEN for completed linked workout');
    assert(linkedModalText.includes('查看本次记录'), '查看本次记录 must appear on completed workout with activity');
    assert(linkedModalText.includes('分享卡片'), '分享卡片 must appear on completed workout with activity');
    assert(linkedModalText.includes('恢复为待执行'), '恢复为待执行 must appear on completed workout');
    await recordShot('J4_completed_workout_modal', 'Completed workout modal without Start button');

    // Close WorkoutDetailModal
    await closeActiveModal(page);

    // Step 4c: Verify external JSON import + core repairer (seconds:0 & target:null on rest day) + rest day 打卡完成休息
    const todayIso = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    const restDayPayload = JSON.stringify({
      schemaVersion: '1.0.0',
      meta: {
        title: 'E2E Rest & Repair Plan',
        startDate: todayIso,
        goalRace: null,
      },
      phases: [{ id: 'p1', name: 'Base', type: 'base', startWeek: 1, endWeek: 1 }],
      weeks: [
        {
          weekNumber: 1,
          phaseId: 'p1',
          workouts: [
            {
              id: 'e2e-rest-1',
              dayOfWeek: 1,
              date: todayIso,
              type: 'rest',
              status: 'planned',
              recommendedShoe: null,
              alternative: null,
              primary: {
                title: '完全休息日',
                summary: '充分睡眠与拉伸恢复',
                steps: [
                  {
                    kind: 'step',
                    role: 'recovery',
                    label: '休息恢复',
                    duration: { kind: 'time', seconds: 0 },
                    target: null,
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    await clickBottomTab(page, 'AI 教练');
    await clickTestId(page, 'ai-tab-prompt');
    await page.getByTestId('builder-paste-json-input').fill(restDayPayload);
    await clickTestId(page, 'builder-validate-btn');
    await clickTestId(page, 'builder-import-plan-btn');
    await page.getByText('完全休息日', { exact: false }).first().waitFor({ state: 'visible', timeout: 8000 });
    await wait(250);

    // Regression check: rest day card shows summary ONCE when expanded, and HIDES it when collapsed
    const countOccurrences = async (needle) =>
      page.evaluate((str) => {
        const text = document.body.innerText;
        let count = 0;
        let pos = 0;
        while ((pos = text.indexOf(str, pos)) !== -1) {
          count += 1;
          pos += str.length;
        }
        return count;
      }, needle);

    const restExpandedCount = await countOccurrences('充分睡眠与拉伸恢复');
    assert(
      restExpandedCount === 1,
      `Expected expanded rest card description exactly once, saw ${restExpandedCount}`,
    );
    await recordShot('J4_rest_card_expanded', 'Expanded rest card showing single full description');

    await clickVisibleText(page, '完全休息日', { exact: false });
    await wait(250);
    const restCollapsedCount = await countOccurrences('充分睡眠与拉伸恢复');
    assert(
      restCollapsedCount === 0,
      `Expected collapsed rest card to hide description, saw ${restCollapsedCount}`,
    );
    await recordShot('J4_rest_card_collapsed', 'Collapsed rest card hiding description');

    await clickVisibleText(page, '完全休息日', { exact: false });
    await wait(250);
    const restReexpandedCount = await countOccurrences('充分睡眠与拉伸恢复');
    assert(
      restReexpandedCount === 1,
      `Expected re-expanded rest card description exactly once, saw ${restReexpandedCount}`,
    );

    // Open Rest Day workout detail modal and verify 打卡完成休息
    const restDetailBtn = page.getByText('完整详情', { exact: true }).first();
    if (await restDetailBtn.isVisible().catch(() => false)) {
      await restDetailBtn.click();
    } else {
      await clickVisibleText(page, '完全休息日', { exact: false });
      await wait(250);
      await clickVisibleText(page, '完整详情', { exact: true });
    }
    await page.getByText('打卡完成休息', { exact: true }).last().waitFor({ state: 'visible', timeout: 8000 });
    await checkNoHorizontalOverflow(page, `${name}:J4-rest-modal`);
    await closeActiveModal(page);

    // Switch back to our previous plan (which has the completed workout) for Journey 5
    // Use .first() to tap the top PlanScreen header title (not the hero card title below it)
    await page.getByText('E2E Rest & Repair Plan', { exact: false }).first().click();
    await wait(250);
    await page.getByText('4周', { exact: false }).first().click();
    await wait(350);
    journeyResults.push({
      id: 'J4',
      name: 'Plan & Workout Lifecycle (Weeks, Completed Modal, Core Repair & Rest Day)',
      ok: true,
    });

    // =========================================================================
    // JOURNEY 5: Run Screen & Live HUD (Simulator ticks, HR/Z/Cadence, Pause/Resume, Save -> Stats)
    // =========================================================================
    await clickBottomTab(page, '跑步');
    await wait(400);
    await checkNoHorizontalOverflow(page, `${name}:J5-pre-run`);

    // Verify completed workout is NOT auto-loaded as active workout badge '已完成'
    const preRunText = await page.evaluate(() => document.body.innerText);
    assert(!preRunText.includes('已完成'), 'RunScreen must not auto-load a completed workout');

    // Select Simulator mode & start run
    await clickVisibleText(page, '模拟器', { exact: true });
    await wait(200);
    await clickVisibleText(page, '开始跑步', { exact: true });
    await page.getByText('移动耗时', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });

    const parseLiveDistanceMeters = () =>
      page.evaluate(() => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const texts = [];
        let node;
        while ((node = walker.nextNode())) {
          const val = (node.nodeValue || '').trim();
          if (val) texts.push(val);
        }
        const idx = texts.findIndex((t) => t === '总距离' || t === 'DIST');
        if (idx === -1) return { found: false, raw: null, km: -1 };
        const candidates = [texts[idx + 1], texts[idx - 1], texts[idx + 2]].filter(Boolean);
        for (const c of candidates) {
          const m = c.match(/^(\d+(?:\.\d+)?)$/);
          if (m) return { found: true, raw: c, km: Number(m[1]) };
        }
        return { found: false, raw: candidates.join(' | '), km: -1 };
      });

    const t0 = await parseMovingClockSeconds(page);
    const d0 = await parseLiveDistanceMeters();
    await wait(3200);
    const t1 = await parseMovingClockSeconds(page);
    const d1 = await parseLiveDistanceMeters();
    assert(
      t1.found && t1.seconds >= Math.max(2, t0.seconds + 2),
      `Expected 移动耗时 to tick smoothly over 3.2s (t0=${t0.raw}/${t0.seconds}s -> t1=${t1.raw}/${t1.seconds}s)`,
    );
    assert(
      d1.found && d1.km > Math.max(0, d0.km),
      `Expected 总距离 to advance smoothly over 3.2s (d0=${d0.raw}/${d0.km}km -> d1=${d1.raw}/${d1.km}km)`,
    );

    const hudText = await page.evaluate(() => document.body.innerText);
    assert(/Z[1-5]/.test(hudText), 'Live HUD must render HR Zone (Z1-Z5)');
    assert(/\d{2,3}/.test(hudText) && (hudText.includes('bpm') || hudText.includes('心率')), 'Live HUD must render HR');
    assert(hudText.includes('spm') || hudText.includes('步频'), 'Live HUD must render cadence');
    await checkNoHorizontalOverflow(page, `${name}:J5-live-hud`);
    await recordShot('J5_live_run_hud', 'Live Simulator HUD ticking with HR/Zone/Cadence');

    // Pause -> verify Resume button appears -> Resume
    await clickVisibleText(page, '暂停', { exact: true });
    await page.getByText('继续', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
    await wait(400);
    await clickVisibleText(page, '继续', { exact: true });
    await page.getByText('暂停', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
    await wait(700);

    // Finish -> Confirm -> Save -> Done
    await clickVisibleText(page, '结束', { exact: true });
    await page.getByText('确认', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
    await clickVisibleText(page, '确认', { exact: true });
    await page.getByText('保存跑步记录', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    await clickVisibleText(page, '保存跑步记录', { exact: true });
    await page.getByText('完成', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    await clickVisibleText(page, '完成', { exact: true });
    await wait(450);

    // Switch to Plan tab and select 'E2E Rest & Repair Plan' (whose Week 1 includes todayIso)
    // to verify multi-card rendering: planned Rest Day + unplanned Free Run card with 自由跑 tag
    await clickBottomTab(page, '计划');
    await wait(350);
    await page.getByText('4周个性化训练计划', { exact: false }).first().click();
    await wait(250);
    await page.getByText('E2E Rest & Repair Plan', { exact: false }).first().click();
    await wait(450);
    const planTextAfterFreeRun = await page.evaluate(() => document.body.innerText);
    assert(
      planTextAfterFreeRun.includes('完全休息日') && planTextAfterFreeRun.includes('自由跑'),
      'Same-day planned Rest Day and unplanned Free Run (自由跑 tag) must both appear on PlanScreen',
    );
    await checkNoHorizontalOverflow(page, `${name}:J5-plan-free-run`);
    await recordShot('J5_plan_free_run_card', 'Multi-card PlanScreen showing Rest Day + Free Run with tag');

    // Switch to Stats and confirm the saved run appears
    await clickBottomTab(page, '成绩与数据');
    await wait(450);
    const statsTextAfterRun = await page.evaluate(() => document.body.innerText);
    assert(
      statsTextAfterRun.includes('Easy Aerobic 8km') && statsTextAfterRun.includes('km'),
      'Saved run ("Easy Aerobic 8km") must appear on StatsScreen',
    );
    await checkNoHorizontalOverflow(page, `${name}:J5-stats-saved`);

    journeyResults.push({
      id: 'J5',
      name: 'Run Screen & Live HUD (No Completed Auto-Load, Simulator Ticks, Pause/Resume, Save)',
      ok: true,
    });

    // =========================================================================
    // JOURNEY 6: Stats, PR Wall, Shoe Garage Lock/Edit, Recap Studio v2, ShareRunCardModal
    // =========================================================================
    const statsBody = await page.evaluate(() => document.body.innerText);
    assert(statsBody.includes('Superblast 2'), 'Onboarding shoe must appear in Shoe Garage');
    assert(statsBody.includes('VDOT') && statsBody.includes('45:00'), 'VDOT & 10K PR Wall must appear on StatsScreen');

    // Guarded deletion is inline and cancellable; deleting the saved Journey 5 run removes it.
    await clickVisibleText(page, 'Easy Aerobic 8km', { exact: true });
    await clickTestId(page, 'activity-delete-btn');
    await page.getByText('删除本次记录', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
    await page.getByText('确认删除这条跑步记录？关联课表将自动解除绑定并重算体能曲线。', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
    await clickTestId(page, 'activity-delete-cancel-btn');
    await page.getByText('Easy Aerobic 8km', { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });
    await clickTestId(page, 'activity-delete-btn');
    await clickTestId(page, 'activity-delete-confirm-btn');
    await page.getByText('Easy Aerobic 8km', { exact: true }).first().waitFor({ state: 'hidden', timeout: 8000 });

    // Open Shoe Garage edit/lock modal via 编辑跑鞋 accessibilityLabel
    const editShoeByLabel = page.getByLabel('编辑跑鞋').first();
    await editShoeByLabel.scrollIntoViewIfNeeded();
    await editShoeByLabel.click();
    await page.getByText('锁定此里程基准', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    await checkNoHorizontalOverflow(page, `${name}:J6-shoe-modal`);
    await closeActiveModal(page);

    // Open Recap Studio v2 and verify all 4 templates + 实际定位 / 轨迹叠加 switcher
    await page.getByLabel('跑步总结海报').click();
    await page.getByTestId('recap-poster-card').waitFor({ state: 'visible', timeout: 10000 });
    for (const tpl of ['heatmap_editorial', 'world_footprint', 'milestone_magazine', 'minimal_postcard']) {
      await clickTestId(page, `recap-template-${tpl}`);
      await wait(180);
    }
    await clickTestId(page, 'recap-template-heatmap_editorial');
    await wait(200);
    await clickTestId(page, 'recap-overlay-geo_actual');
    await wait(180);
    await clickTestId(page, 'recap-overlay-shape_stack');
    await wait(180);
    await checkNoHorizontalOverflow(page, `${name}:J6-recap-studio`);
    await recordShot('J6_recap_studio_v2', 'Recap Studio v2 templates and overlay modes');

    // Close Recap modal
    await closeActiveModal(page);

    // Open ShareRunCardModal
    await page.getByLabel('分享最新训练').click();
    await wait(400);
    const shareModalText = await page.evaluate(() => document.body.innerText);
    assert(
      shareModalText.includes('分享') || shareModalText.includes('透明贴纸') || shareModalText.includes('海报'),
      'ShareRunCardModal must open cleanly',
    );
    await checkNoHorizontalOverflow(page, `${name}:J6-share-card`);
    await recordShot('J6_share_card_modal', 'ShareRunCardModal rendered cleanly');
    await closeActiveModal(page);
    journeyResults.push({
      id: 'J6',
      name: 'Stats, PR Wall, Shoe Lock Modal, Recap Studio v2 (4 templates + Geo/Stack), Share Card',
      ok: true,
    });

    // =========================================================================
    // JOURNEY 7: AI Coach Chat & Settings Audit
    // =========================================================================
    await clickBottomTab(page, 'AI 教练');
    await clickTestId(page, 'ai-tab-chat');
    await wait(350);

    // Verify model switcher with chevron + 配置 / 添加 AI 模型
    await page.getByLabel('切换 AI 模型服务').click();
    await page.getByText('配置 / 添加 AI 模型', { exact: false }).waitFor({ state: 'visible', timeout: 8000 });
    await checkNoHorizontalOverflow(page, `${name}:J7-model-picker`);
    // Close model picker
    await closeActiveModal(page);

    // Verify 从 0 填参生成新计划 → shortcut jumps straight to 生成/导入 in generate mode
    await clickTestId(page, 'qp-open-builder');
    await page.getByTestId('builder-generate-inapp-btn').waitFor({ state: 'visible', timeout: 8000 });
    await checkNoHorizontalOverflow(page, `${name}:J7-chat-to-builder`);

    // Switch to Settings & verify all major sections + toggles
    await clickBottomTab(page, '设置');
    await wait(400);

    // Theme switcher expand + toggle
    await clickVisibleText(page, '▾', { exact: false });
    await wait(200);
    // Voice HR/Cadence sub-drawer expand + toggle check
    await clickVisibleText(page, '···', { exact: true });
    await page.getByText('整公里播报心率', { exact: true }).waitFor({ state: 'visible', timeout: 6000 });
    await page.getByText('整公里播报步频', { exact: true }).waitFor({ state: 'visible', timeout: 6000 });
    await page.getByText('心率区间超限提醒', { exact: true }).waitFor({ state: 'visible', timeout: 6000 });
    await page.getByText('低步频提醒', { exact: true }).waitFor({ state: 'visible', timeout: 6000 });

    const settingsText = await page.evaluate(() => document.body.innerText);
    assert(settingsText.includes('蓝牙心率 / 步频传感器') || settingsText.includes('BLE HR'), 'Settings must include BLE Sensors drawer');
    assert(settingsText.includes('Health Connect'), 'Settings must include Health Connect section');
    assert(settingsText.includes('Strava'), 'Settings must include Strava Auto-Pull section');
    assert(settingsText.includes('自托管') || settingsText.includes('同步'), 'Settings must include Self-Hosted Sync section');

    // Expand BLE drawer cleanly
    await clickVisibleText(page, '蓝牙心率 / 步频传感器', { exact: false });
    await wait(250);

    // Regression check: Data Migration export controls render & execute cleanly (no clipboard crash)
    assert(settingsText.includes('导出全量开放备份'), 'Settings must include full backup export row');
    await clickVisibleText(page, '导出文件', { exact: false });
    await wait(300);
    await checkNoHorizontalOverflow(page, `${name}:J7-settings`);
    await recordShot('J7_settings_audit', 'Settings themes, voice HR/cadence toggles, integrations, export');
    journeyResults.push({
      id: 'J7',
      name: 'AI Coach Chat Shortcut + Model Switcher & Settings (Themes, Voice HR/Cadence, BLE, HC, Strava, Sync, Export)',
      ok: true,
    });

    assert(consoleErrors.length === 0, `Console errors (${consoleErrors.length}): ${consoleErrors.join(' | ')}`);
    assert(pageErrors.length === 0, `Uncaught page errors (${pageErrors.length}): ${pageErrors.join(' | ')}`);

    return {
      profile: name,
      viewport,
      ok: true,
      consoleErrors,
      pageErrors,
      journeys: journeyResults,
      screenshots,
    };
  } catch (err) {
    await recordShot('FAILURE_STATE', 'Failure state snapshot').catch(() => {});
    return {
      profile: name,
      viewport,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      consoleErrors,
      pageErrors,
      journeys: journeyResults,
      screenshots,
    };
  } finally {
    await context.close();
  }
}

async function main() {
  const pw = await loadPlaywright();
  const { server, url } = await startStaticServer(DIST_DIR);
  const executablePath = findChromeExecutable();

  let browser;
  try {
    browser = await pw.chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-gpu'],
    });

    const profiles = [
      {
        name: 'volt',
        skinButtonText: '02 碳板极速',
        viewport: { width: 390, height: 844 },
      },
      {
        name: 'ekiden',
        skinButtonText: '10 东京驿传',
        viewport: { width: 1280, height: 800 },
      },
    ];

    const results = [];
    for (const profile of profiles) {
      console.log(`\n▶ Running E2E Audit: ${profile.name} (${profile.viewport.width}x${profile.viewport.height})`);
      const res = await runProfileAudit(browser, url, profile);
      results.push(res);
      if (res.ok) {
        console.log(`  ✔ ${profile.name}: ALL ${res.journeys.length}/7 journeys PASSED (0 console errors, 0 uncaught exceptions, 0 overflow)`);
      } else {
        console.error(`  ✘ ${profile.name}: FAILED — ${res.error}`);
        if (res.consoleErrors.length) console.error('    Console errors:', res.consoleErrors);
        if (res.pageErrors.length) console.error('    Page errors:', res.pageErrors);
      }
    }

    console.log('\n=== E2E AUDIT SUMMARY JSON ===');
    console.log(JSON.stringify({ outDir: OUT_DIR, results }, null, 2));

    if (results.some((r) => !r.ok)) {
      process.exitCode = 1;
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((r) => server.close(r));
  }
}

main().catch((err) => {
  console.error('Fatal E2E Audit error:', err);
  process.exit(1);
});
