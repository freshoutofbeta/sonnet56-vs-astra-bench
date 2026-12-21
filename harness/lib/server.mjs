import { spawn } from 'node:child_process';
import net from 'node:net';

const live = new Set();

/** Contestant code only gets a minimal environment, never the operator's secrets. */
export function cleanEnv(extra = {}) {
  const { PATH, HOME, LANG } = process.env;
  return { PATH, HOME, LANG: LANG ?? 'C.UTF-8', CI: '1', ...extra };
}

export function killTree(child) {
  live.delete(child);
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}

process.on('exit', () => live.forEach(killTree));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

/** Runs a command to completion and returns its exit code and combined output. */
export function run(cmd, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    live.add(child);
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    const timer = setTimeout(() => {
      output += `\n[grader] timed out after ${timeoutMs} ms`;
      killTree(child);
    }, timeoutMs);
    const done = (code) => {
      clearTimeout(timer);
      live.delete(child);
      resolve({ code, output });
    };
    child.on('error', (err) => {
      output += String(err);
      done(-1);
    });
    child.on('close', done);
  });
}

const isFree = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });

async function freePort() {
  for (let i = 0; i < 50; i++) {
    // Stay below 5060/5061: fetch and Chromium refuse to connect to those ports.
    const port = 4310 + Math.floor(Math.random() * 700);
    if (await isFree(port)) return port;
  }
  throw new Error('no free port found');
}

/** Starts the app on a free port and waits until it is healthy. */
async function startServer(appDir, pinnedNow) {
  const port = await freePort();
  const child = spawn('npm', ['start'], {
    cwd: appDir,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    // A non-UTC host zone exposes time handling that depends on the machine.
    env: cleanEnv({ PORT: String(port), TZ: 'America/New_York', PULSEBOARD_NOW: pinnedNow }),
  });
  live.add(child);
  let log = '';
  let exited = false;
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  child.on('error', (e) => ((exited = true), (log += e)));
  child.on('exit', () => (exited = true));
  const base = `http://localhost:${port}`;
  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      if (exited) throw new Error(`server exited during startup: ${log.slice(-600)}`);
      if (Date.now() > deadline) throw new Error(`server not healthy after 30 s: ${log.slice(-600)}`);
      const ok = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => r.ok,
        () => false,
      );
      if (ok) return { base, child };
      await new Promise((r) => setTimeout(r, 100));
    }
  } catch (error) {
    killTree(child);
    throw error;
  }
}

/** Runs fn(baseUrl) against a fresh app process, so a fresh in-memory store. */
export async function withServer(appDir, pinnedNow, fn) {
  // One retry on another port, in case the port was taken or the machine stalled.
  const { base, child } = await startServer(appDir, pinnedNow).catch(() => startServer(appDir, pinnedNow));
  try {
    return await fn(base);
  } finally {
    killTree(child);
  }
}
