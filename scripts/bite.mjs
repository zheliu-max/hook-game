import { chromium } from "playwright-core";
import path from "node:path";

const browser = await chromium.launch({
  executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  headless: true,
  args: ["--use-angle=swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(process.env.GAME_URL ?? "http://127.0.0.1:3000/?solo=1", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => typeof window.__hookDebug === "function");
await page.waitForTimeout(400);

const box = await page.locator("canvas").boundingBox();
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
const initial = await page.evaluate(() => window.__hookDebug());
const enemyScreen = await toScreen(initial.enemy.x, initial.enemy.y);

await page.mouse.move(enemyScreen.x, enemyScreen.y);
await page.mouse.down();
await page.waitForFunction(() => window.__hookDebug().hookState === "attached", null, { timeout: 4000 });
await page.waitForFunction(() => window.__hookDebug().enemyBiteWindup > 0, null, { timeout: 4000 });
await page.evaluate(() => { window.__hookScene.paused = true; });
await page.screenshot({ path: path.resolve("shots/09-bite-warning.png") });
await page.evaluate(() => { window.__hookScene.paused = false; });
await page.waitForFunction(() => window.__hookDebug().hp < 3, null, { timeout: 4000 });
const bitten = await page.evaluate(() => window.__hookDebug());
await page.screenshot({ path: path.resolve("shots/09-bite.png") });
await page.mouse.up();

console.log(JSON.stringify({
  bitten: {
    hp: bitten.hp,
    hookState: bitten.hookState,
    player: bitten.player,
    enemy: bitten.enemy,
    hitsTaken: bitten.hitsTaken,
  },
}, null, 2));
await browser.close();
