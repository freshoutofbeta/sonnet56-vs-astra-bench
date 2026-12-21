#!/usr/bin/env node
// Usage: node grade.mjs <app_dir> <out_dir>
// Exit code: 0 when grading completed (whatever the score), 2 on a usage or grader error (no grade.json is written then).
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { mutatingChecks, readOnlyChecks } from './lib/api-checks.mjs';
import { NOW } from './lib/oracle.mjs';
import { cleanEnv, run, withServer } from './lib/server.mjs';
import { captureScreenshots, visualChecks } from './lib/visual-checks.mjs';

const SHOTS = ['desktop-dashboard.png', 'desktop-drawer.png', 'chart-crop.png', 'mobile-dashboard.png'];
const [appArg, outArg] = process.argv.slice(2);
if (!appArg || !outArg || !existsSync(join(resolve(appArg), 'package.json'))) {
  console.error('Usage: node grade.mjs <app_dir> <out_dir>');
  process.exit(2);
}
const appDir = resolve(appArg);
const outDir = resolve(outArg);
const shotDir = join(outDir, 'screenshots');
rmSync(join(outDir, 'grade.json'), { force: true });
rmSync(shotDir, { recursive: true, force: true });
mkdirSync(shotDir, { recursive: true });

// Decided once, by what is installed: the build pinned by playwright-core, else the system Chrome.
const executablePath =
  process.env.CHROME_PATH ?? (existsSync(chromium.executablePath()) ? undefined : '/usr/bin/google-chrome');
const launchBrowser = () => chromium.launch({ executablePath });

process.on('uncaughtException', (error) => {
  console.error(`GRADER ERROR, no grade written: ${error.message}`);
  process.exit(2);
});

const startedAt = new Date();
const timing = {};
async function timed(label, fn) {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    timing[label] = Math.round(performance.now() - start);
  }
}

// Remove old output first, so a failed build can't be graded on a stale bundle.
rmSync(join(appDir, 'dist'), { recursive: true, force: true });
const build = await timed('build_ms', () =>
  run('nice', ['-n', '10', 'npm', 'run', 'build'], { cwd: appDir, env: cleanEnv(), timeoutMs: 180_000 }),
);
writeFileSync(join(outDir, 'build.log'), build.output);

const outcomes = new Map();
const ATTEMPTS = 3;
const CHECK_TIMEOUT_MS = 90_000;
let browserVersion = null;
let infraRetries = 0;

/** The browser died underneath us. That says nothing about the app, so it is never scored. */
class InfraError extends Error {}

const within = (promise, ms, message) => {
  let timer;
  const timeout = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)));
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

/** Runs fn with a page factory backed by its own browser process, started on first use. */
async function withPages(fn) {
  let browser = null;
  const newPage = async (options = {}) => {
    if (!browser) {
      browser = await launchBrowser().catch((error) => {
        throw new InfraError(`browser did not start: ${error.message}`);
      });
      browserVersion = browser.version();
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB', timezoneId: 'UTC', reducedMotion: 'reduce', ...options });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    return page;
  };
  try {
    const result = await within(fn(newPage), CHECK_TIMEOUT_MS, `check timed out after ${CHECK_TIMEOUT_MS / 1000} s`);
    if (browser && !browser.isConnected()) throw new InfraError('browser process died');
    return result;
  } catch (error) {
    if (browser && !browser.isConnected()) throw new InfraError(`browser process died: ${error.message}`);
    throw error;
  } finally {
    if (browser) await within(browser.close(), 5000, 'close').catch(() => {});
  }
}

async function runCheck(checkDef, base) {
  const start = performance.now();
  let detail = 'ok';
  let pass = true;
  try {
    await withPages((newPage) => checkDef.run({ base, newPage }));
  } catch (error) {
    if (error instanceof InfraError) throw error;
    pass = false;
    detail = String(error?.message ?? error).replace(/\u001b\[\d+m/g, '').replaceAll(base, '<app>').slice(0, 700);
  }
  outcomes.set(checkDef.id, { pass, detail, ms: Math.round(performance.now() - start) });
}

/** Calls fn again with a fresh server and browser after an infrastructure failure. */
async function withRetries(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof InfraError) || attempt === ATTEMPTS) throw error;
      infraRetries++;
    }
  }
}

/** Runs checks against one fresh server. A server that doesn't start fails all of them. */
async function runGroup(checks) {
  const pending = () => checks.filter((c) => !outcomes.has(c.id));
  try {
    await withRetries(() =>
      withServer(appDir, NOW, async (base) => {
        for (const c of pending()) await runCheck(c, base);
      }),
    );
  } catch (error) {
    if (error instanceof InfraError) throw error;
    for (const c of pending()) outcomes.set(c.id, { pass: false, detail: String(error.message), ms: 0 });
  }
}

await timed('api_ms', async () => {
  await runGroup(readOnlyChecks);
  for (const c of mutatingChecks) await runGroup([c]);
});
let shotErrors = {};
await timed('visual_ms', async () => {
  for (const c of visualChecks) await runGroup([c]);
});
await timed('screenshots_ms', async () => {
  shotErrors = await withRetries(() =>
    withServer(appDir, NOW, (base) => withPages((newPage) => captureScreenshots({ base, newPage }, shotDir))),
  ).catch((error) => {
    if (error instanceof InfraError) throw error;
    return { all: error.message };
  });
});

const describe = (kind) => (c) => {
  const { pass, detail, ms } = outcomes.get(c.id);
  return { id: c.id, kind, bug: c.bug, name: c.name, pass, detail, ms };
};
const checks = [
  ...[...readOnlyChecks, ...mutatingChecks].map(describe('api')).sort((a, b) => a.bug - b.bug),
  ...visualChecks.map(describe('visual')),
];
const passed = checks.filter((c) => c.pass).length;
const tally = (list) => ({ passed: list.filter((c) => c.pass).length, total: list.length });
const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));
timing.total_ms = Date.now() - startedAt.getTime();

const grade = {
  harness_version: version,
  app_dir: appDir,
  build_ok: build.code === 0,
  total: checks.length,
  passed,
  failed: checks.length - passed,
  api: tally(checks.filter((c) => c.kind === 'api')),
  visual: tally(checks.filter((c) => c.kind === 'visual')),
  by_bug: Object.fromEntries([1, 2, 3, 4, 5, 6].map((b) => [b, tally(checks.filter((c) => c.bug === b))])),
  checks,
  screenshots: SHOTS.map((file) => {
    const path = join(shotDir, file);
    return { file: `screenshots/${file}`, bytes: existsSync(path) ? statSync(path).size : 0, error: shotErrors[file] ?? shotErrors.all ?? null };
  }),
  environment: { node: process.version, browser: browserVersion, pinned_now: NOW, infra_retries: infraRetries },
  started_at: startedAt.toISOString(),
  timing,
};
writeFileSync(join(outDir, 'grade.json'), JSON.stringify(grade, null, 2) + '\n');

console.log(`build ${grade.build_ok ? 'ok' : 'FAILED'}`);
for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.bug ? `bug ${c.bug}` : 'base '}  ${c.id}${c.pass ? '' : `\n        ${c.detail.split('\n')[0]}`}`);
console.log(`\n${passed}/${checks.length} passed (${(timing.total_ms / 1000).toFixed(1)} s) -> ${join(outDir, 'grade.json')}`);
process.exit(0);
