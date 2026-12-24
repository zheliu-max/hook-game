import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL = process.env.GAME_URL ?? "http://127.0.0.1:3000/?solo=1";
const outDir = path.resolve("shots");
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ["--use-angle=swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("response", (res) => {
  if (res.status() >= 400) errors.push(`http ${res.status()}: ${res.url()}`);
});

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await page.waitForTimeout(600);

const debug = async () => page.evaluate(() => window.__hookDebug());
const state0 = await debug();
const box = await page.locator("canvas").boundingBox();
if (!box) throw new Error("canvas not found");
await page.screenshot({ path: path.join(outDir, "01-initial.png") });

const toScreen = async (x, y) => {
  const p = await page.evaluate(
    ([worldX, worldY]) => window.__hookScene.projectWorld(worldX, worldY),
    [x, y],
  );
  return {
    x: box.x + (p.x / 1280) * box.width,
    y: box.y + (p.y / 720) * box.height,
  };
};

// Move a bit to make sure keyboard input is wired.
await page.keyboard.down("d");
await page.waitForTimeout(250);
await page.keyboard.up("d");
await page.waitForTimeout(100);
const state1 = await debug();

// Aim at the enemy, press and hold the hook.
const enemy = state1.enemy;
const enemyScreen = await toScreen(enemy.x, enemy.y);
await page.mouse.move(enemyScreen.x, enemyScreen.y);
await page.mouse.down();
await page.waitForFunction(() => window.__hookDebug().hookState === "attached", null, { timeout: 4000 });
await page.waitForTimeout(100);
const state2 = await debug();
await page.screenshot({ path: path.join(outDir, "02-hooked.png") });

// Release before the enemy can bite: aim at the recycler, then let go.
const hazardScreen = await toScreen(1110, 200);
await page.mouse.move(hazardScreen.x, hazardScreen.y, { steps: 8 });
await page.waitForTimeout(80);
await page.mouse.up();
await page.waitForTimeout(1600);
const state3 = await debug();
await page.screenshot({ path: path.join(outDir, "03-after-throw.png") });

// Restart.
await page.keyboard.down("r");
await page.waitForTimeout(120);
await page.keyboard.up("r");
await page.waitForTimeout(200);
const state4 = await debug();

const summary = {
  hasCanvas: true,
  initial: state0,
  afterMove: state1,
  afterHook: state2,
  afterThrow: state3,
  afterRestart: state4,
  errors,
};
fs.writeFileSync(path.join(outDir, "smoke.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));

await browser.close();
