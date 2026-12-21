import { slaDaily } from './oracle.mjs';
import { check } from './util.mjs';

/** Reads the real canvas pixels in the page and reduces them to per-column measurements. */
export function readChart(page) {
  return page.getByTestId('sla-chart').evaluate((canvas) => {
    const rect = canvas.getBoundingClientRect();
    const { width, height } = canvas;
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
    const near = (o, [r, g, b]) =>
      data[o + 3] > 200 && Math.abs(data[o] - r) < 28 && Math.abs(data[o + 1] - g) < 28 && Math.abs(data[o + 2] - b) < 28;
    const COLORS = { blue: [59, 130, 246], green: [16, 185, 129] };

    // Consecutive columns with at least 2 px of a colour form one bar.
    const bars = {};
    for (const [name, rgb] of Object.entries(COLORS)) {
      const runs = [];
      let run = null;
      for (let x = 0; x < width; x++) {
        let top = -1;
        let bottom = -1;
        let count = 0;
        for (let y = 0; y < height; y++) {
          if (near((y * width + x) * 4, rgb)) {
            if (top < 0) top = y;
            bottom = y;
            count++;
          }
        }
        if (count >= 2) {
          run ??= { left: x, top, bottom };
          run.right = x;
          run.top = Math.min(run.top, top);
          run.bottom = Math.max(run.bottom, bottom);
        } else if (run) {
          runs.push(run);
          run = null;
        }
      }
      if (run) runs.push(run);
      bars[name] = runs.filter((r) => r.right - r.left >= 3);
    }

    // Columns containing anything but background below the bars, i.e. label ink.
    const all = [...bars.blue, ...bars.green];
    const baseline = all.length ? Math.max(...all.map((b) => b.bottom)) : height;
    const from = baseline + Math.ceil((3 * width) / Math.max(rect.width, 1));
    const key = (x, y) => {
      const o = (y * width + x) * 4;
      return data[o + 3] < 16 ? 'none' : `${data[o] >> 4},${data[o + 1] >> 4},${data[o + 2] >> 4}`;
    };
    const histogram = new Map();
    for (let y = from; y < height; y++) for (let x = 0; x < width; x++) histogram.set(key(x, y), (histogram.get(key(x, y)) ?? 0) + 1);
    const background = [...histogram].sort((a, b) => b[1] - a[1])[0]?.[0];
    const inkColumns = [];
    let inkOnLastRow = false;
    for (let x = 0; x < width; x++) {
      let ink = false;
      for (let y = from; y < height; y++) {
        if (key(x, y) !== background) {
          ink = true;
          if (y === height - 1) inkOnLastRow = true;
        }
      }
      inkColumns.push(ink);
    }
    return { width, height, rect: { width: rect.width, height: rect.height }, dpr: devicePixelRatio, bars, baseline, inkColumns, inkOnLastRow };
  });
}

export function assertChart(c) {
  const at = `at DPR ${c.dpr}`;
  check(
    c.width >= c.rect.width * c.dpr - 2 && c.height >= c.rect.height * c.dpr - 2,
    `canvas is ${c.width}x${c.height} but is displayed at ${c.rect.width}x${c.rect.height} ${at}`,
  );
  const stretch = c.width / c.rect.width / (c.height / c.rect.height);
  check(Math.abs(stretch - 1) < 0.03, `canvas is stretched by ${stretch.toFixed(2)} ${at}`);
  const { blue, green } = c.bars;
  check(blue.length === 7 && green.length === 7, `expected 7 blue and 7 green bars, found ${blue.length} and ${green.length} ${at}`);

  const scale = c.width / c.rect.width;
  const bars = [...blue.map((b, i) => ({ ...b, value: slaDaily[i].total })), ...green.map((b, i) => ({ ...b, value: slaDaily[i].met }))];
  const heightOf = (b) => b.bottom - b.top + 1;
  const tallest = Math.max(...bars.map(heightOf));
  const largest = Math.max(...bars.map((b) => b.value));
  check(tallest >= c.height * 0.45, `tallest bar uses only ${tallest} of ${c.height} px ${at}`);
  for (const b of bars) {
    check(b.left > 0 && b.right < c.width - 1 && b.top > 0 && b.bottom < c.height - 1, `a bar touches the canvas edge ${at}`);
    check(Math.abs(b.bottom - c.baseline) <= 3 * scale, `bars don't share a baseline ${at}`);
    const expected = (b.value / largest) * tallest;
    check(Math.abs(heightOf(b) - expected) <= Math.max(4 * scale, tallest * 0.04), `bar for value ${b.value} is ${heightOf(b)} px high, expected about ${Math.round(expected)} ${at}`);
  }

  check(!c.inkOnLastRow, `labels are cut off at the bottom ${at}`);
  const centers = blue.map((b, i) => Math.round((b.left + green[i].right) / 2));
  const slot = centers[1] - centers[0];
  centers.forEach((x, i) => {
    const near = c.inkColumns.slice(Math.max(0, Math.round(x - slot / 2)), Math.round(x + slot / 2));
    check(near.filter(Boolean).length >= 6 * scale, `no label below day ${i + 1} ${at}`);
    if (i > 0) {
      const between = c.inkColumns.slice(centers[i - 1], x).map((ink) => (ink ? 'x' : '.')).join('');
      // Word spaces reach about 6 px; the gap between two labels is wider.
      check(between.includes('.'.repeat(Math.ceil(8 * scale))), `labels of day ${i} and ${i + 1} run into each other ${at}`);
    }
  });
}
