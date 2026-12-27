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
const debug = () => page.evaluate(() => window.__hookDebug());

// Put the player next to the enemy and neutralize incoming damage for the test.
await page.evaluate(() => {
  const s = window.__hookScene;
  s.players[0].x = 640;
  s.players[0].y = 450;
  s.players[0].invuln = 999;
  s.enemy.x = 700;
  s.enemy.y = 450;
  s.enemy.state = "free";
  s.enemy.vx = 0;
  s.enemy.vy = 0;
});
const beforeMelee = await debug();
const enemyScreen = await toScreen(700, 450);
const pointerTarget = await toScreen(700, 450);
await page.mouse.move(pointerTarget.x, pointerTarget.y);
await page.mouse.click(enemyScreen.x, enemyScreen.y, { button: "right" });
await page.waitForTimeout(120);
const afterFirstMelee = await debug();
await page.screenshot({ path: path.resolve("shots/07-melee.png") });

// The first hit knocks it away. Wait out the swing cooldown, put it back at one HP, then finish it with the melee.
await page.waitForTimeout(500);
await page.evaluate(() => {
  const s = window.__hookScene;
  s.enemy.hp = 1;
  s.enemy.state = "free";
  s.enemy.vx = 0;
  s.enemy.vy = 0;
  s.enemy.x = 700;
  s.enemy.y = 450;
  s.enemy.impactCooldown = 0;
  s.players[0].meleeCooldown = 0;
});
await page.mouse.move(pointerTarget.x, pointerTarget.y);
await page.mouse.click(enemyScreen.x, enemyScreen.y, { button: "right" });
await page.waitForTimeout(200);
const afterMeleeKill = await debug();

// Wall slam: wait for the respawn, then test the two speed thresholds.
await page.waitForFunction(() => window.__hookDebug().enemy.alive, null, { timeout: 4000 });
await page.evaluate(() => {
  const s = window.__hookScene;
  s.enemy.x = 1150;
  s.enemy.y = 400;
  s.enemy.state = "thrown";
  s.enemy.vx = 800;
  s.enemy.vy = 0;
  s.enemy.throwTimer = 2;
  s.enemy.hp = 2;
  s.enemy.impactCooldown = 0;
});
await page.waitForTimeout(450);
const afterWallDamage = await debug();
await page.evaluate(() => {
  const s = window.__hookScene;
  s.enemy.x = 1150;
  s.enemy.y = 400;
  s.enemy.state = "thrown";
  s.enemy.vx = 800;
  s.enemy.vy = 0;
  s.enemy.throwTimer = 2;
  s.enemy.hp = 1;
  s.enemy.impactCooldown = 0;
});
await page.waitForTimeout(450);
const afterSlowWall = await debug();
await page.evaluate(() => {
  const s = window.__hookScene;
  s.enemy.x = 1120;
  s.enemy.y = 400;
  s.enemy.state = "thrown";
  s.enemy.vx = 1200;
  s.enemy.vy = 0;
  s.enemy.throwTimer = 2;
  s.enemy.hp = 1;
  s.enemy.impactCooldown = 0;
});
await page.waitForTimeout(450);
const afterWallKill = await debug();
await page.screenshot({ path: path.resolve("shots/08-wall-kill.png") });

console.log(JSON.stringify({
  beforeMelee: { enemy: beforeMelee.enemy },
  afterFirstMelee: { enemy: afterFirstMelee.enemy, score: afterFirstMelee.score },
  afterMeleeKill: { enemy: afterMeleeKill.enemy, score: afterMeleeKill.score, rating: afterMeleeKill.rating },
  afterWallDamage: { enemy: afterWallDamage.enemy, score: afterWallDamage.score },
  afterSlowWall: { enemy: afterSlowWall.enemy, score: afterSlowWall.score },
  afterWallKill: { enemy: afterWallKill.enemy, score: afterWallKill.score, rating: afterWallKill.rating },
}, null, 2));
await browser.close();
