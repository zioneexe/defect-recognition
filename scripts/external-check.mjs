// End-to-end check for the lab 4 report: the real worker.js is trained on the dataset folder
// and classifies images it never saw (an external folder of PNGs, labelled by folder or name).
// Usage: node scripts/external-check.mjs <external folder> [--per-class N] [--epochs N]
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { decodePng, resizeOverWhite } from './png.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : Number(args[i + 1]);
};
const external = args[0];
const perClass = option('--per-class', 200);
const epochs = option('--epochs', 100);
const SIZE = 200;

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith('.') ? [] : files(full);
    return entry.name.toLowerCase().endsWith('.png') ? [full] : [];
  });
}

const pixels = (file) => resizeOverWhite(decodePng(fs.readFileSync(file)), SIZE);

function createWorker() {
  const messages = [];
  const context = vm.createContext({
    console,
    performance,
    Float32Array,
    Int32Array,
    Uint8Array,
    Uint8ClampedArray,
    Infinity,
    self: { postMessage: (message) => messages.push(message) },
  });
  context.importScripts = (...names) =>
    names.forEach((name) =>
      vm.runInContext(fs.readFileSync(`public/engine/${name}`, 'utf8'), context),
    );
  vm.runInContext(fs.readFileSync('public/engine/worker.js', 'utf8'), context);
  return { messages, send: (data) => context.self.onmessage({ data }) };
}

// Same number of images from every Shape/Group/Class folder.
const byFolder = new Map();
for (const file of files('dataset')) {
  const key = path.dirname(file);
  byFolder.set(key, [...(byFolder.get(key) || []), file]);
}
const training = [...byFolder.entries()].flatMap(([folder, list]) =>
  list.slice(0, perClass).map((file) => ({ file, imageClass: path.basename(folder) })),
);

const worker = createWorker();
const started = performance.now();
for (const { file, imageClass } of training) {
  await worker.send({ type: 'sample', pixels: pixels(file), imageClass });
}
await worker.send({ type: 'train', epochs, learningRate: 0.05 });
const trained = worker.messages.find((m) => m.type === 'trained');
if (!trained) throw Error(JSON.stringify(worker.messages.at(-1)));
console.log(
  `Trained on ${training.length} images, ${epochs} epochs in ${((performance.now() - started) / 1000).toFixed(0)} s; ` +
    `held-out accuracy ${(trained.accuracy * 100).toFixed(1)}% (${trained.validationCount} images).`,
);

const rows = [];
for (const file of files(external)) {
  const relative = path.relative(external, file).replaceAll('\\', '/');
  const parts = relative.split('/');
  const folder = parts.at(-2);
  const expected =
    folder === 'Clean' || folder === 'Defective'
      ? folder
      : /clean/i.test(parts.at(-1))
        ? 'Clean'
        : 'Defective';
  const { width, height } = decodePng(fs.readFileSync(file));
  await worker.send({ type: 'recognize', pixels: pixels(file), width, height });
  const result = worker.messages.at(-1);
  if (result.type !== 'recognized') throw Error(result.message);
  rows.push({
    set: parts[0] === 'Clean' || parts[0] === 'Defective' ? 'Basic' : parts[0],
    file: relative,
    expected,
    actual: result.classification,
    confidence: result.confidence,
    regions: result.defects.length,
    localization: result.localizationStatus,
  });
}

for (const row of rows) {
  console.log(
    [
      row.expected === row.actual ? 'PASS' : 'FAIL',
      row.file,
      `expected ${row.expected}`,
      `got ${row.actual} ${(row.confidence * 100).toFixed(1)}%`,
      `regions ${row.regions}`,
      row.localization,
    ].join(' · '),
  );
}
const sets = [...new Set(rows.map((row) => row.set))];
for (const set of [...sets, 'All']) {
  const part = set === 'All' ? rows : rows.filter((row) => row.set === set);
  const passed = part.filter((row) => row.expected === row.actual).length;
  console.log(`${set}: ${passed}/${part.length} correct`);
}
