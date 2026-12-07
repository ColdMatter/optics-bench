// Smoke test of the built single-file app: node e2e/smoke.mjs (after npm run build).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const pageUrl = pathToFileURL(join(here, '..', 'dist', 'index.html')).href;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
// Playwright can't drive the native save dialog, so this stands in for it and keeps what was written.
await context.addInitScript(() => {
  window.showSaveFilePicker = async (options) => {
    window.__savePicker = { suggestedName: options.suggestedName };
    return {
      name: 'picked.json',
      createWritable: async () => ({
        write: async (text) => (window.__savePicker.text = text),
        close: async () => {},
      }),
    };
  };
});
const page = await context.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

const step = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}`);
    await browser.close();
    throw e;
  }
};

const tableRows = () =>
  page.$$eval('table.elements tbody tr', (rows) =>
    rows.map((tr) => {
      const inputs = [...tr.querySelectorAll('input')].map((i) => i.value);
      return [tr.querySelector('td.type')?.textContent, ...inputs, tr.querySelector('td.part')?.textContent ?? ''].join(' | ');
    }),
  );
const zInput = async (label) => {
  const index = await page.$$eval(
    'table.elements tbody tr',
    (rows, wanted) => rows.findIndex((tr) => tr.querySelector('input')?.value === wanted),
    label,
  );
  assert.ok(index >= 0, `no row labelled ${label}`);
  return page.locator('table.elements tbody tr').nth(index).locator('input').nth(1);
};
const zOf = async (label) => Number(await (await zInput(label)).inputValue());

await page.goto(pageUrl);
await page.evaluate(() => localStorage.clear());
await page.reload();
const canvas = page.locator('canvas.bench-canvas');
await canvas.waitFor();
await page.waitForTimeout(200);

/** How many of the bench's pixels differ from its top-left one: a blank bench has none. */
const drawnPixels = () =>
  canvas.evaluate((c) => {
    const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    let differing = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) differing++;
    }
    return differing;
  });

await step('bench is drawn', async () => {
  const drawn = await drawnPixels();
  assert.ok(drawn > 1000, `only ${drawn} pixels differ from the background`);
});

await step('readouts show a focal shift', async () => {
  assert.match(await page.locator('section.readouts table.readout-table').first().innerText(), /Focal shift/);
});

// The view's mm-to-pixel mapping, read back from the hover tooltip at two points.
const box = await canvas.boundingBox();
const worldAt = async (px, py) => {
  await page.mouse.move(box.x + px, box.y + py);
  const text = await page.locator('.bench-tooltip .pos').innerText();
  const [, z, y] = text.match(/z (-?[\d.]+) mm\s+y (-?[\d.]+) mm/);
  return [Number(z), Number(y)];
};
const [z1, y1] = await worldAt(100, 100);
const [z2, y2] = await worldAt(box.width - 100, box.height - 100);
const toPx = (z, y) => [100 + ((z - z1) / (z2 - z1)) * (box.width - 200), 100 + ((y - y1) / (y2 - y1)) * (box.height - 200)];

await step('dragging the first achromat moves it, and Ctrl+Z puts it back', async () => {
  const startZ = await zOf('L3');
  const [px, py] = toPx(startZ + 2, 0);
  await page.mouse.move(box.x + px, box.y + py);
  await page.mouse.down();
  for (let dx = 10; dx <= 60; dx += 10) await page.mouse.move(box.x + px + dx, box.y + py);
  await page.mouse.up();
  await page.waitForTimeout(100);
  const draggedZ = await zOf('L3');
  assert.ok(draggedZ > startZ, `L3 z went from ${startZ} to ${draggedZ}`);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(100);
  assert.equal(await zOf('L3'), startZ);
});

await step('Ctrl+Alt-click selects two elements; dragging one moves both, and one Ctrl+Z puts both back', async () => {
  const selectedRows = () => page.$$eval('table.elements tbody tr.selected', (rows) => rows.map((tr) => tr.querySelector('input')?.value));
  const at = (z) => toPx(z, 0).map((v, i) => v + (i === 0 ? box.x : box.y));
  const [l1, l2] = [await zOf('L1'), await zOf('L2')];
  await page.mouse.click(...at(l1));
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.mouse.click(...at(l2));
  await page.keyboard.up('Alt');
  await page.keyboard.up('Control');
  await page.waitForTimeout(100);
  assert.deepEqual((await selectedRows()).sort(), ['L1', 'L2']);
  const [px, py] = at(l2);
  await page.mouse.move(px, py);
  await page.mouse.down();
  for (let dx = 10; dx <= 60; dx += 10) await page.mouse.move(px + dx, py);
  await page.mouse.up();
  await page.waitForTimeout(100);
  const [m1, m2] = [await zOf('L1'), await zOf('L2')];
  assert.ok(m2 > l2, `L2 z went from ${l2} to ${m2}`);
  assert.ok(Math.abs(m1 - l1 - (m2 - l2)) < 1e-6, `L1 moved ${m1 - l1}, L2 moved ${m2 - l2}`);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(100);
  assert.deepEqual([await zOf('L1'), await zOf('L2')], [l1, l2]);
  // A plain click on one of the group selects just it.
  await page.mouse.click(...at(l1));
  await page.waitForTimeout(100);
  assert.deepEqual(await selectedRows(), ['L1']);
});

await step('Shift-click measures between two elements; the arrow follows a drag and Delete removes it', async () => {
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('optics-sim/setup/v1')));
  const gapOf = (label) =>
    page.$$eval('table.elements tbody tr', (rows, wanted) => rows.find((tr) => tr.querySelector('input')?.value === wanted)?.querySelector('td.gap')?.textContent, label);
  assert.equal(await gapOf('L2'), '150');
  const at = (z) => toPx(z, 0).map((v, i) => v + (i === 0 ? box.x : box.y));
  await page.mouse.click(...at(-250));
  await page.keyboard.down('Shift');
  await page.mouse.click(...at(-100));
  await page.keyboard.up('Shift');
  await page.waitForTimeout(100);
  let setup = await saved();
  assert.equal(setup.measurements?.length, 1, 'no measurement was added');
  const byId = new Map(setup.optics.map((o) => [o.id, o.label]));
  const [m] = setup.measurements;
  assert.deepEqual([byId.get(m.a), byId.get(m.b)], ['L1', 'L2']);

  const [lx, ly] = at(-100);
  await page.mouse.move(lx, ly);
  await page.mouse.down();
  for (let dx = 10; dx <= 40; dx += 10) await page.mouse.move(lx + dx, ly);
  await page.mouse.up();
  await page.waitForTimeout(100);
  setup = await saved();
  assert.equal(setup.measurements?.length, 1);
  assert.ok(Number(await gapOf('L2')) > 150, 'L2 did not move');

  // The label sits centred above the first lane's line (draw.ts: MEASURE_TOP_PX 44, label 15 px tall, 2 px above).
  const l2 = setup.optics.find((o) => o.label === 'L2');
  const midX = (toPx(-250, 0)[0] + toPx(l2.z, 0)[0]) / 2;
  await page.mouse.click(box.x + midX, box.y + 35);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(100);
  setup = await saved();
  assert.equal(setup.measurements, undefined, 'the measurement was not removed');
  assert.equal(setup.optics.length, 5, 'Delete removed an element');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
  await page.waitForTimeout(100);
  setup = await saved();
  assert.equal(setup.measurements, undefined);
  assert.equal(setup.optics.find((o) => o.label === 'L2').z, -100);
});

await step('a saved setup opens again after a reload', async () => {
  const z = await zInput('L4');
  await z.fill('150');
  await z.press('Enter');
  await page.waitForTimeout(100);
  const saved = await tableRows();
  await page.getByRole('button', { name: 'Save…' }).click();
  await page.waitForFunction(() => window.__savePicker?.text);
  const picked = await page.evaluate(() => window.__savePicker);
  assert.equal(picked.suggestedName, 'optics-setup.json');
  const file = join(mkdtempSync(join(tmpdir(), 'optics-sim-')), 'setup.json');
  writeFileSync(file, picked.text);

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await canvas.waitFor();
  assert.notDeepEqual(await tableRows(), saved, 'the reload should start from the default setup');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open…' }).click()]);
  await chooser.setFiles(file);
  await page.waitForTimeout(200);
  assert.deepEqual(await tableRows(), saved);
});

await step('without a native save dialog, Save asks for a name and downloads', async () => {
  await page.evaluate(() => (window.showSaveFilePicker = undefined));
  await page.getByRole('button', { name: 'Save…' }).click();
  const name = page.getByRole('textbox', { name: 'File name' });
  assert.equal(await name.inputValue(), 'setup.json', 'Save should suggest the file last opened');
  await name.fill('my bench');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
  assert.equal(download.suggestedFilename(), 'my bench.json');
});

await step('the Examples menu opens a bundled example', async () => {
  await page.getByRole('button', { name: 'Examples' }).click();
  await page.getByRole('menuitem', { name: '7. Off-axis 4f relay' }).click();
  await page.waitForTimeout(100);
  const labels = (await tableRows()).map((row) => row.split(' | ')[1]);
  assert.deepEqual(labels, ['Object', 'L1', 'L2', 'Image']);
});

await step('the two-plane example draws in every View, and saves as version 3', async () => {
  await page.getByRole('button', { name: 'Examples' }).click();
  await page.getByRole('menuitem', { name: '17. Elliptical beam made round by cylindrical lenses' }).click();
  await page.waitForTimeout(100);
  const rays = page.getByRole('button', { name: 'Rays', exact: true });
  for (const name of ['Top · x', 'Stacked', 'Split', 'Side · y']) {
    const button = page.getByRole('button', { name, exact: true });
    await button.click();
    await page.waitForTimeout(100);
    assert.equal(await button.getAttribute('aria-pressed'), 'true', `${name} should be the View`);
    const drawn = await drawnPixels();
    assert.ok(drawn > 1000, `${name}: only ${drawn} pixels differ from the background`);
    assert.equal(await rays.isDisabled(), name === 'Split', `Rays should be disabled in Split only (${name})`);
    assert.deepEqual(errors, [], `${name}: console errors`);
  }
  await page.getByRole('button', { name: 'Save…' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
  assert.equal(JSON.parse(readFileSync(await download.path(), 'utf8')).version, 3);
});

await step('no console errors', async () => {
  assert.deepEqual(errors, []);
});

await page.screenshot({ path: join(here, 'screenshot.png') });
await browser.close();
