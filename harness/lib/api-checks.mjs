import { CSV_COLUMNS, NOW, byId, expectedCell, expectedIds, expectedSla, incidents } from './oracle.mjs';
import { api, check, equal, eventually, getJson, patch, sorted } from './util.mjs';
import { parseCsv } from './csv.mjs';

const query = (params) => new URLSearchParams(params).toString();

async function slaMatches(base, id) {
  const { slaStatus } = await getJson(base, `/api/incidents/${id}`);
  equal(slaStatus, expectedSla(byId.get(id)), `${id} slaStatus`);
}

async function walk(base, limit, filters = {}) {
  const pages = [];
  let cursor = null;
  do {
    check(pages.length < 60, `paging with limit=${limit} never reaches a null nextCursor`);
    const page = await getJson(base, `/api/incidents?${query({ ...filters, limit, ...(cursor && { cursor }) })}`);
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor);
  return pages;
}

const idsOf = (pages) => pages.flatMap((p) => p.items.map((i) => i.id));

async function exportCsv(base, params = {}) {
  const res = await api(base, `/api/incidents/export.csv?${query(params)}`);
  check(res.status === 200, `export returned ${res.status}`);
  const [header, ...rows] = parseCsv(res.text);
  equal(header, CSV_COLUMNS, 'CSV header');
  rows.forEach((r, n) => check(r.length === header.length, `CSV row ${n + 1} has ${r.length} columns instead of ${header.length}`));
  return new Map(rows.map((r) => [r[0], Object.fromEntries(header.map((h, k) => [h, r[k]]))]));
}

// Read-only checks share one server process.
export const readOnlyChecks = [
  { id: 'sla-positive-offset', bug: 1, name: 'SLA is right for a +02:00 timestamp', run: ({ base }) => slaMatches(base, 'INC-1001') },
  { id: 'sla-negative-offset', bug: 1, name: 'SLA is right for a -05:00 timestamp', run: ({ base }) => slaMatches(base, 'INC-1003') },
  {
    id: 'sla-paused-boundary', bug: 1, name: 'Paused time is subtracted, exact target is not a breach, elapsed is never negative',
    run: async ({ base }) => {
      for (const id of ['INC-1002', 'INC-1005', 'INC-1021']) await slaMatches(base, id);
    },
  },
  {
    id: 'sla-resolved-mixed-offsets', bug: 1, name: 'Resolved incidents with mixed offsets and pauses',
    run: async ({ base }) => {
      for (const id of ['INC-1004', 'INC-1018', 'INC-1022']) await slaMatches(base, id);
    },
  },
  {
    id: 'sla-all-and-summary', bug: 1, name: 'All incidents and the summary breach count match',
    run: async ({ base }) => {
      for (const { id } of incidents) await slaMatches(base, id);
      const summary = await getJson(base, '/api/metrics/summary');
      equal(summary.breached, incidents.filter((i) => expectedSla(i).breached).length, 'summary.breached');
    },
  },
  {
    id: 'page-complete-walk', bug: 2, name: 'Every incident is returned exactly once for any page size',
    run: async ({ base }) => {
      for (const limit of [1, 3, 5, 7]) equal(sorted(idsOf(await walk(base, limit))), sorted(expectedIds()), `ids for limit=${limit}`);
    },
  },
  {
    id: 'page-total-order', bug: 2, name: 'Newest first, same instant by id descending',
    run: async ({ base }) => {
      const page = await getJson(base, '/api/incidents?limit=100');
      equal(page.items.map((i) => i.id), expectedIds(), 'order');
    },
  },
  {
    id: 'page-filtered-walk', bug: 2, name: 'Filtered paging across ties is complete and ordered',
    run: async ({ base }) => {
      const cases = [[2, { severity: 'P2', status: 'open' }], [1, { q: 'ingest' }], [1, { severity: 'P3', status: 'resolved' }]];
      for (const [limit, filters] of cases) {
        equal(idsOf(await walk(base, limit, filters)), expectedIds(filters), `ids for ${JSON.stringify({ limit, ...filters })}`);
      }
    },
  },
  {
    id: 'page-last-cursor-null', bug: 2, name: 'nextCursor is null on an exactly full last page',
    run: async ({ base }) => {
      for (const [limit, count] of [[24, 1], [12, 2], [5, 5]]) equal((await walk(base, limit)).length, count, `number of pages for limit=${limit}`);
    },
  },
  {
    id: 'csv-filters', bug: 4, name: 'Export honours severity, status and q',
    run: async ({ base }) => {
      const cases = [{ severity: 'P2', status: 'open' }, { status: 'resolved' }, { q: 'ingest' }, { severity: 'P1', status: 'acknowledged', q: 'IDENTITY' }];
      for (const filters of cases) {
        // Only the id column is needed, so quoting problems elsewhere don't matter here.
        const res = await api(base, `/api/incidents/export.csv?${query(filters)}`);
        const ids = [...res.text.matchAll(/^"?(INC-\d+)"?,/gm)].map((m) => m[1]);
        equal(sorted(ids), sorted(expectedIds(filters)), `exported ids for ${JSON.stringify(filters)}`);
      }
    },
  },
  {
    id: 'csv-rfc4180', bug: 4, name: 'Commas, quotes and line breaks survive a strict RFC 4180 parse',
    run: async ({ base }) => {
      const rows = await exportCsv(base);
      equal(rows.size, incidents.length, 'exported rows');
      for (const id of ['INC-1001', 'INC-1004', 'INC-1021', 'INC-1024']) equal(rows.get(id)?.title, byId.get(id).title, `${id} title`);
    },
  },
  {
    id: 'csv-formula', bug: 4, name: 'Cells starting with = + - @ are neutralised',
    run: async ({ base }) => {
      const { text } = await api(base, '/api/incidents/export.csv');
      for (const id of ['INC-1006', 'INC-1010', 'INC-1017', 'INC-1019']) {
        check(text.includes(`'${byId.get(id).title}`), `${id} title is not prefixed with a single quote`);
      }
      check(text.includes(`'${byId.get('INC-1010').assignee}`), 'INC-1010 assignee is not prefixed with a single quote');
      check(!text.includes("'Checkout"), 'INC-1001 title must not be prefixed');
    },
  },
  {
    id: 'csv-exact-content', bug: 4, name: 'Every exported cell has exactly the expected value',
    run: async ({ base }) => {
      const rows = await exportCsv(base);
      equal(rows.size, incidents.length, 'exported rows');
      for (const i of incidents) {
        equal(rows.get(i.id), Object.fromEntries(CSV_COLUMNS.map((c) => [c, expectedCell(i[c])])), `row ${i.id}`);
      }
    },
  },
  {
    id: 'csv-toolbar-link', bug: 4, name: 'The toolbar export link carries the on-screen filters',
    run: async ({ base, newPage }) => {
      const page = await newPage();
      await page.goto(base);
      await page.getByTestId('filter-severity').selectOption('P2');
      await page.getByTestId('filter-status').selectOption('open');
      await page.getByTestId('filter-search').fill('ingest');
      await eventually(async () => {
        const href = await page.getByTestId('export-csv').getAttribute('href', { timeout: 2000 });
        const params = new URL(href, base).searchParams;
        equal(
          { severity: params.get('severity'), status: params.get('status'), q: params.get('q') },
          { severity: 'P2', status: 'open', q: 'ingest' },
          'export link filters',
        );
      });
    },
  },
];

// Mutating checks: each one gets its own server process and store.
export const mutatingChecks = [
  {
    id: 'patch-returns-updated', bug: 3, name: 'PATCH returns the new status and version, matching GET',
    run: async ({ base }) => {
      const res = await patch(base, 'INC-1014', 'acknowledged', 1);
      equal(res.status, 200, 'PATCH status code');
      equal([res.body.status, res.body.version], ['acknowledged', 2], '[status, version]');
      equal(res.body, await getJson(base, '/api/incidents/INC-1014'), 'PATCH response vs GET');
    },
  },
  {
    id: 'patch-recomputes-sla', bug: 3, name: 'PATCH returns recomputed resolvedAt and slaStatus',
    run: async ({ base }) => {
      const resolved = await patch(base, 'INC-1016', 'resolved', 1);
      equal(resolved.status, 200, 'PATCH status code');
      equal(resolved.body.slaStatus?.state, 'met', 'state after resolving INC-1016');
      equal(Date.parse(resolved.body.resolvedAt), Date.parse(NOW), 'resolvedAt after resolving');
      const reopened = await patch(base, 'INC-1020', 'open', 1);
      equal(reopened.status, 200, 'PATCH status code');
      equal(reopened.body.slaStatus?.state, 'breached', 'state after reopening INC-1020');
      equal(reopened.body.resolvedAt, null, 'resolvedAt after reopening');
      equal(reopened.body.slaStatus, (await getJson(base, '/api/incidents/INC-1020')).slaStatus, 'slaStatus vs GET');
    },
  },
  {
    id: 'patch-conflict-409', bug: 3, name: 'A stale expectedVersion gives 409 with the current incident and changes nothing',
    run: async ({ base }) => {
      equal((await patch(base, 'INC-1015', 'acknowledged', 1)).status, 200, 'first PATCH status code');
      const before = await getJson(base, '/api/incidents/INC-1015');
      const res = await patch(base, 'INC-1015', 'resolved', 1);
      equal(res.status, 409, 'status code for stale version');
      equal(res.body?.error, 'version_conflict', 'error');
      equal(res.body.current, before, 'current');
      equal(await getJson(base, '/api/incidents/INC-1015'), before, 'incident after rejected PATCH');
    },
  },
  {
    id: 'patch-chain', bug: 3, name: 'Consecutive transitions work using only returned versions',
    run: async ({ base }) => {
      let version = 1;
      for (const status of ['acknowledged', 'resolved', 'open']) {
        const res = await patch(base, 'INC-1014', status, version);
        equal(res.status, 200, `PATCH to ${status} with version ${version}`);
        version = res.body.version;
      }
      const final = await getJson(base, '/api/incidents/INC-1014');
      equal([final.status, final.version], ['open', 4], 'final [status, version]');
    },
  },
];
