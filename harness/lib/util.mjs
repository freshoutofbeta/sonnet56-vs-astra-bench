import { isDeepStrictEqual } from 'node:util';

export function check(condition, message) {
  if (!condition) throw new Error(message);
}

const show = (value) => {
  const text = JSON.stringify(value);
  return text && text.length > 300 ? `${text.slice(0, 300)}...` : text;
};

export function equal(actual, expected, label) {
  check(isDeepStrictEqual(actual, expected), `${label}: expected ${show(expected)}, got ${show(actual)}`);
}

export const sorted = (list) => [...list].sort();

export async function api(base, path, init = {}) {
  const res = await fetch(base + path, { ...init, signal: AbortSignal.timeout(8000) });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body, text };
}

export async function getJson(base, path) {
  const res = await api(base, path);
  check(res.status === 200 && res.body, `GET ${path} returned ${res.status}`);
  return res.body;
}

export const patch = (base, id, status, expectedVersion) =>
  api(base, `/api/incidents/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, expectedVersion }),
  });

/** Retries fn until it stops throwing; rethrows the last error on timeout. */
export async function eventually(fn, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
