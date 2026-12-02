// Regenerates the README's pictures in images/ from the built app: npm run readme-images.
// Opens example setups in Playwright's Chromium, screenshots the whole app once, and saves the
// bench of the others through Export image ▸ SVG, as a user would.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.argv[2] ?? join(root, 'images');
const pageUrl = pathToFileURL(join(root, 'dist', 'index.html')).href;

// The app screenshot, then one SVG of the bench per entry.
const screenshot = { setup: 'examples/tweezer-imaging/caf-606nm-camera-at-rb-focus.json', out: 'app.png', select: 'Iris' };
const benches = [
  { setup: 'examples/basics/07-off-axis-4f-relay.json', out: 'off-axis-relay.svg' },
  { setup: 'examples/basics/04-plano-convex-orientation.json', out: 'plano-convex.svg' },
  { setup: 'examples/basics/11-slm-blaze.json', out: 'slm-blaze.svg' },
  { setup: 'examples/basics/13-slm-pitch-limit.json', out: 'slm-pitch-limit.svg' },
];

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1400, height: 900 },
  deviceScaleFactor: 2,
  colorScheme: 'light',
  acceptDownloads: true,
});
// Without the native save dialog the app asks for a name and downloads, which Playwright can catch.
await context.addInitScript(() => (window.showSaveFilePicker = undefined));
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(pageUrl);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.locator('canvas.bench-canvas').waitFor();

const open = async ({ setup, rays = true, gaussian = true }) => {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open…' }).click()]);
  await chooser.setFiles(join(root, setup));
  await page.waitForTimeout(200);
  for (const [name, want] of [['Rays', rays], ['Gaussian', gaussian]]) {
    const toggle = page.locator('header button', { hasText: new RegExp(`^${name}$`) });
    const on = (await toggle.getAttribute('aria-pressed')) === 'true';
    if (on !== want) await toggle.click();
  }
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await page.waitForTimeout(200);
};

await open(screenshot);
if (screenshot.select) {
  const row = await page.$$eval('table.elements tbody tr', (rows, label) => rows.findIndex((tr) => tr.querySelector('input')?.value === label), screenshot.select);
  await page.locator('table.elements tbody tr').nth(row).locator('td.type').click();
  await page.waitForTimeout(100);
}
await page.screenshot({ path: join(outDir, screenshot.out) });
console.log(`wrote ${screenshot.out}`);

for (const bench of benches) {
  await open(bench);
  await page.getByRole('button', { name: 'Export image' }).click();
  await page.getByRole('menuitem', { name: 'SVG (vector)…' }).click();
  await page.getByRole('textbox', { name: 'File name' }).fill(bench.out);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
  await download.saveAs(join(outDir, bench.out));
  console.log(`wrote ${bench.out}`);
}

await browser.close();
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
