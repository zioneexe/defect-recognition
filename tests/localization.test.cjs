const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// localization.js is a worker script that reads GRID from processing.js.
const context = vm.createContext({ GRID: 20 });
vm.runInContext(
  fs.readFileSync('public/engine/localization.js', 'utf8') + ';this.localize = localize;',
  context,
);
// Copied out of the VM so deepEqual compares plain objects.
const localize = (...args) => JSON.parse(JSON.stringify(context.localize(...args)));
const GRID = 20;
const empty = () => Array(GRID * GRID).fill(0);
const at = (row, col) => row * GRID + col;
const none = () => 0;

test('a clean grid and cells below the 0.008 threshold give no regions', () => {
  assert.deepEqual(localize(empty(), none, 0.9, 400, 400), []);
  const weak = empty();
  weak[at(5, 5)] = 0.0079;
  weak[at(6, 6)] = -0.0079;
  assert.equal(localize(weak, none, 0.9, 400, 400).length, 0);
});

test('the threshold itself counts, for bright and dark cells alike', () => {
  const grid = empty();
  grid[at(2, 2)] = 0.008;
  grid[at(15, 15)] = -0.008;
  assert.equal(localize(grid, none, 0.9, 400, 400).length, 2);
});

test('diagonal neighbours join one region, separated cells form two', () => {
  const grid = empty();
  grid[at(4, 4)] = grid[at(5, 5)] = 0.05;
  grid[at(12, 12)] = 0.05;
  const regions = localize(grid, none, 0.9, 400, 400);
  assert.equal(regions.length, 2);
  assert.deepEqual(regions.map((r) => r.cells.length).sort(), [1, 2]);
  assert.deepEqual(
    regions.map((r) => r.index),
    [1, 2],
  );
});

test('corner and edge cells map to boxes inside the original image', () => {
  const grid = empty();
  grid[at(0, 0)] = 0.1;
  grid[at(19, 19)] = 0.1;
  const regions = localize(grid, none, 0.9, 333, 177);
  const boxes = regions.map((r) => r.bounds).sort((a, b) => a.x - b.x);
  assert.deepEqual(boxes[0], { x: 0, y: 0, width: 17, height: 9 });
  const last = boxes[1];
  assert.equal(last.x + last.width, 333);
  assert.equal(last.y + last.height, 177);
});

test('regions are ranked by how much clearing them lowers the defective score', () => {
  const grid = empty();
  grid[at(3, 3)] = 0.5; // stronger difference
  grid[at(10, 10)] = 0.02; // but the network relies on this one
  const predict = (g) => (g[at(10, 10)] ? 0.95 : 0.3);
  const [first, second] = localize(grid, predict, 0.95, 200, 200);
  assert.ok(first.cells.includes(at(10, 10)));
  assert.ok(Math.abs(first.contribution - 0.65) < 1e-9);
  assert.equal(second.contribution, 0);
});

test('missing image dimensions give no regions instead of invalid boxes', () => {
  const grid = empty();
  grid[at(5, 5)] = 0.1;
  assert.equal(localize(grid, none, 0.9, 0, 0).length, 0);
  assert.equal(localize(grid, none, 0.9, undefined, 100).length, 0);
});
