// Headless check + screenshot. Drives the cached Chrome-for-Testing through
// playwright-core (there is no global playwright CLI on this machine).
//
//   node tools/shoot.mjs <url> <out.png>

import { chromium } from '/Users/me-mbp/Code/sen/portfolio/repos/slitherlink/node_modules/playwright-core/index.mjs';

const url = process.argv[2];
const out = process.argv[3];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1150 } });

const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(url, { waitUntil: 'networkidle' });

const cells = await page.locator('.cell').count();
console.log(`cells=${cells}`);

// Solving must reach the win state with nothing red.
await page.selectOption('#size', '8');
await page.click('#solve');
await page.waitForTimeout(400);
const status = await page.locator('#status').textContent();
const bad = await page.locator('.cell.broken').count();
const solved = await page.locator('#board.solved').count();
const segments = await page.locator('line.path').count();
console.log(`after solve: status="${status}" bad=${bad} solvedClass=${solved} pathSegments=${segments}`);

// Hints must move the board forward, one proved cell at a time.
await page.reload({ waitUntil: 'networkidle' });
await page.selectOption('#size', '8');
await page.selectOption('#rules', 'edge');
let proved = 0;
for (let i = 0; i < 200; i++) {
  await page.click('#hint');
  const s = await page.locator('#status').textContent();
  if (s.includes('Nothing')) break;
  if (s.includes('proves')) proved++;
  if (s.includes('Solved')) break;
}
console.log(`hints that proved something: ${proved}`);
console.log(`after hinting: ${await page.locator('#status').textContent()}`);

// The live ladder note must actually render.
const noteRows = await page.locator('#colournote tr').count();
console.log(`ladder note rows: ${noteRows}`);

// Typing must accumulate digits into a two-digit number.
await page.reload({ waitUntil: 'networkidle' });
await page.selectOption('#size', '8');
await page.waitForTimeout(150);
const open = await page.locator('.cell:not(.fixed)').first();
await open.click();
await page.keyboard.press('1');
await page.keyboard.press('2');
const typed = await page.locator('text=12').count();
console.log(`typed a two-digit number: ${typed > 0}`);

// Shoot a board part-way through, not the answer.
await page.reload({ waitUntil: 'networkidle' });
await page.selectOption('#size', '8');
await page.selectOption('#rules', 'edge');
for (let i = 0; i < 34; i++) {
  await page.click('#hint');
  const s = await page.locator('#status').textContent();
  if (s.includes('Solved') || s.includes('Nothing')) break;
}
await page.waitForTimeout(250);
await page.screenshot({ path: out, fullPage: false });
console.log(`shot -> ${out}`);

if (errors.length) {
  console.error('CONSOLE/PAGE ERRORS:');
  for (const e of errors) console.error('  ' + e);
  process.exit(1);
}
console.log('no console errors');
await browser.close();
