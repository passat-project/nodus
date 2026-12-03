/**
 * Снимки превью плашки «Скрыть все»: каждая секция index.html — отдельный PNG.
 * Запуск: node hide-all/render.mjs
 */
import { chromium } from 'file:///D:/katyacoder/nodus/tests/e2e/node_modules/@playwright/test/index.mjs';
import { pathToFileURL } from 'node:url';
import { mkdirSync } from 'node:fs';

const dir = 'D:/katyacoder/nodus/hide-all';
const shots = [
  ['v-now', '00-seychas.png'],
  ['v-a', '01-a-kapsula.png'],
  ['v-b', '02-b-shapka.png'],
  ['v-c', '03-c-kruzhok.png'],
  ['v-d', '04-d-polirovka.png'],
];

const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({
  viewport: { width: 1500, height: 1200 },
  deviceScaleFactor: 2,
});
await page.goto(pathToFileURL(`${dir}/index.html`).href);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(250);

mkdirSync(dir, { recursive: true });
for (const [id, name] of shots) {
  const section = page.locator(`#${id}`);
  await section.scrollIntoViewIfNeeded();
  await section.screenshot({ path: `${dir}/${name}`, animations: 'disabled' });
  console.log('saved', name);
}
await browser.close();
