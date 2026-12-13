// Stratified k-fold cross-validation of the classifier parameters on the dataset folder.
// node scripts/cross-validate.mjs [--folds 5] [--quick]
// Results go to report/cross-validation.md and report/cross-validation.json.
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodePng, resizeOverWhite } from './png.mjs';

const require = createRequire(import.meta.url);
const brain = require('brain.js');
const {
  differenceGrid,
  features,
  fitScaling,
  SIZE,
  GRID,
  THRESHOLD,
  RADIUS,
} = require('../public/engine/processing.js');

// ---- Worker side ----

function rawFeatures(grid, { scale }) {
  return grid.map((value) => Math.max(-1, Math.min(1, value / scale)));
}

function prepare({ files, variants }) {
  const grids = variants.map((v) => new Float32Array(files.length * v.grid * v.grid));
  const failed = [];

  files.forEach((file, k) => {
    try {
      const image = resizeOverWhite(decodePng(readFileSync(file)), SIZE);
      variants.forEach((variant, v) => {
        const cells = variant.grid * variant.grid;
        grids[v].set(differenceGrid(image, variant).grid, k * cells);
      });
    } catch {
      failed.push(k);
    }
  });

  return { grids, failed };
}

function train(task) {
  const grids = new Float32Array(task.grids);
  const labels = new Uint8Array(task.labels);
  const gridOf = (i) => Array.from(grids.subarray(i * task.cells, (i + 1) * task.cells));

  const scaling = fitScaling([...task.train].map(gridOf));
  const toInput = task.kind === 'raw' ? rawFeatures : features;
  const sample = (i) => ({ input: toInput(gridOf(i), scaling), output: [labels[i]] });

  const training = [...task.train].map(sample);
  const validation = [...task.validation].map(sample);
  for (let i = training.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [training[i], training[j]] = [training[j], training[i]];
  }

  const network = new brain.NeuralNetwork({ hiddenLayers: task.hidden, activation: 'sigmoid' });
  const checkpoints = [];
  const losses = [];
  const start = performance.now();

  const evaluate = () => {
    const confusion = { tp: 0, tn: 0, fp: 0, fn: 0 };
    for (const s of validation) {
      const defective = network.run(s.input)[0] >= 0.5;
      if (defective) confusion[s.output[0] ? 'tp' : 'fp']++;
      else confusion[s.output[0] ? 'fn' : 'tn']++;
    }
    return { accuracy: (confusion.tp + confusion.tn) / validation.length, confusion };
  };

  network.train(training, {
    iterations: Math.max(...task.epochs),
    learningRate: task.learningRate,
    errorThresh: 0.000001,
    callbackPeriod: 1,
    callback: ({ iterations, error }) => {
      if (task.curve) losses.push(error);
      if (!task.epochs.includes(iterations)) return;
      const time = performance.now() - start;
      checkpoints.push({ epoch: iterations, loss: error, time, ...evaluate() });
    },
  });

  return { checkpoints, losses, inputs: training[0].input.length };
}

if (!isMainThread) {
  parentPort.on('message', (task) => {
    try {
      const result = task.type === 'prepare' ? prepare(task) : train(task);
      const transfer = result.grids ? result.grids.map((g) => g.buffer) : [];
      parentPort.postMessage(result, transfer);
    } catch (error) {
      parentPort.postMessage({ error: error.stack || error.message });
    }
  });
}

// ---- Main side ----

const BASE = { grid: GRID, threshold: THRESHOLD, radius: RADIUS };
const APP = { hidden: [12], learningRate: 0.05, epochs: 100 };
const SEED = 9;

function searchSpace(quick) {
  if (quick) {
    return {
      limit: 400,
      hidden: [[12]],
      rates: [0.05, 0.3],
      epochs: [10, 20],
      variants: [BASE, { ...BASE, grid: 10 }],
      repeats: 2,
    };
  }
  return {
    limit: Infinity,
    hidden: [[6], [12], [24], [12, 6]],
    rates: [0.01, 0.05, 0.1, 0.3],
    epochs: [25, 50, 100, 200],
    variants: [
      BASE,
      ...[0.05, 0.15, 0.2].map((threshold) => ({ ...BASE, threshold })),
      ...[10, 25, 40].map((grid) => ({ ...BASE, grid })),
      ...[6, 14].map((radius) => ({ ...BASE, radius })),
    ],
    repeats: 5,
  };
}

function option(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : Number(process.argv[i + 1]);
}

function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, random) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

const stratum = (image) => `${image.shape}/${image.group}/${image.imageClass}`;

// 20% of every shape/group/class goes to the test set, the rest is dealt into folds.
function split(images, indices, folds, random) {
  const test = [];
  const fold = new Map();
  let offset = 0;

  for (const [, members] of groupBy(indices, (i) => stratum(images[i]))) {
    shuffle(members, random);
    const count = Math.round(members.length * 0.2);
    test.push(...members.slice(0, count));
    members.slice(count).forEach((i, k) => fold.set(i, (k + offset) % folds));
    offset += members.length - count;
  }
  return { test, fold };
}

function createPool(size) {
  const idle = Array.from({ length: size }, () => new Worker(new URL(import.meta.url)));
  const queue = [];

  const next = () => {
    while (idle.length && queue.length) {
      const worker = idle.pop();
      const { task, resolve, reject } = queue.shift();
      worker.once('message', (result) => {
        idle.push(worker);
        if (result.error) reject(Error(result.error));
        else resolve(result);
        next();
      });
      worker.postMessage(task);
    }
  };

  return {
    workers: idle.length,
    run: (task) =>
      new Promise((resolve, reject) => {
        queue.push({ task, resolve, reject });
        next();
      }),
    close: () => Promise.all(idle.map((worker) => worker.terminate())),
  };
}

const variantName = (v) => `grid ${v.grid}×${v.grid}, threshold ${v.threshold}, radius ${v.radius}`;
const networkName = (c) => `hidden [${c.hidden}], rate ${c.learningRate}`;
const percent = (value) => `${(value * 100).toFixed(2)}%`;
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

function stats(values) {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1 || 1);
  return { mean, std: Math.sqrt(variance) };
}

function summarize(results, epoch) {
  const at = results.map((r) => r.checkpoints.find((c) => c.epoch === epoch));
  const confusion = { tp: 0, tn: 0, fp: 0, fn: 0 };
  for (const c of at) for (const key in confusion) confusion[key] += c.confusion[key];

  return {
    epoch,
    accuracy: stats(at.map((c) => c.accuracy)),
    precision: confusion.tp / (confusion.tp + confusion.fp || 1),
    recall: confusion.tp / (confusion.tp + confusion.fn || 1),
    loss: stats(at.map((c) => c.loss)).mean,
    time: stats(at.map((c) => c.time)).mean,
    confusion,
  };
}

// Highest mean accuracy; the cheaper setting wins a tie.
const better = (a, b) =>
  a.accuracy.mean > b.accuracy.mean + 1e-9 ||
  (Math.abs(a.accuracy.mean - b.accuracy.mean) <= 1e-9 && a.time < b.time);

async function main() {
  const quick = process.argv.includes('--quick');
  const curves = process.argv.includes('--learning-rate');
  const folds = option('folds', quick ? 3 : 5);
  const space = searchSpace(quick);
  if (curves) space.variants = [BASE];
  const started = performance.now();
  const pool = createPool(Math.max(1, os.cpus().length - 1));
  const log = (text) =>
    console.log(`[${seconds(performance.now() - started).padStart(8)}] ${text}`);

  const { scan, ROOT } = await import('../server/dataset.mjs');
  const listing = await scan();
  const random = seeded(SEED);
  let images = listing.images.filter((image) => /\.png$/i.test(image.path));
  if (images.length > space.limit) {
    images = groupBy(images, stratum).flatMap(([, members]) =>
      shuffle(members, random).slice(0, Math.ceil(space.limit / 20)),
    );
  }
  if (!images.length) throw Error(`No PNG images in ${ROOT}. Start the app once to generate them.`);
  log(`${images.length} PNG images from ${ROOT}, ${pool.workers} workers, ${folds} folds.`);

  // Preparation: one grid per image and preprocessing variant.
  const variants = space.variants;
  const shared = variants.map((v) => {
    const cells = v.grid * v.grid;
    return { cells, buffer: new SharedArrayBuffer(images.length * cells * 4) };
  });
  const failed = new Set();
  let prepared = 0;
  const chunk = 40;
  const prepareStart = performance.now();

  await Promise.all(
    Array.from({ length: Math.ceil(images.length / chunk) }, async (_, c) => {
      const from = c * chunk;
      const files = images.slice(from, from + chunk).map((i) => path.join(ROOT, i.path));
      const result = await pool.run({ type: 'prepare', files, variants });

      result.grids.forEach((grid, v) => {
        new Float32Array(shared[v].buffer).set(grid, from * shared[v].cells);
      });
      result.failed.forEach((k) => failed.add(from + k));
      prepared += files.length;
      if (prepared % 500 < chunk || prepared === images.length) {
        log(`Prepared ${prepared}/${images.length} images.`);
      }
    }),
  );
  const prepareTime = performance.now() - prepareStart;
  log(
    `Preparation: ${seconds(prepareTime)}, ${variants.length} variants, ` +
      `${((prepareTime * pool.workers) / images.length / variants.length).toFixed(1)} ms per image and variant.`,
  );

  const labels = new SharedArrayBuffer(images.length);
  const defective = new Uint8Array(labels);
  images.forEach((image, i) => (defective[i] = image.imageClass === 'Defective' ? 1 : 0));
  const valid = images.map((_, i) => i).filter((i) => !failed.has(i));
  if (failed.size) log(`Skipped ${failed.size} unreadable images.`);

  const { test, fold } = split(images, valid, folds, random);
  const pool80 = valid.filter((i) => fold.has(i));
  log(`Split: ${pool80.length} for cross-validation, ${test.length} held-out test images.`);

  if (curves) {
    const folded = (k) => ({
      train: Int32Array.from(pool80.filter((i) => fold.get(i) !== k)),
      validation: Int32Array.from(pool80.filter((i) => fold.get(i) === k)),
    });
    await learningRateCurves({ pool, grids: shared[0], labels, folds, folded, quick, log });
    await pool.close();
    return;
  }

  const runConfig = async (config) => {
    const v = variants.indexOf(config.variant);
    const base = {
      type: 'train',
      grids: shared[v].buffer,
      cells: shared[v].cells,
      labels,
      kind: config.kind,
      hidden: config.hidden,
      learningRate: config.learningRate,
      epochs: config.epochs,
    };
    const results = await Promise.all(
      Array.from({ length: folds }, (_, k) =>
        pool.run({
          ...base,
          train: Int32Array.from(pool80.filter((i) => fold.get(i) !== k)),
          validation: Int32Array.from(pool80.filter((i) => fold.get(i) === k)),
        }),
      ),
    );
    const summaries = config.epochs.map((epoch) => summarize(results, epoch));
    const best = summaries.reduce((a, b) => (better(b, a) ? b : a));
    log(
      `${config.label}: best ${percent(best.accuracy.mean)} ± ${percent(best.accuracy.std)} ` +
        `at ${best.epoch} epochs.`,
    );
    return {
      ...config,
      variant: variantName(config.variant),
      inputs: results[0].inputs,
      summaries,
      best,
    };
  };

  // Stage 1: network size, learning rate and epochs on the app preprocessing.
  log('Stage 1: network parameters.');
  const stage1 = await Promise.all(
    space.hidden.flatMap((hidden) =>
      space.rates.map((learningRate) =>
        runConfig({
          label: networkName({ hidden, learningRate }),
          variant: BASE,
          kind: 'contrast',
          hidden,
          learningRate,
          epochs: space.epochs,
        }),
      ),
    ),
  );
  const network = stage1.reduce((a, b) => (better(b.best, a.best) ? b : a));
  const chosen = {
    hidden: network.hidden,
    learningRate: network.learningRate,
    epochs: network.best.epoch,
  };
  log(`Best network: ${networkName(chosen)}, ${chosen.epochs} epochs.`);

  // Stage 2: preprocessing with the chosen network, one parameter at a time.
  log('Stage 2: preprocessing parameters.');
  const stage2Configs = [
    ...variants.slice(1).map((variant) => ({ variant, kind: 'contrast' })),
    { variant: BASE, kind: 'raw' },
  ];
  const stage2 = await Promise.all(
    stage2Configs.map(({ variant, kind }) =>
      runConfig({
        label: `${variantName(variant)}, ${kind} features`,
        variant,
        kind,
        hidden: chosen.hidden,
        learningRate: chosen.learningRate,
        epochs: [chosen.epochs],
      }),
    ),
  );
  const baseline = {
    ...network,
    label: `${variantName(BASE)}, contrast features`,
    best: network.best,
  };
  const preprocessing = [baseline, ...stage2].reduce((a, b) => (better(b.best, a.best) ? b : a));
  const final = {
    ...chosen,
    variant: variants.find((v) => variantName(v) === preprocessing.variant),
    kind: preprocessing.kind,
  };
  log(`Best preprocessing: ${preprocessing.variant}, ${final.kind} features.`);

  // Test: chosen and app settings trained on all cross-validation images, repeated.
  log(`Test: ${space.repeats} trainings per setting on ${pool80.length} images.`);
  const testRun = async (label, config) => {
    const v = variants.indexOf(config.variant);
    const results = await Promise.all(
      Array.from({ length: space.repeats }, () =>
        pool.run({
          type: 'train',
          grids: shared[v].buffer,
          cells: shared[v].cells,
          labels,
          kind: config.kind,
          hidden: config.hidden,
          learningRate: config.learningRate,
          epochs: [config.epochs],
          train: Int32Array.from(pool80),
          validation: Int32Array.from(test),
        }),
      ),
    );
    const summary = summarize(results, config.epochs);
    log(`${label}: test ${percent(summary.accuracy.mean)} ± ${percent(summary.accuracy.std)}.`);
    return { label, ...config, variant: variantName(config.variant), summary };
  };
  const tests = await Promise.all([
    testRun('Chosen', final),
    testRun('App', { ...APP, variant: BASE, kind: 'contrast' }),
  ]);
  await pool.close();

  const report = {
    date: new Date().toISOString(),
    machine: { cpu: os.cpus()[0].model.trim(), threads: os.cpus().length, node: process.version },
    dataset: {
      root: ROOT,
      images: valid.length,
      crossValidation: pool80.length,
      test: test.length,
      skipped: failed.size,
      folds,
      seed: SEED,
    },
    preparation: { time: prepareTime, workers: pool.workers, variants: variants.length },
    stage1,
    chosen,
    stage2: [baseline, ...stage2],
    final: { ...final, variant: variantName(final.variant) },
    tests,
    total: performance.now() - started,
  };

  await fs.mkdir('report', { recursive: true });
  await fs.writeFile('report/cross-validation.json', JSON.stringify(report, null, 2));
  await fs.writeFile('report/cross-validation.md', markdown(report, space));
  log('Saved report/cross-validation.md and report/cross-validation.json.');
}

// ---- Learning rate curves ----

// Brain.js refuses a rate of 1 and above.
const CURVE_RATES = [0.01, 0.05, 0.1, 0.3, 0.6];

const percentTick = (v) => `${Number((v * 100).toFixed(1))}%`;

// Nearest 1-2-5 steps around the values.
function logRange(values) {
  const steps = (v) => [1, 2, 5, 10].map((m) => m * 10 ** Math.floor(Math.log10(v)));
  const min = Math.min(...values);
  const max = Math.max(...values);
  return [steps(min).findLast((s) => s <= min), steps(max).find((s) => s >= max)];
}

async function learningRateCurves({ pool, grids, labels, folds, folded, quick, log }) {
  const { lineChart } = await import('./chart.mjs');
  const last = quick ? 20 : 200;
  const epochs = [1, ...Array.from({ length: last / 5 }, (_, k) => (k + 1) * 5)];
  log(`Learning rate curves: hidden [${APP.hidden}], rates ${CURVE_RATES.join(', ')}.`);

  const curves = await Promise.all(
    CURVE_RATES.map(async (learningRate) => {
      const results = await Promise.all(
        Array.from({ length: folds }, (_, k) =>
          pool.run({
            type: 'train',
            grids: grids.buffer,
            cells: grids.cells,
            labels,
            kind: 'contrast',
            hidden: APP.hidden,
            learningRate,
            epochs,
            curve: true,
            ...folded(k),
          }),
        ),
      );
      const length = Math.min(...results.map((r) => r.losses.length));
      const loss = Array.from({ length }, (_, e) => stats(results.map((r) => r.losses[e])).mean);
      const summaries = epochs.map((epoch) => summarize(results, epoch));
      const end = summaries.at(-1);
      log(
        `Rate ${learningRate}: loss ${loss.at(-1).toFixed(5)}, ` +
          `accuracy ${percent(end.accuracy.mean)} ± ${percent(end.accuracy.std)} at ${last} epochs.`,
      );
      return { learningRate, loss, summaries };
    }),
  );

  const name = (c) => `rate ${c.learningRate}`;
  const losses = curves.flatMap((c) => c.loss);
  const accuracies = curves.flatMap((c) => c.summaries.map((s) => s.accuracy.mean));
  const lowest = Math.max(0.5, Math.floor(Math.min(...accuracies) * 50) / 50);

  const lossChart = lineChart({
    title: 'Функція втрат під час навчання',
    subtitle: `Середня MSE на навчальних фолдах (${folds} фолдів), прихований шар [${APP.hidden}]`,
    x: { label: 'Епоха', range: [1, last] },
    y: { label: 'Loss (MSE, логарифмічна шкала)', range: logRange(losses), log: true },
    series: curves.map((c) => ({ name: name(c), points: c.loss.map((v, e) => [e + 1, v]) })),
  });

  const accuracyChart = lineChart({
    title: 'Точність на валідаційному фолді',
    subtitle: `Середня по ${folds} фолдах, перевірка кожні 5 епох, прихований шар [${APP.hidden}]`,
    x: { label: 'Епоха', range: [1, last] },
    y: { label: 'Точність', range: [lowest, 1], format: percentTick },
    series: curves.map((c) => ({
      name: name(c),
      points: c.summaries.map((s) => [s.epoch, s.accuracy.mean]),
    })),
  });

  await fs.mkdir('report', { recursive: true });
  await fs.writeFile('report/learning-rate-loss.svg', lossChart);
  await fs.writeFile('report/learning-rate-accuracy.svg', accuracyChart);

  // Accuracy against the rate for every network from the full cross-validation, if it ran.
  const saved = await fs.readFile('report/cross-validation.json', 'utf8').catch(() => null);
  if (saved) {
    const { stage1 } = JSON.parse(saved);
    const networks = [...new Set(stage1.map((c) => `[${c.hidden}]`))].map((hidden) => [
      hidden,
      stage1.filter((c) => `[${c.hidden}]` === hidden),
    ]);
    const values = stage1.map((c) => c.best.accuracy.mean);
    const rates = [...new Set(stage1.map((c) => c.learningRate))].sort((a, b) => a - b);
    const chart = lineChart({
      title: 'Точність кросвалідації залежно від learning rate',
      subtitle:
        'Найкраща з 25, 50, 100, 200 епох, середня по 5 фолдах; вісь не з нуля, розкид фолдів ±0.3–0.7%',
      x: {
        label: 'Learning rate (логарифмічна шкала)',
        range: [rates[0], rates.at(-1)],
        log: true,
        ticks: rates,
      },
      y: {
        label: 'Точність',
        range: [
          Math.floor(Math.min(...values) * 500) / 500,
          Math.ceil(Math.max(...values) * 500) / 500,
        ],
        format: percentTick,
      },
      series: networks.map(([hidden, configs]) => ({
        name: `шар ${hidden}`,
        points: configs.map((c) => [c.learningRate, c.best.accuracy.mean]),
      })),
    });
    await fs.writeFile('report/learning-rate-networks.svg', chart);
  }

  const marks = [25, 50, 100, 200].filter((e) => e <= last);
  const at = (c, epoch) => c.summaries.find((s) => s.epoch === epoch);
  const reached = (c) => c.summaries.find((s) => s.accuracy.mean >= 0.98)?.epoch ?? '—';
  const lines = [
    '# Вплив learning rate',
    '',
    `Прихований шар [${APP.hidden}], ${folds} стратифікованих фолдів (ті самі, що в кросвалідації), ` +
      'обробка застосунку. Loss — середня MSE на навчальних фолдах, точність — на валідаційному.',
    '',
    `| Learning rate | ${marks.map((e) => `Loss, ${e} еп.`).join(' | ')} | ` +
      `${marks.map((e) => `Точність, ${e} еп.`).join(' | ')} | 98% досягнуто на епосі |`,
    `|${Array(marks.length * 2 + 2)
      .fill('---')
      .join('|')}|`,
    ...curves.map(
      (c) =>
        `| ${c.learningRate} | ${marks.map((e) => c.loss[e - 1]?.toFixed(5) ?? '—').join(' | ')} | ` +
        `${marks.map((e) => `${percent(at(c, e).accuracy.mean)} ± ${percent(at(c, e).accuracy.std)}`).join(' | ')} | ${reached(c)} |`,
    ),
    '',
    'Графіки: `learning-rate-loss.svg`, `learning-rate-accuracy.svg`' +
      (saved ? ', `learning-rate-networks.svg`.' : '.'),
    '',
  ];
  await fs.writeFile('report/learning-rate.md', lines.join('\n'));
  await fs.writeFile(
    'report/learning-rate.json',
    JSON.stringify({ hidden: APP.hidden, folds, epochs, curves }, null, 2),
  );
  log('Saved report/learning-rate.md, .json and the SVG charts.');
}

function markdown(r, space) {
  const cell = (s) => `${percent(s.accuracy.mean)} ± ${percent(s.accuracy.std)}`;
  const lines = [];
  const table = (head, rows) => {
    lines.push(`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`);
    rows.forEach((row) => lines.push(`| ${row.join(' | ')} |`));
    lines.push('');
  };

  lines.push(
    '# Кросвалідація параметрів',
    '',
    `Дата: ${r.date}. Машина: ${r.machine.cpu}, ${r.machine.threads} потоків, Node ${r.machine.node}.`,
    '',
    '## Методика',
    '',
    `- Набір: ${r.dataset.images} зображень із папки датасету` +
      (r.dataset.skipped ? `, ${r.dataset.skipped} пропущено (не PNG або пошкоджені)` : '') +
      '.',
    `- З кожної групи «фігура / якість / клас» 20% відкладено в тестову вибірку ` +
      `(${r.dataset.test} зображень), яка не бере участі в підборі параметрів.`,
    `- Решту (${r.dataset.crossValidation}) поділено на ${r.dataset.folds} стратифікованих фолдів ` +
      `(seed ${r.dataset.seed}). Кожна конфігурація навчається ${r.dataset.folds} разів: ` +
      `на ${r.dataset.folds - 1} фолдах, перевірка на тому, що лишився.`,
    '- Масштаб ознак (99-й перцентиль) обчислюється лише на навчальних фолдах.',
    '- Мережа Brain.js NeuralNetwork на CPU, sigmoid, momentum 0.1; ваги ініціалізуються випадково.',
    '- Точність — середнє ± стандартне відхилення по фолдах.',
    '- Підбір у два етапи: спершу параметри мережі на поточній обробці (сітка 20×20, поріг 0.1, ' +
      'радіус 10), далі параметри обробки з найкращою мережею, по одному параметру за раз.',
    `- Підготовка: ${seconds(r.preparation.time)} на ${r.preparation.workers} потоках ` +
      `для ${r.preparation.variants} варіантів обробки. Загальний час: ${seconds(r.total)}.`,
    '',
    '## Етап 1. Параметри мережі',
    '',
  );

  table(
    ['Прихований шар', 'Learning rate', ...space.epochs.map((e) => `${e} епох`)],
    r.stage1.map((c) => [
      `[${c.hidden}]`,
      c.learningRate,
      ...c.summaries.map((s) => (s === c.best ? `**${cell(s)}**` : cell(s))),
    ]),
  );

  const best = r.stage1.find(
    (c) => String(c.hidden) === String(r.chosen.hidden) && c.learningRate === r.chosen.learningRate,
  ).best;
  lines.push(
    `Найкраще: прихований шар [${r.chosen.hidden}], learning rate ${r.chosen.learningRate}, ` +
      `${r.chosen.epochs} епох — ${cell(best)}, precision ${percent(best.precision)}, ` +
      `recall ${percent(best.recall)}, навчання ${seconds(best.time)} на фолд.`,
    '',
    '## Етап 2. Параметри обробки',
    '',
  );

  table(
    ['Обробка', 'Ознаки', 'Входів', 'Точність', 'Precision', 'Recall', 'Навчання'],
    r.stage2.map((c) => [
      c.variant,
      c.kind === 'raw' ? 'середні клітинок' : 'контраст із сусідами',
      c.inputs,
      cell(c.best),
      percent(c.best.precision),
      percent(c.best.recall),
      seconds(c.best.time),
    ]),
  );

  lines.push(
    `Обрано: ${r.final.variant}, ` +
      `${r.final.kind === 'raw' ? 'середні клітинок' : 'контраст із сусідами'}.`,
    '',
    '## Перевірка на тестовій вибірці',
    '',
    `Кожне налаштування навчено ${space.repeats} разів на всіх ${r.dataset.crossValidation} ` +
      `зображеннях кросвалідації й перевірено на ${r.dataset.test} відкладених.`,
    '',
  );

  table(
    ['Налаштування', 'Параметри', 'Точність', 'Precision', 'Recall', 'TP / TN / FP / FN (сума)'],
    r.tests.map((t) => {
      const { tp, tn, fp, fn } = t.summary.confusion;
      return [
        t.label === 'Chosen' ? 'Підібране' : 'Поточне в застосунку',
        `[${t.hidden}], rate ${t.learningRate}, ${t.epochs} епох; ${t.variant}`,
        cell(t.summary),
        percent(t.summary.precision),
        percent(t.summary.recall),
        `${tp} / ${tn} / ${fp} / ${fn}`,
      ];
    }),
  );

  return lines.join('\n');
}

if (isMainThread) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
