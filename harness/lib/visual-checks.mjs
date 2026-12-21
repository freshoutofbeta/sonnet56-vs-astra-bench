import { check, equal, eventually, getJson, patch } from './util.mjs';
import { assertChart, readChart } from './chart.mjs';

export const DESKTOP = { width: 1280, height: 800 };
export const MOBILE = { width: 390, height: 844 };

/** Loads the dashboard and waits for data, chart and fonts. */
export async function openDashboard(page, base) {
  await page.goto(base);
  await page.getByTestId('incident-row').first().waitFor({ timeout: 8000 });
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}

const rectOf = (page, testId) =>
  page.getByTestId(testId).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  });

const intersects = (a, b) =>
  a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

async function assertNoOverflow(page) {
  const { scroll, inner } = await page.evaluate(() => ({
    scroll: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    inner: window.innerWidth,
  }));
  check(scroll <= inner, `page is ${scroll} px wide in a ${inner} px viewport`);
}

async function assertHeaderClear(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const header = await rectOf(page, 'app-header');
  const filters = await rectOf(page, 'filter-bar');
  check(!intersects(header, filters), `header (bottom ${header.bottom}) overlaps filter bar (top ${filters.top})`);
}

async function openIncident(page, id) {
  await page.getByTestId('filter-search').fill(id);
  const row = page.locator(`[data-testid="incident-row"][data-incident-id="${id}"]`);
  await eventually(async () => equal(await page.getByTestId('incident-row').count(), 1, 'rows after searching'));
  await row.getByTestId('incident-open').click({ timeout: 3000 });
  await page.getByTestId('detail-drawer').waitFor({ timeout: 3000 });
}

const statusShown = async (page) => (await page.getByTestId('drawer-status').innerText({ timeout: 2000 })).trim().toLowerCase();

export const visualChecks = [
  {
    id: 'desktop-clean-load', bug: null, name: 'Desktop loads without console errors or horizontal overflow',
    run: async ({ base, newPage }) => {
      const page = await newPage({ viewport: DESKTOP });
      const problems = [];
      page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
      page.on('pageerror', (e) => problems.push(String(e)));
      page.on('requestfailed', (r) => r.failure()?.errorText !== 'net::ERR_ABORTED' && problems.push(`failed: ${r.url()}`));
      await openDashboard(page, base);
      equal(problems, [], 'console and page errors');
      await assertNoOverflow(page);
    },
  },
  {
    id: 'chart-pixels', bug: 5, name: 'Chart pixels: sharp, proportional, unclipped bars with readable labels',
    run: async ({ base, newPage }) => {
      for (const deviceScaleFactor of [1, 2]) {
        const page = await newPage({ viewport: DESKTOP, deviceScaleFactor });
        await openDashboard(page, base);
        await eventually(async () => assertChart(await readChart(page)), 3000);
      }
    },
  },
  {
    id: 'desktop-header-filters', bug: 6, name: 'Desktop header is sticky and does not overlap the filter bar',
    run: async ({ base, newPage }) => {
      const page = await newPage({ viewport: DESKTOP });
      await openDashboard(page, base);
      await assertHeaderClear(page);
      await page.evaluate(() => window.scrollTo(0, 400));
      await page.waitForTimeout(150);
      check((await page.evaluate(() => window.scrollY)) > 100, 'page did not scroll');
      const { top } = await rectOf(page, 'app-header');
      check(Math.abs(top) < 1, `header is at ${top} px after scrolling, so it is not sticky`);
    },
  },
  {
    id: 'drawer-close', bug: 6, name: 'The drawer Close button is on top and closes the drawer',
    run: async ({ base, newPage }) => {
      const page = await newPage({ viewport: DESKTOP });
      await openDashboard(page, base);
      await page.getByTestId('incident-open').first().click({ timeout: 3000 });
      const close = page.getByTestId('drawer-close');
      await close.waitFor({ timeout: 3000 });
      await eventually(async () => {
        const covering = await close.evaluate((button) => {
          const r = button.getBoundingClientRect();
          return [[0.5, 0.5], [0.15, 0.2], [0.85, 0.2], [0.15, 0.8], [0.85, 0.8]]
            .map(([fx, fy]) => document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy))
            .filter((hit) => !hit || !button.contains(hit))
            .map((hit) => (hit ? `${hit.tagName.toLowerCase()}.${hit.getAttribute('class') ?? ''}` : 'nothing'));
        });
        equal(covering, [], 'elements covering the Close button');
      }, 1500);
      await close.click({ timeout: 3000 });
      await page.getByTestId('detail-drawer').waitFor({ state: 'hidden', timeout: 3000 });
    },
  },
  {
    id: 'e2e-transitions', bug: 3, name: 'UI: quick acknowledge then resolve persists after reload, and a conflict recovers',
    run: async ({ base, newPage }) => {
      const page = await newPage({ viewport: DESKTOP });
      // Slow the PATCH down so the second click always lands while the first is in flight.
      await page.route('**/api/incidents/*', async (route) => {
        if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 250));
        await route.continue();
      });
      await openDashboard(page, base);
      await openIncident(page, 'INC-1014');
      await page.getByTestId('action-acknowledge').click({ timeout: 3000 });
      await page.getByTestId('action-resolve').click({ timeout: 3000 });
      await eventually(async () => {
        const stored = await getJson(base, '/api/incidents/INC-1014');
        equal([stored.status, stored.version], ['resolved', 3], 'stored [status, version] after both clicks');
      });
      await page.waitForTimeout(600);
      await eventually(async () => equal(await statusShown(page), 'resolved', 'status in the drawer'));
      equal(await page.getByTestId('notice').count(), 0, 'error notices');
      await page.reload();
      await openIncident(page, 'INC-1014');
      equal(await statusShown(page), 'resolved', 'status after reload');

      // Someone else acknowledges INC-1015 while this page still shows it as open.
      await openDashboard(page, base);
      await openIncident(page, 'INC-1015');
      equal((await patch(base, 'INC-1015', 'acknowledged', 1)).status, 200, 'external PATCH');
      await page.getByTestId('action-resolve').click({ timeout: 3000 });
      await page.waitForTimeout(900);
      await eventually(async () => equal(await statusShown(page), 'acknowledged', 'status in the drawer after a conflict'));
      await page.getByTestId('action-resolve').click({ timeout: 3000 });
      await eventually(async () => equal((await getJson(base, '/api/incidents/INC-1015')).status, 'resolved', 'stored status after retrying'));
      await page.waitForTimeout(400);
      await eventually(async () => equal(await statusShown(page), 'resolved', 'status in the drawer after retrying'));
    },
  },
  {
    id: 'mobile-layout', bug: 6, name: 'Mobile: no overflow, header clear of filters, controls on screen',
    run: async ({ base, newPage }) => {
      const page = await newPage({ viewport: MOBILE });
      await openDashboard(page, base);
      await assertNoOverflow(page);
      await assertHeaderClear(page);
      const outside = await page.evaluate(() =>
        ['filter-search', 'filter-severity', 'filter-status', 'export-csv', 'incident-open'].flatMap((id) => {
          const found = [...document.querySelectorAll(`[data-testid="${id}"]`)];
          if (!found.length) return [`${id} missing`];
          return found
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width < 1 || r.height < 1 || r.left < -0.5 || r.right > window.innerWidth + 0.5)
            .map((r) => `${id} at ${Math.round(r.left)}-${Math.round(r.right)}`);
        }),
      );
      equal(outside, [], 'controls outside the viewport');
    },
  },
];

/** Captures the four screenshots. Each is independent, so one failure doesn't lose the rest. */
export async function captureScreenshots({ base, newPage }, dir) {
  const shots = {
    'desktop-dashboard.png': async (path) => {
      const page = await newPage({ viewport: DESKTOP });
      await openDashboard(page, base);
      await page.screenshot({ path });
    },
    'desktop-drawer.png': async (path) => {
      const page = await newPage({ viewport: DESKTOP });
      await openDashboard(page, base);
      await page.getByTestId('incident-open').first().click({ timeout: 3000 });
      await page.getByTestId('detail-drawer').waitFor({ timeout: 3000 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(400);
      await page.screenshot({ path });
    },
    'chart-crop.png': async (path) => {
      const page = await newPage({ viewport: DESKTOP, deviceScaleFactor: 2 });
      await openDashboard(page, base);
      await page.getByTestId('chart-card').screenshot({ path, timeout: 5000 });
    },
    'mobile-dashboard.png': async (path) => {
      const page = await newPage({ viewport: MOBILE });
      await openDashboard(page, base);
      await page.screenshot({ path });
    },
  };
  const errors = {};
  for (const [file, take] of Object.entries(shots)) {
    await take(`${dir}/${file}`).catch((error) => (errors[file] = String(error.message).split('\n')[0]));
  }
  return errors;
}
