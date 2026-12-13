// Static SVG line charts for the report.
const WIDTH = 760;
const HEIGHT = 440;
const MARGIN = { top: 72, right: 28, bottom: 56, left: 72 };
const COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300'];
const INK = '#0b0b0b';
const MUTED = '#52514e';
const GRID_LINE = '#e5e4df';
const FONT = 'Segoe UI, Arial, sans-serif';

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;');

function scale([min, max], [from, to], log) {
  const f = log ? Math.log10 : (v) => v;
  return (v) => from + ((f(v) - f(min)) / (f(max) - f(min))) * (to - from);
}

function niceTicks(min, max, count = 5) {
  const step0 = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= step0);
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step / 1e6; v += step) {
    ticks.push(Number(v.toFixed(10)));
  }
  return ticks;
}

function logTicks(min, max) {
  const ticks = [];
  for (let p = Math.floor(Math.log10(min)); p <= Math.ceil(Math.log10(max)); p++) {
    for (const m of [1, 2, 5]) {
      const v = m * 10 ** p;
      if (v >= min * 0.999 && v <= max * 1.001) ticks.push(Number(v.toPrecision(3)));
    }
  }
  return ticks;
}

// series: [{ name, points: [[x, y], ...] }]; x and y: { label, range, log, ticks, format }.
export function lineChart({ title, subtitle, x, y, series }) {
  const plot = {
    left: MARGIN.left,
    right: WIDTH - MARGIN.right,
    top: MARGIN.top,
    bottom: HEIGHT - MARGIN.bottom,
  };
  const sx = scale(x.range, [plot.left, plot.right], x.log);
  const sy = scale(y.range, [plot.bottom, plot.top], y.log);
  const xTicks = x.ticks || (x.log ? logTicks(...x.range) : niceTicks(...x.range));
  const yTicks = y.ticks || (y.log ? logTicks(...y.range) : niceTicks(...y.range));
  const xFormat = x.format || String;
  const yFormat = y.format || String;
  const parts = [];

  parts.push(
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>`,
    `<text x="${plot.left}" y="26" font-size="16" font-weight="600" fill="${INK}">${escape(title)}</text>`,
  );
  if (subtitle) {
    parts.push(
      `<text x="${plot.left}" y="46" font-size="12" fill="${MUTED}">${escape(subtitle)}</text>`,
    );
  }

  for (const t of yTicks) {
    const py = sy(t).toFixed(1);
    parts.push(
      `<line x1="${plot.left}" x2="${plot.right}" y1="${py}" y2="${py}" stroke="${GRID_LINE}"/>`,
      `<text x="${plot.left - 8}" y="${py}" font-size="11" fill="${MUTED}" text-anchor="end" dominant-baseline="middle">${escape(yFormat(t))}</text>`,
    );
  }
  for (const t of xTicks) {
    const px = sx(t).toFixed(1);
    parts.push(
      `<line x1="${px}" x2="${px}" y1="${plot.bottom}" y2="${plot.bottom + 4}" stroke="${MUTED}"/>`,
      `<text x="${px}" y="${plot.bottom + 18}" font-size="11" fill="${MUTED}" text-anchor="middle">${escape(xFormat(t))}</text>`,
    );
  }
  parts.push(
    `<line x1="${plot.left}" x2="${plot.right}" y1="${plot.bottom}" y2="${plot.bottom}" stroke="${MUTED}"/>`,
    `<text x="${(plot.left + plot.right) / 2}" y="${HEIGHT - 14}" font-size="12" fill="${MUTED}" text-anchor="middle">${escape(x.label)}</text>`,
    `<text transform="translate(18 ${(plot.top + plot.bottom) / 2}) rotate(-90)" font-size="12" fill="${MUTED}" text-anchor="middle">${escape(y.label)}</text>`,
  );

  const clamp = (v, [min, max]) => Math.min(max, Math.max(min, v));
  series.forEach((s, i) => {
    const color = COLORS[i];
    const points = s.points.map(([px, py]) => [sx(px), sy(clamp(py, y.range))]);
    const d = points.map(([px, py], k) => `${k ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`);
    parts.push(
      `<path d="${d.join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
    );
    if (s.points.length <= 12) {
      for (const [px, py] of points) {
        parts.push(
          `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4" fill="${color}" stroke="#ffffff" stroke-width="2"/>`,
        );
      }
    }
  });

  // Legend in one row above the plot.
  let lx = plot.left;
  const ly = MARGIN.top - 14;
  for (const [i, s] of series.entries()) {
    parts.push(
      `<line x1="${lx}" x2="${lx + 18}" y1="${ly}" y2="${ly}" stroke="${COLORS[i]}" stroke-width="3" stroke-linecap="round"/>`,
      `<text x="${lx + 24}" y="${ly}" font-size="12" fill="${INK}" dominant-baseline="middle">${escape(s.name)}</text>`,
    );
    lx += 40 + s.name.length * 7.5;
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" ` +
    `viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="${FONT}">\n${parts.join('\n')}\n</svg>\n`
  );
}
