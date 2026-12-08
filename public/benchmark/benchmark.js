/* Benchmark page for the defect recognition algorithm.
 * Drives the application's own worker (engine/worker.js) and records its timings:
 *  - recognition of one image (load and resize, reference and difference, network, localization);
 *  - training on a growing number of dataset images (preparation, features, epochs).
 * Results are kept in localStorage and can be exported as JSON or CSV. */

const STORE = 'defect-benchmark-v1';
const WORKER_URL = '/engine/worker.js';
const COLD_MODEL_IMAGES = 100;
const COLD_MODEL_EPOCHS = 10;
const STAGES = [
  ['load', 'Завантаження і зменшення', '#2f6fdb'],
  ['difference', 'Еталон і різниця', '#d9822b'],
  ['network', 'Мережа', '#2c9a6a'],
  ['localization', 'Локалізація', '#8a5cd6'],
];

const $ = (selector) => document.querySelector(selector);
const state = loadState();
let images = [];
let stopRequested = false;
let running = false;

// ---------- Storage ----------

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE));
    if (saved && saved.version === 1) return saved;
  } catch {}
  return { version: 1, environment: {}, manual: {}, recognition: null, training: null };
}

function saveState() {
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch {}
}

// ---------- Helpers ----------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fmt = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : '–');
const fmtInt = (value) => (Number.isFinite(value) ? Math.round(value).toLocaleString('uk-UA') : '–');
const fmtBytes = (bytes) =>
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(2)} MB` : `${(bytes / 1024).toFixed(0)} KB`;
const tier = (bytes) =>
  bytes <= 500 * 1024 ? 'до 500 КБ' : bytes <= 1048576 ? 'до 1 МБ' : bytes <= 5 * 1048576 ? 'до 5 МБ' : bytes <= 10 * 1048576 ? 'до 10 МБ' : 'понад 10 МБ';
const escapeHtml = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function summary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return null;
  const mean = sorted.reduce((sum, v) => sum + v, 0) / n;
  const median = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const sd = Math.sqrt(sorted.reduce((sum, v) => sum + (v - mean) ** 2, 0) / n);
  return { min: sorted[0], max: sorted[n - 1], mean, median, sd, n };
}

function log(message) {
  const line = `[${new Date().toLocaleTimeString('uk-UA')}] ${message}`;
  const element = $('#log');
  element.textContent += line + '\n';
  element.scrollTop = element.scrollHeight;
  console.log(line);
}

function setStatus(text, progress) {
  $('#status').textContent = text;
  if (progress !== undefined) $('#bar').style.width = `${Math.max(0, Math.min(1, progress)) * 100}%`;
}

function checkStop() {
  if (stopRequested) throw Error('Зупинено користувачем.');
}

function fileUrl(path) {
  return `/api/files/${path.split('/').map(encodeURIComponent).join('/')}`;
}

// Resolves with the first message of `type`; other messages go to `onOther`.
function waitFor(worker, type, onOther) {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.type === 'error') reject(Error(data.message));
      else if (data.type === type) resolve(data);
      else if (onOther) onOther(data);
    };
    worker.onerror = (event) => reject(Error(event.message || 'Worker failed to load.'));
  });
}

// ---------- Environment ----------

async function collectEnvironment() {
  const env = {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    logicalCores: navigator.hardwareConcurrency,
    deviceMemoryGB: navigator.deviceMemory,
    screen: `${screen.width}×${screen.height} @${devicePixelRatio}x`,
    collected: new Date().toISOString(),
  };
  try {
    const data = await navigator.userAgentData?.getHighEntropyValues([
      'platform', 'platformVersion', 'architecture', 'fullVersionList',
    ]);
    if (data) {
      env.os = `${data.platform} ${data.platformVersion} (${data.architecture})`;
      env.browsers = data.fullVersionList.map((b) => `${b.brand} ${b.version}`).join(', ');
    }
  } catch {}
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    env.gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl ? gl.getParameter(gl.RENDERER) : 'WebGL2 недоступний';
    env.webgl2 = Boolean(gl);
  } catch {}
  state.environment = env;
  saveState();
}

function renderEnvironment() {
  const env = state.environment || {};
  const manual = state.manual || {};
  const fields = [
    ['os', 'Операційна система', env.os || ''],
    ['cpu', 'Процесор', ''],
    ['ram', 'Оперативна пам\'ять', env.deviceMemoryGB ? `≥ ${env.deviceMemoryGB} GB (браузер обмежує значення)` : ''],
    ['browser', 'Браузер і версія', env.browsers || ''],
    ['node', 'Node.js (сервер набору даних)', ''],
    ['libraries', 'Бібліотеки', 'Brain.js 2.0.0-beta.24 (GPU.js), Angular, Web Workers, OffscreenCanvas'],
    ['power', 'Умови', 'Живлення від мережі, одна вкладка, інші програми закриті'],
  ];
  const rows = fields.map(([key, label, guess]) => {
    const value = manual[key] ?? guess;
    return `<tr><td>${label}</td><td><input data-manual="${key}" value="${escapeHtml(value)}"></td></tr>`;
  });
  const auto = [
    ['Логічних ядер (navigator.hardwareConcurrency)', env.logicalCores],
    ['Графічний процесор (WebGL)', env.gpu],
    ['User agent', env.userAgent],
    ['Зібрано', env.collected],
  ].map(([label, value]) => `<tr><td>${label}</td><td>${escapeHtml(value ?? '–')}</td></tr>`);
  $('#environment').innerHTML = `<div class="table-wrap"><table class="env">${rows.join('')}${auto.join('')}</table></div>`;
  for (const input of document.querySelectorAll('[data-manual]')) {
    input.addEventListener('change', () => {
      state.manual[input.dataset.manual] = input.value;
      saveState();
    });
  }
  // Store the guessed values too, so exports contain them.
  for (const [key, , guess] of fields) if (state.manual[key] === undefined && guess) state.manual[key] = guess;
  saveState();
}

// ---------- Test images ----------

// Asks Wikimedia Commons for the original file URL, size, author and licence of each title.
async function commonsInfo(titles) {
  const url = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&prop=imageinfo'
    + '&iiprop=url%7Csize%7Cmime%7Cextmetadata&iiextmetadatafilter=LicenseShortName%7CArtist'
    + `&titles=${titles.map(encodeURIComponent).join('%7C')}`;
  const response = await fetch(url);
  if (!response.ok) throw Error(`Wikimedia Commons: HTTP ${response.status}.`);
  const data = await response.json();
  const strip = (html) => (html || '').replace(/<[^>]*>/g, '').trim();
  const byTitle = {};
  const normalized = Object.fromEntries((data.query.normalized || []).map((n) => [n.to, n.from]));
  for (const page of Object.values(data.query.pages)) {
    const info = page.imageinfo?.[0];
    if (!info) continue;
    byTitle[normalized[page.title] || page.title] = {
      url: info.url,
      source: info.descriptionurl,
      license: strip(info.extmetadata?.LicenseShortName?.value),
      author: strip(info.extmetadata?.Artist?.value),
    };
  }
  return byTitle;
}

// Originals are kept in the Cache Storage, so they are downloaded once.
async function cachedBlob(url) {
  let cache = null;
  try {
    cache = await caches.open('benchmark-images');
    const hit = await cache.match(url);
    if (hit) return hit.blob();
  } catch {}
  const response = await fetch(url);
  if (!response.ok) throw Error(`Не вдалося завантажити ${url}: HTTP ${response.status}.`);
  try {
    await cache?.put(url, response.clone());
  } catch {}
  return response.blob();
}

async function loadImages(manifestPath = 'images/manifest.json') {
  const response = await fetch(manifestPath, { cache: 'no-store' });
  if (!response.ok) throw Error(`Не знайдено ${manifestPath}.`);
  const manifest = await response.json();
  const titles = manifest.images.filter((e) => e.commons).map((e) => e.commons);
  const commons = titles.length ? await commonsInfo(titles) : {};
  const loaded = [];
  for (const entry of manifest.images) {
    setStatus(`Завантаження тестового зображення ${loaded.length + 1} / ${manifest.images.length}…`);
    let blob;
    if (entry.commons) {
      const info = commons[entry.commons];
      if (!info) throw Error(`Wikimedia Commons не повернув ${entry.commons}.`);
      Object.assign(entry, info, { file: entry.file || decodeURIComponent(info.url.split('?')[0].split('/').pop()), title: entry.commons });
      blob = await cachedBlob(info.url);
    } else {
      const fileResponse = await fetch(`images/${encodeURIComponent(entry.file)}`);
      if (!fileResponse.ok) throw Error(`Не знайдено images/${entry.file}.`);
      blob = await fileResponse.blob();
    }
    const bitmap = await createImageBitmap(blob);
    loaded.push({
      ...entry,
      width: bitmap.width,
      height: bitmap.height,
      pixels: bitmap.width * bitmap.height,
      bytes: blob.size,
      format: (blob.type || entry.file.split('.').pop()).replace('image/', '').toUpperCase(),
      url: URL.createObjectURL(blob),
    });
    bitmap.close();
  }
  loaded.sort((a, b) => a.bytes - b.bytes || a.pixels - b.pixels);
  return loaded;
}

function renderImages() {
  if (!images.length) {
    $('#images').innerHTML = '<p class="hint">Зображення ще не завантажено.</p>';
    return;
  }
  const rows = images.map(
    (image, i) => `<tr><td>${i + 1}</td><td class="l">${escapeHtml(image.file)}</td><td>${image.width} × ${image.height}</td>
      <td>${fmtInt(image.pixels)}</td><td>${fmt(image.pixels / 1e6, 2)}</td><td>${fmtBytes(image.bytes)}</td><td>${tier(image.bytes)}</td><td>${image.format}</td><td>3 (RGB)</td>
      <td class="l"><a href="${escapeHtml(image.source)}" target="_blank" rel="noopener">${escapeHtml(image.title || 'джерело')}</a></td>
      <td class="l">${escapeHtml(image.author || '')}</td><td class="l">${escapeHtml(image.license || '')}</td></tr>`,
  );
  $('#images').innerHTML = `<div class="table-wrap"><table><tr><th>№</th><th>Файл</th><th>Роздільна здатність</th><th>Пікселів</th><th>Мпікс</th>
    <th>Розмір файлу</th><th>Група</th><th>Формат</th><th>Канали</th><th>Оригінал</th><th>Автор</th><th>Ліцензія</th></tr>${rows.join('')}</table></div>`;
}

// ---------- Dataset selection ----------

async function datasetImages() {
  const response = await fetch('/api/dataset');
  if (!response.ok) throw Error('Сервер набору даних недоступний: запустіть застосунок командою npm start.');
  const listing = await response.json();
  return listing.images;
}

// A deterministic, balanced subset: half Clean and half Defective, round-robin over shape/group folders.
function pick(all, count) {
  const sorted = [...all].sort((a, b) => a.path.localeCompare(b.path));
  const take = (items, k) => {
    const folders = new Map();
    for (const item of items) {
      const key = `${item.shape}/${item.group}`;
      if (!folders.has(key)) folders.set(key, []);
      folders.get(key).push(item);
    }
    const queues = [...folders.values()];
    const out = [];
    for (let i = 0; out.length < k && queues.some((q) => q.length); i++) {
      const queue = queues[i % queues.length];
      if (queue.length) out.push(queue.shift());
    }
    return out;
  };
  const clean = take(sorted.filter((im) => im.imageClass === 'Clean'), Math.ceil(count / 2));
  const defective = take(sorted.filter((im) => im.imageClass === 'Defective'), Math.floor(count / 2));
  return [...clean, ...defective];
}

// Trains a fresh worker; resolves with the worker and the worker's statistics.
async function trainWorker(subset, epochs, learningRate, onProgress, trackEvery = 0) {
  const worker = new Worker(WORKER_URL);
  let mode = '';
  const started = performance.now();
  const losses = [];
  const curves = [];
  const done = waitFor(worker, 'trained', (data) => {
    if (data.type === 'prepared') onProgress?.('prepared', data.count);
    if (data.type === 'mode') mode = data.mode;
    if (data.type === 'epoch') {
      losses.push(data.loss);
      if (data.curves) curves.push({ epoch: data.epoch, ...data.curves });
      onProgress?.('epoch', data.epoch);
    }
  });
  for (const image of subset) {
    worker.postMessage({
      type: 'sample', url: fileUrl(image.path), imageClass: image.imageClass, shape: image.shape, group: image.group,
    });
  }
  worker.postMessage({ type: 'train', epochs, learningRate, trackEvery });
  try {
    const result = await done;
    return { worker, result, mode: result.stats.mode || mode, pageTime: performance.now() - started, losses, curves };
  } catch (error) {
    worker.terminate();
    throw error;
  }
}

// ---------- Recognition benchmark ----------

async function runRecognition() {
  const repeats = Number($('#repeats').value);
  const warmups = Number($('#warmups').value);
  const modelImages = Number($('#modelImages').value);
  const epochs = Number($('#modelEpochs').value);
  const learningRate = Number($('#learningRate').value);

  setStatus('Завантаження тестових зображень…', 0);
  images = await loadImages();
  renderImages();
  log(`Тестових зображень: ${images.length}.`);

  const all = await datasetImages();
  const subset = pick(all, modelImages);
  setStatus(`Навчання моделі для розпізнавання (${subset.length} зображень, ${epochs} епох)…`, 0);
  log(`Навчання моделі для розпізнавання: ${subset.length} зображень, ${epochs} епох.`);
  const { worker, result, mode } = await trainWorker(subset, epochs, learningRate, (kind, value) => {
    setStatus(kind === 'prepared' ? `Підготовка: ${value} / ${subset.length}` : `Навчання моделі: епоха ${value} / ${epochs}`);
  });
  log(`Модель готова: режим ${mode}, точність на валідації ${(result.accuracy * 100).toFixed(2)} %.`);

  const record = {
    started: new Date().toISOString(),
    repeats, warmups, mode,
    model: { images: subset.length, epochs, learningRate, accuracy: result.accuracy },
    images: images.map(({ url, ...rest }) => ({ ...rest, warmup: [], runs: [] })),
  };
  state.recognition = record;
  saveState();

  try {
    const total = images.length * (repeats + warmups);
    let done = 0;
    const measure = async (image) => {
      checkStop();
      const sent = performance.now();
      const response = waitFor(worker, 'recognized');
      worker.postMessage({ type: 'recognize', url: image.url, width: image.width, height: image.height });
      const data = await response;
      done++;
      return {
        ...data.timings,
        roundTrip: performance.now() - sent,
        classification: data.classification,
        score: data.score,
        regions: data.defects.length,
      };
    };
    // Warm-up pass over every image first: the first calls compile the code (JIT) and, in GPU mode, the kernels.
    for (let run = 0; run < warmups; run++) {
      for (let i = 0; i < images.length; i++) {
        record.images[i].warmup.push(await measure(images[i]));
        setStatus(`Прогрів: ${images[i].file}`, done / total);
        renderRecognition();
        await sleep(100);
      }
    }
    for (let i = 0; i < images.length; i++) {
      const image = images[i];
      const target = record.images[i];
      for (let run = 0; run < repeats; run++) {
        target.runs.push(await measure(image));
        setStatus(`Розпізнавання: ${image.file}, запуск ${run + 1} / ${repeats}`, done / total);
        renderRecognition();
        await sleep(100);
      }
      const s = summary(target.runs.map((r) => r.total));
      log(`${image.file} (${image.width}×${image.height}): середнє ${fmt(s.mean)} ms, мін ${fmt(s.min)}, макс ${fmt(s.max)}.`);
      saveState();
    }
  } finally {
    worker.terminate();
  }

  // Cold first run: every image goes to a fresh worker that has only trained a small model, with no warm-up.
  for (let i = 0; i < images.length; i++) {
    checkStop();
    const image = images[i];
    setStatus(`Перший запуск без прогріву: ${image.file} (${i + 1} / ${images.length})`);
    const fresh = await trainWorker(pick(all, COLD_MODEL_IMAGES), COLD_MODEL_EPOCHS, learningRate);
    try {
      const sent = performance.now();
      const response = waitFor(fresh.worker, 'recognized');
      fresh.worker.postMessage({ type: 'recognize', url: image.url, width: image.width, height: image.height });
      const data = await response;
      record.images[i].cold = {
        ...data.timings, roundTrip: performance.now() - sent,
        classification: data.classification, score: data.score, regions: data.defects.length,
      };
    } finally {
      fresh.worker.terminate();
    }
    saveState();
    renderRecognition();
  }
  log('Перший запуск без прогріву виміряно для всіх зображень.');
  record.finished = new Date().toISOString();
  saveState();
}

function renderRecognition() {
  const record = state.recognition;
  if (!record) {
    $('#recognitionTable').innerHTML = '<p class="hint">Ще немає результатів.</p>';
    $('#stageTable').innerHTML = '';
    $('#coldTable').innerHTML = '';
    $('#chartPixels').innerHTML = '';
    $('#chartStages').innerHTML = '';
    return;
  }
  const repeats = record.repeats;
  const runHeaders = Array.from({ length: repeats }, (_, i) => `<th>Запуск ${i + 1}</th>`).join('');
  const rows = record.images.map((image, i) => {
    const totals = image.runs.map((r) => r.total);
    const s = summary(totals);
    const cells = Array.from({ length: repeats }, (_, k) => `<td>${fmt(totals[k])}</td>`).join('');
    const warm = image.warmup.map((r) => fmt(r.total)).join(', ') || '–';
    return `<tr><td>${i + 1}</td><td class="l">${escapeHtml(image.file)}</td><td>${image.width} × ${image.height}</td>
      <td>${fmtInt(image.pixels)}</td><td>${fmtBytes(image.bytes)}</td><td>${image.format}</td>
      <td class="warm">${warm}</td>${cells}<td>${fmt(s?.min)}</td><td>${fmt(s?.max)}</td><td><b>${fmt(s?.mean)}</b></td><td>${fmt(s?.median)}</td><td>${fmt(s?.sd)}</td></tr>`;
  });
  $('#recognitionTable').innerHTML = `<p class="hint">Модель: ${record.model.images} зображень, ${record.model.epochs} епох, режим ${record.mode}, точність ${(record.model.accuracy * 100).toFixed(2)} %. Прогрівальні запуски не входять у статистику.</p>
    <div class="table-wrap"><table><tr><th>№</th><th>Файл</th><th>Роздільна здатність</th><th>Пікселів</th><th>Розмір файлу</th><th>Формат</th>
    <th>Прогрів</th>${runHeaders}<th>Мін</th><th>Макс</th><th>Середнє</th><th>Медіана</th><th>σ</th></tr>${rows.join('')}</table></div>`;

  const stageRows = record.images.map((image, i) => {
    const mean = (key) => summary(image.runs.map((r) => r[key]))?.mean;
    const last = image.runs[image.runs.length - 1];
    return `<tr><td>${i + 1}</td><td class="l">${escapeHtml(image.file)}</td><td>${fmt(image.pixels / 1e6, 2)}</td>
      ${STAGES.map(([key]) => `<td>${fmt(mean(key), 2)}</td>`).join('')}<td><b>${fmt(mean('total'), 2)}</b></td><td>${fmt(mean('roundTrip'), 2)}</td>
      <td>${last ? last.classification : '–'}</td><td>${last ? fmt(last.score, 3) : '–'}</td><td>${last ? last.regions : '–'}</td></tr>`;
  });
  $('#stageTable').innerHTML = `<div class="table-wrap"><table><tr><th>№</th><th>Файл</th><th>Мпікс</th>${STAGES.map(([, label]) => `<th>${label}</th>`).join('')}
    <th>Разом у worker'і</th><th>Зі сторінки (з обміном повідомленнями)</th><th>Клас</th><th>Оцінка</th><th>Ділянок</th></tr>${stageRows.join('')}</table></div>`;

  const coldRows = record.images.filter((image) => image.cold).map((image) => {
    const warm = summary(image.runs.map((r) => r.total));
    const c = image.cold;
    return `<tr><td>${record.images.indexOf(image) + 1}</td><td class="l">${escapeHtml(image.file)}</td><td>${fmt(image.pixels / 1e6, 2)}</td>
      ${STAGES.map(([key]) => `<td>${fmt(c[key], 2)}</td>`).join('')}<td><b>${fmt(c.total, 2)}</b></td><td>${fmt(warm?.mean, 2)}</td>
      <td>${fmt(c.total - (warm?.mean ?? NaN), 2)}</td><td>${fmt(c.total / (warm?.mean ?? NaN), 2)}</td></tr>`;
  });
  $('#coldTable').innerHTML = coldRows.length
    ? `<div class="table-wrap"><table><tr><th>№</th><th>Файл</th><th>Мпікс</th>${STAGES.map(([, label]) => `<th>${label}</th>`).join('')}
      <th>Перший запуск</th><th>Середнє після прогріву</th><th>Різниця</th><th>Співвідношення</th></tr>${coldRows.join('')}</table></div>`
    : '<p class="hint">Ще не виміряно.</p>';

  const measured = record.images.filter((image) => image.runs.length);
  if (!measured.length) return;
  const point = (image, key) => {
    const s = summary(image.runs.map((r) => r[key]));
    return { x: image.pixels / 1e6, y: s.mean, min: s.min, max: s.max };
  };
  $('#chartPixels').innerHTML = lineChart({
    xLabel: 'Кількість пікселів, Мпікс',
    yLabel: 'Час, ms',
    series: [
      { name: 'Разом', color: '#1d2330', points: measured.map((im) => point(im, 'total')) },
      { name: STAGES[0][1], color: STAGES[0][2], points: measured.map((im) => point(im, 'load')) },
      {
        name: 'Решта алгоритму',
        color: STAGES[1][2],
        points: measured.map((im) => {
          const rest = im.runs.map((r) => r.difference + r.network + r.localization);
          const s = summary(rest);
          return { x: im.pixels / 1e6, y: s.mean, min: s.min, max: s.max };
        }),
      },
    ],
  });
  const byPixels = [...measured].sort((a, b) => a.pixels - b.pixels);
  $('#chartStages').innerHTML = stackedBars({
    yLabel: 'Час, ms',
    categories: byPixels.map((im) => `${im.width}×${im.height}`),
    stages: STAGES.map(([key, label, color]) => ({
      label, color, values: byPixels.map((im) => summary(im.runs.map((r) => r[key])).mean),
    })),
  });
}

// ---------- Training (bulk) benchmark ----------

async function runTraining() {
  const repeats = Number($('#repeats').value);
  const warmups = Number($('#warmups').value);
  const epochs = Number($('#bulkEpochs').value);
  const learningRate = Number($('#learningRate').value);
  const sizes = $('#sizes').value.split(',').map((v) => Number(v.trim())).filter((v) => v >= 4);

  const all = await datasetImages();
  log(`Набір даних: ${all.length} зображень. Обсяги: ${sizes.join(', ')}; ${repeats} запусків, ${epochs} епох.`);
  // An unfinished run with the same settings is resumed: only the missing runs are measured.
  const previous = state.training;
  const resume = previous && !previous.finished && previous.repeats === repeats && previous.epochs === epochs
    && previous.learningRate === learningRate && previous.sizes.map((e) => e.requested).join() === sizes.join();
  const record = resume ? previous : {
    started: new Date().toISOString(), repeats, warmups, epochs, learningRate,
    sizes: sizes.map((size) => ({ requested: size, warmup: [], runs: [] })),
  };
  if (resume) {
    record.resumed = [...(record.resumed || []), new Date().toISOString()];
    log(`Продовження незавершеного бенчмарку навчання: ${record.sizes.map((e) => `${e.requested}: ${e.runs.length}/${repeats}`).join(', ')}.`);
  }
  state.training = record;
  saveState();

  const total = record.sizes.reduce((sum, e) => sum + repeats - e.runs.length, 0) + (warmups ? 1 : 0);
  let done = 0;
  const once = async (size) => {
    const subset = pick(all, size);
    const { worker, result, mode, pageTime } = await trainWorker(subset, epochs, learningRate, (kind, value) => {
      setStatus(kind === 'prepared' ? `Навчання на ${subset.length}: підготовка ${value} / ${subset.length}` : `Навчання на ${subset.length}: епоха ${value} / ${epochs}`);
    });
    worker.terminate();
    const p = result.stats.preparation;
    const t = result.stats.training;
    return {
      images: subset.length, mode,
      preparation: p.wall, loadPerImage: p.load, differencePerImage: p.difference,
      features: result.stats.features, training: t.time, epochs: t.epochs, perEpoch: t.time / t.epochs,
      trainingImages: t.images, validation: result.stats.validation.time,
      total: p.wall + result.elapsed, pageTime, accuracy: result.accuracy,
    };
  };

  if (warmups) {
    checkStop();
    setStatus('Прогрівальний запуск навчання…', 0);
    const warm = await once(Math.min(...sizes));
    if (resume) warm.resumed = true;
    record.sizes[0].warmup.push(warm);
    log(`Прогрів: ${warm.images} зображень, ${fmt(warm.total)} ms (у статистику не входить).`);
    done++;
  }
  for (const entry of record.sizes) {
    for (let run = entry.runs.length; run < repeats; run++) {
      checkStop();
      const measurement = await once(entry.requested);
      entry.runs.push(measurement);
      done++;
      setStatus(`Навчання на ${measurement.images}: запуск ${run + 1} / ${repeats} готовий`, done / total);
      saveState();
      renderTraining();
      await sleep(300);
    }
    const s = summary(entry.runs.map((r) => r.preparation));
    log(`${entry.requested} зображень: підготовка ${fmt(s.mean)} ms, епоха ${fmt(summary(entry.runs.map((r) => r.perEpoch)).mean)} ms.`);
  }
  record.finished = new Date().toISOString();
  saveState();
}

function renderTraining() {
  const record = state.training;
  if (!record) {
    $('#trainingTable').innerHTML = '<p class="hint">Ще немає результатів.</p>';
    $('#chartTraining').innerHTML = '';
    $('#chartPerImage').innerHTML = '';
    return;
  }
  const cols = [
    ['preparation', 'Підготовка (стіна)'],
    ['loadPerImage', 'Завантаження / зображення'],
    ['differencePerImage', 'Еталон і різниця / зображення'],
    ['features', 'Ознаки'],
    ['training', 'Навчання'],
    ['perEpoch', 'Одна епоха'],
    ['validation', 'Валідація'],
    ['total', 'Разом'],
  ];
  const rows = record.sizes.map((entry) => {
    const runs = entry.runs;
    const cells = cols.map(([key]) => {
      const s = summary(runs.map((r) => r[key]));
      return s ? `<td>${fmt(s.mean, key.includes('PerImage') ? 2 : 1)}<br><small>${fmt(s.min, key.includes('PerImage') ? 2 : 0)}–${fmt(s.max, key.includes('PerImage') ? 2 : 0)}</small></td>` : '<td>–</td>';
    });
    const accuracy = summary(runs.map((r) => r.accuracy));
    return `<tr><td>${runs[0]?.images ?? entry.requested}</td><td>${runs.length}</td><td>${runs[0]?.mode ?? '–'}</td>${cells.join('')}<td>${accuracy ? fmt(accuracy.mean * 100, 2) + ' %' : '–'}</td></tr>`;
  });
  const warm = record.sizes[0]?.warmup[0];
  $('#trainingTable').innerHTML = `<p class="hint">${record.epochs} епох, швидкість навчання ${record.learningRate}. У клітинці: середнє, під ним мін–макс. ${warm ? `Прогрів (${warm.images} зображень): ${fmt(warm.total)} ms, не входить у статистику.` : ''}</p>
    <div class="table-wrap"><table><tr><th>Зображень</th><th>Запусків</th><th>Режим</th>${cols.map(([, label]) => `<th>${label}</th>`).join('')}<th>Точність</th></tr>${rows.join('')}</table></div>`;

  const measured = record.sizes.filter((entry) => entry.runs.length);
  if (!measured.length) return;
  const point = (entry, key, scale = 1) => {
    const s = summary(entry.runs.map((r) => r[key] * scale));
    return { x: entry.runs[0].images, y: s.mean, min: s.min, max: s.max };
  };
  $('#chartTraining').innerHTML = lineChart({
    xLabel: 'Кількість зображень',
    yLabel: 'Час, s',
    series: [
      { name: 'Підготовка', color: '#2f6fdb', points: measured.map((e) => point(e, 'preparation', 0.001)) },
      { name: `Навчання (${record.epochs} епох)`, color: '#2c9a6a', points: measured.map((e) => point(e, 'training', 0.001)) },
      { name: 'Разом', color: '#1d2330', points: measured.map((e) => point(e, 'total', 0.001)) },
    ],
  });
  $('#chartPerImage').innerHTML = lineChart({
    xLabel: 'Кількість зображень',
    yLabel: 'Час на зображення, ms',
    series: [
      { name: 'Підготовка / зображення (стіна)', color: '#2f6fdb', points: measured.map((e) => {
        const s = summary(e.runs.map((r) => r.preparation / r.images));
        return { x: e.runs[0].images, y: s.mean, min: s.min, max: s.max };
      }) },
      { name: 'Завантаження / зображення', color: '#8a5cd6', points: measured.map((e) => point(e, 'loadPerImage')) },
      { name: 'Еталон і різниця / зображення', color: '#d9822b', points: measured.map((e) => point(e, 'differencePerImage')) },
    ],
  });
}

// ---------- Training parameters study ----------

const f1Of = (c) => {
  const pD = c.tp / Math.max(1, c.tp + c.fp), rD = c.tp / Math.max(1, c.tp + c.fn);
  const pC = c.tn / Math.max(1, c.tn + c.fn), rC = c.tn / Math.max(1, c.tn + c.fp);
  const f1D = pD + rD ? (2 * pD * rD) / (pD + rD) : 0, f1C = pC + rC ? (2 * pC * rC) / (pC + rC) : 0;
  return { f1Defective: f1D, f1Clean: f1C, macroF1: (f1D + f1C) / 2, precision: pD, recall: rD };
};

async function runParams() {
  const images = Number($('#paramImages').value);
  const epochsList = $('#paramEpochs').value.split(',').map((v) => Number(v.trim())).filter(Boolean);
  const rates = $('#paramRates').value.split(',').map((v) => Number(v.trim())).filter(Boolean);
  const testCount = Number($('#paramTest').value);
  const all = await datasetImages();
  const subset = pick(all, images);
  const used = new Set(subset.map((im) => im.path));
  const test = pick(all.filter((im) => !used.has(im.path)), testCount);
  const record = { started: new Date().toISOString(), images: subset.length, testCount: test.length, runs: [] };
  state.params = record;
  saveState();
  const total = epochsList.length * rates.length;
  for (const epochs of epochsList) {
    for (const learningRate of rates) {
      checkStop();
      const losses = [];
      const fresh = await trainWorker(subset, epochs, learningRate, (kind, value) => {
        setStatus(`Параметри: ${epochs} епох, швидкість ${learningRate}: ${kind === 'prepared' ? `підготовка ${value}` : `епоха ${value} / ${epochs}`}`, record.runs.length / total);
      });
      fresh.worker.terminate();
      const r = fresh.result;
      const confusion = r.stats.validation.confusion;
      record.runs.push({
        epochs, learningRate, mode: fresh.mode, accuracy: r.accuracy, ...f1Of(confusion), confusion,
        byShape: r.stats.validation.byShape, byGroup: r.stats.validation.byGroup,
        training: r.stats.training.time, preparation: r.stats.preparation.wall, total: r.stats.preparation.wall + r.elapsed,
        finalLoss: r.loss, losses: fresh.losses || [],
      });
      saveState();
      renderParams();
      log(`Параметри: ${epochs} епох, ${learningRate}: точність ${fmt(r.accuracy * 100, 2)} %, навчання ${fmt(r.stats.training.time / 1000, 2)} с.`);
    }
  }
  // Test set for the best configuration (highest macro F1, then shorter training).
  const best = [...record.runs].sort((a, b) => b.macroF1 - a.macroF1 || a.training - b.training)[0];
  setStatus(`Тестування найкращої конфігурації: ${best.epochs} епох, ${best.learningRate}…`);
  const fresh = await trainWorker(subset, best.epochs, best.learningRate);
  try {
    const confusion = { tp: 0, tn: 0, fp: 0, fn: 0 };
    for (let i = 0; i < test.length; i++) {
      checkStop();
      const im = test[i];
      const response = waitFor(fresh.worker, 'recognized');
      fresh.worker.postMessage({ type: 'recognize', url: fileUrl(im.path), width: 200, height: 200 });
      const data = await response;
      const predicted = data.classification === 'Defective', actual = im.imageClass === 'Defective';
      confusion[predicted ? (actual ? 'tp' : 'fp') : (actual ? 'fn' : 'tn')]++;
      if (i % 25 === 0) setStatus(`Тестова вибірка: ${i + 1} / ${test.length}`);
    }
    record.test = { epochs: best.epochs, learningRate: best.learningRate, count: test.length, confusion, accuracy: (confusion.tp + confusion.tn) / test.length, ...f1Of(confusion), training: fresh.result.stats.training.time };
  } finally {
    fresh.worker.terminate();
  }
  record.finished = new Date().toISOString();
  saveState();
  renderParams();
  log(`Тест: ${best.epochs} епох, ${best.learningRate}: точність ${fmt(record.test.accuracy * 100, 2)} %, Macro F1 ${fmt(record.test.macroF1 * 100, 2)} %.`);
}

function renderParams() {
  const record = state.params;
  if (!record) {
    $('#params').innerHTML = '<p class="hint">Ще не виконано.</p>';
    return;
  }
  const rows = record.runs.map((r) => `<tr><td>${r.epochs}</td><td>${r.learningRate}</td><td>${fmt(r.training / 1000, 2)}</td><td>${fmt(r.accuracy * 100, 2)}</td><td>${fmt(r.macroF1 * 100, 2)}</td><td>${fmt(r.f1Clean * 100, 2)}</td><td>${fmt(r.f1Defective * 100, 2)}</td><td>${fmt(r.finalLoss, 4)}</td></tr>`);
  const t = record.test;
  $('#params').innerHTML = `<p class="hint">${record.images} навчальних зображень (80/20), тестова вибірка ${record.test?.count ?? record.testCount ?? '–'} зображень, яких немає серед навчальних.</p>
    <div class="table-wrap"><table><tr><th>Епох</th><th>Швидкість</th><th>Навчання, с</th><th>Accuracy, %</th><th>Macro F1, %</th><th>F1 Clean, %</th><th>F1 Defective, %</th><th>Помилка</th></tr>${rows.join('')}</table></div>
    ${t ? `<p>Тест (${t.epochs} епох, ${t.learningRate}): Accuracy ${fmt(t.accuracy * 100, 2)} %, Macro F1 ${fmt(t.macroF1 * 100, 2)} %, TP ${t.confusion.tp}, TN ${t.confusion.tn}, FP ${t.confusion.fp}, FN ${t.confusion.fn}.</p>` : ''}`;
}

// Learning curves of one configuration: loss and accuracy on both parts every few epochs.
async function runCurves(epochs = 200, learningRate = 0.05, images = 1000, every = 5) {
  const all = await datasetImages();
  const subset = pick(all, images);
  const fresh = await trainWorker(subset, epochs, learningRate, (kind, value) => {
    setStatus(kind === 'prepared' ? `Криві навчання: підготовка ${value}` : `Криві навчання: епоха ${value} / ${epochs}`);
  }, every);
  fresh.worker.terminate();
  state.curves = { epochs, learningRate, images: subset.length, every, accuracy: fresh.result.accuracy, points: fresh.curves };
  saveState();
  log(`Криві навчання: ${fresh.curves.length} точок, точність ${fmt(fresh.result.accuracy * 100, 2)} %.`);
}

// ---------- Validation on real photos ----------

let validationImages = [];

async function runValidation() {
  const modelImages = Number($('#modelImages').value);
  const epochs = Number($('#modelEpochs').value);
  const learningRate = Number($('#learningRate').value);
  setStatus('Завантаження фото для валідації…', 0);
  const tests = await loadImages();
  const controls = await loadImages('images/validation.json');
  const labels = await (await fetch('images/validation.json', { cache: 'no-store' })).json();
  const expected = labels.expected || {};
  validationImages = [...tests, ...controls];
  const all = await datasetImages();
  const subset = pick(all, modelImages);
  log(`Валідація: навчання моделі (${subset.length} зображень, ${epochs} епох).`);
  const { worker, result, mode } = await trainWorker(subset, epochs, learningRate, (kind, value) => {
    setStatus(kind === 'prepared' ? `Підготовка: ${value} / ${subset.length}` : `Навчання моделі: епоха ${value} / ${epochs}`);
  });
  const record = {
    started: new Date().toISOString(), mode,
    model: { images: subset.length, epochs, learningRate, accuracy: result.accuracy, confusion: result.confusion || null },
    items: [],
  };
  try {
    for (let i = 0; i < validationImages.length; i++) {
      checkStop();
      const image = validationImages[i];
      const response = waitFor(worker, 'recognized');
      worker.postMessage({ type: 'recognize', url: image.url, width: image.width, height: image.height });
      const data = await response;
      record.items.push({
        file: image.file, title: image.title, source: image.source, width: image.width, height: image.height,
        expected: expected[image.title] || null,
        predicted: data.classification, score: data.score,
        regions: data.defects.map((d) => d.bounds),
      });
      setStatus(`Валідація: ${image.file}`, (i + 1) / validationImages.length);
    }
  } finally {
    worker.terminate();
  }
  state.validation = record;
  saveState();
  await renderValidation();
}

async function renderValidation() {
  const record = state.validation;
  if (!record) {
    $('#validation').innerHTML = '<p class="hint">Ще не виконано.</p>';
    return;
  }
  try {
    const labels = await (await fetch('images/validation.json', { cache: 'no-store' })).json();
    for (const item of record.items) item.expected = labels.expected?.[item.title] || null;
  } catch {}
  const labelled = record.items.filter((item) => item.expected);
  const count = (e, p) => labelled.filter((item) => item.expected === e && item.predicted === p).length;
  const tp = count('Defective', 'Defective'), tn = count('Clean', 'Clean');
  const fp = count('Clean', 'Defective'), fn = count('Defective', 'Clean');
  const accuracy = labelled.length ? (tp + tn) / labelled.length : NaN;
  const summaryHtml = `<p class="hint">Модель: ${record.model.images} синтетичних зображень, ${record.model.epochs} епох, режим ${record.mode}, точність на синтетичній валідації ${(record.model.accuracy * 100).toFixed(2)} %.</p>
    <div class="table-wrap"><table style="max-width:560px"><tr><th></th><th>Визначено Defective</th><th>Визначено Clean</th></tr>
    <tr><td class="l">Насправді Defective</td><td>TP = ${tp}</td><td>FN = ${fn}</td></tr>
    <tr><td class="l">Насправді Clean</td><td>FP = ${fp}</td><td>TN = ${tn}</td></tr></table></div>
    <p>Розмічено ${labelled.length} з ${record.items.length}; точність ${fmt(accuracy * 100, 1)} %.</p>`;
  const cards = record.items.map((item, i) => {
    const ok = item.expected ? (item.expected === item.predicted ? '<span style="color:#2c9a6a">правильно</span>' : '<span style="color:#c0392b">помилка</span>') : 'без розмітки';
    return `<figure class="vcard"><canvas data-v="${i}" width="320" height="220"></canvas>
      <figcaption><b>${i + 1}. ${escapeHtml(item.file)}</b><br>визначено: ${item.predicted} (${fmt(item.score, 3)}) · очікувано: ${item.expected || '–'} · ${ok}<br>ділянок: ${item.regions.length}</figcaption></figure>`;
  });
  $('#validation').innerHTML = summaryHtml + `<div class="vgrid">${cards.join('')}</div>`;
  const byFile = new Map(validationImages.map((image) => [image.file, image]));
  for (const canvas of document.querySelectorAll('canvas[data-v]')) {
    const item = record.items[Number(canvas.dataset.v)];
    const image = byFile.get(item.file);
    if (!image) continue;
    const bitmap = await createImageBitmap(await (await fetch(image.url)).blob());
    const scale = Math.min(canvas.width / item.width, canvas.height / item.height);
    const w = item.width * scale, h = item.height * scale;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const ox = (canvas.width - w) / 2, oy = (canvas.height - h) / 2;
    ctx.drawImage(bitmap, ox, oy, w, h);
    bitmap.close();
    ctx.strokeStyle = '#ff2d2d';
    ctx.lineWidth = 2;
    ctx.font = 'bold 12px sans-serif';
    ctx.fillStyle = '#ff2d2d';
    item.regions.forEach((b, k) => {
      ctx.strokeRect(ox + b.x * scale, oy + b.y * scale, b.width * scale, b.height * scale);
      ctx.fillText(String(k + 1), ox + b.x * scale + 3, oy + b.y * scale + 13);
    });
  }
}

// ---------- Charts (inline SVG) ----------

function niceTicks(max, count = 5) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw);
  const ticks = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(+v.toFixed(10));
  if (ticks[ticks.length - 1] < max) ticks.push(+(ticks[ticks.length - 1] + step).toFixed(10));
  return ticks;
}

const tickLabel = (v) => (Math.abs(v) >= 1000 ? v.toLocaleString('uk-UA') : String(+v.toFixed(2)));

function lineChart({ series, xLabel, yLabel }) {
  const W = 560, H = 340, L = 60, R = 16, T = 16, B = 78;
  const all = series.flatMap((s) => s.points);
  const xTicks = niceTicks(Math.max(...all.map((p) => p.x)));
  const yTicks = niceTicks(Math.max(...all.map((p) => p.max ?? p.y)));
  const xMax = xTicks[xTicks.length - 1], yMax = yTicks[yTicks.length - 1];
  const x = (v) => L + (v / xMax) * (W - L - R);
  const y = (v) => H - B - (v / yMax) * (H - T - B);
  let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img">`;
  for (const t of yTicks) svg += `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${tickLabel(t)}</text>`;
  for (const t of xTicks) svg += `<line class="axis" x1="${x(t)}" x2="${x(t)}" y1="${H - B}" y2="${H - B + 4}"/><text x="${x(t)}" y="${H - B + 16}" text-anchor="middle">${tickLabel(t)}</text>`;
  svg += `<line class="axis" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/><line class="axis" x1="${L}" x2="${L}" y1="${T}" y2="${H - B}"/>`;
  svg += `<text x="${(L + W - R) / 2}" y="${H - B + 34}" text-anchor="middle">${escapeHtml(xLabel)}</text>`;
  svg += `<text transform="translate(14 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">${escapeHtml(yLabel)}</text>`;
  for (const s of series) {
    const points = [...s.points].sort((a, b) => a.x - b.x);
    for (const p of points) {
      if (p.min !== undefined) svg += `<line x1="${x(p.x)}" x2="${x(p.x)}" y1="${y(p.min)}" y2="${y(p.max)}" stroke="${s.color}" stroke-width="1.5" opacity=".6"/>`;
    }
    svg += `<polyline fill="none" stroke="${s.color}" stroke-width="2" points="${points.map((p) => `${x(p.x)},${y(p.y)}`).join(' ')}"/>`;
    for (const p of points) svg += `<circle cx="${x(p.x)}" cy="${y(p.y)}" r="3.5" fill="${s.color}"><title>${escapeHtml(s.name)}: ${tickLabel(p.x)} → ${fmt(p.y, 2)}</title></circle>`;
  }
  series.forEach((s, i) => {
    const lx = L + (i % 2) * 250, ly = H - 20 + Math.floor(i / 2) * 16 - (series.length > 2 ? 8 : 0);
    svg += `<rect x="${lx}" y="${ly - 8}" width="12" height="3" fill="${s.color}"/><text x="${lx + 18}" y="${ly - 3}">${escapeHtml(s.name)}</text>`;
  });
  return svg + '</svg>';
}

function stackedBars({ categories, stages, yLabel }) {
  const W = 560, H = 340, L = 60, R = 16, T = 16, B = 78;
  const totals = categories.map((_, i) => stages.reduce((sum, s) => sum + s.values[i], 0));
  const yTicks = niceTicks(Math.max(...totals));
  const yMax = yTicks[yTicks.length - 1];
  const y = (v) => H - B - (v / yMax) * (H - T - B);
  const band = (W - L - R) / categories.length;
  const barWidth = Math.min(60, band * 0.6);
  let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img">`;
  for (const t of yTicks) svg += `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${tickLabel(t)}</text>`;
  svg += `<line class="axis" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>`;
  categories.forEach((category, i) => {
    const cx = L + band * i + band / 2;
    let base = 0;
    for (const stage of stages) {
      const value = stage.values[i];
      svg += `<rect x="${cx - barWidth / 2}" y="${y(base + value)}" width="${barWidth}" height="${Math.max(0, y(base) - y(base + value))}" fill="${stage.color}"><title>${escapeHtml(stage.label)}: ${fmt(value, 2)} ms</title></rect>`;
      base += value;
    }
    svg += `<text x="${cx}" y="${y(base) - 4}" text-anchor="middle">${fmt(base)}</text>`;
    svg += `<text x="${cx}" y="${H - B + 16}" text-anchor="middle">${escapeHtml(category)}</text>`;
  });
  svg += `<text transform="translate(14 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">${escapeHtml(yLabel)}</text>`;
  stages.forEach((s, i) => {
    const lx = L + (i % 2) * 250, ly = H - 28 + Math.floor(i / 2) * 16;
    svg += `<rect x="${lx}" y="${ly - 9}" width="10" height="10" fill="${s.color}"/><text x="${lx + 16}" y="${ly}">${escapeHtml(s.label)}</text>`;
  });
  return svg + '</svg>';
}

// ---------- Export ----------

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function recognitionCsv() {
  const lines = ['image,width,height,pixels,bytes,format,run,kind,load_ms,difference_ms,network_ms,localization_ms,total_ms,roundtrip_ms,class,score,regions'];
  for (const image of state.recognition?.images || []) {
    const rows = [...(image.cold ? [['cold', image.cold]] : []), ...image.warmup.map((r) => ['warmup', r]), ...image.runs.map((r) => ['run', r])];
    rows.forEach(([kind, r], i) => {
      lines.push([image.file, image.width, image.height, image.pixels, image.bytes, image.format, i + 1, kind,
        r.load, r.difference, r.network, r.localization, r.total, r.roundTrip, r.classification, r.score, r.regions]
        .map((v) => (typeof v === 'number' ? +v.toFixed(3) : `"${v}"`)).join(','));
    });
  }
  return lines.join('\n');
}

function trainingCsv() {
  const keys = ['images', 'mode', 'preparation', 'loadPerImage', 'differencePerImage', 'features', 'training', 'epochs', 'perEpoch', 'trainingImages', 'validation', 'total', 'pageTime', 'accuracy'];
  const lines = ['kind,run,' + keys.join(',')];
  for (const entry of state.training?.sizes || []) {
    const rows = [...entry.warmup.map((r) => ['warmup', r]), ...entry.runs.map((r) => ['run', r])];
    rows.forEach(([kind, r], i) => lines.push([kind, i + 1, ...keys.map((k) => (typeof r[k] === 'number' ? +r[k].toFixed(3) : r[k]))].join(',')));
  }
  return lines.join('\n');
}

// ---------- Wiring ----------

function renderAll() {
  renderEnvironment();
  renderImages();
  renderRecognition();
  renderTraining();
  renderValidation();
  renderParams();
}

async function run(task) {
  if (running) return;
  running = true;
  stopRequested = false;
  for (const button of document.querySelectorAll('.actions button')) button.disabled = button.id !== 'stop';
  try {
    await collectEnvironment();
    renderEnvironment();
    await task();
    setStatus('Готово.', 1);
    log('Бенчмарк завершено.');
  } catch (error) {
    console.error(error);
    setStatus(`Помилка: ${error.message}`);
    log(`Помилка: ${error.message}`);
  } finally {
    running = false;
    for (const button of document.querySelectorAll('.actions button')) button.disabled = button.id === 'stop';
    window.benchmarkDone = true;
  }
}

$('#runAll').onclick = () => run(async () => { await runRecognition(); await runTraining(); });
$('#runRecognition').onclick = () => run(runRecognition);
$('#runTraining').onclick = () => run(runTraining);
$('#runValidation').onclick = () => run(runValidation);
$('#runParams').onclick = () => run(runParams);
$('#stop').onclick = () => { stopRequested = true; setStatus('Зупинка після поточного запуску…'); };
$('#exportJson').onclick = () => download('benchmark-results.json', JSON.stringify(state, null, 2), 'application/json');
$('#exportRecognitionCsv').onclick = () => download('benchmark-recognition.csv', recognitionCsv(), 'text/csv');
$('#exportTrainingCsv').onclick = () => download('benchmark-training.csv', trainingCsv(), 'text/csv');
$('#clear').onclick = () => {
  if (running) return;
  state.recognition = null;
  state.training = null;
  saveState();
  renderAll();
  log('Результати очищено.');
};

// For automation: window.benchmark.state, window.benchmark.run('all' | 'recognition' | 'training').
window.benchmark = {
  get state() { return state; },
  validate: () => run(runValidation),
  params: () => run(runParams),
  curves: (...a) => run(() => runCurves(...a)),
  run: (kind) => run(kind === 'recognition' ? runRecognition : kind === 'training' ? runTraining : async () => { await runRecognition(); await runTraining(); }),
  recognitionCsv, trainingCsv,
};

(async () => {
  renderAll();
  try {
    images = await loadImages();
    renderImages();
  } catch (error) {
    log(error.message);
  }
  if (!state.environment?.collected) {
    await collectEnvironment();
    renderEnvironment();
  }
})();
