import { chromium } from "playwright-core";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const launchArgs = [
  "--use-angle=swiftshader",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-features=CalculateNativeWinOcclusion",
];
const hostBrowser = await chromium.launch({ executablePath: EDGE, headless: true, args: launchArgs });
const guestBrowser = await chromium.launch({ executablePath: EDGE, headless: true, args: launchArgs });
const host = await (await hostBrowser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
const guest = await (await guestBrowser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
const errors = [];
for (const [name, page] of [["host", host], ["guest", guest]]) {
  page.on("pageerror", (error) => errors.push(`${name} pageerror: ${error.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`${name} console: ${msg.text()}`);
  });
}

await host.goto(`${BASE}/?online=1`, { waitUntil: "domcontentloaded" });
await host.waitForFunction(() => document.querySelector("#lobbyStatus")?.textContent?.includes("已连接"), null, { timeout: 20000 });
await host.click("#createBtn");
await host.waitForFunction(() => document.querySelector("#roomCode")?.textContent !== "-----", null, { timeout: 20000 });
const code = (await host.locator("#roomCode").innerText()).trim();
await guest.goto(`${BASE}/?room=${encodeURIComponent(code)}`, { waitUntil: "domcontentloaded" });
await guest.waitForFunction(
  () => {
    const panel = document.querySelector("#roomPanel");
    return (panel && !panel.hidden) || document.querySelector("#lobbyStatus")?.textContent?.includes("已加入");
  },
  null,
  { timeout: 20000 },
);
await host.waitForFunction(() => !document.querySelector("#startBtn")?.disabled, null, { timeout: 20000 });
await host.click("#startBtn");
await host.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await guest.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await host.waitForTimeout(400);

const debug = (page) => page.evaluate(() => window.__hookDebug());

await host.evaluate(() => {
  const s = window.__hookScene;
  s.players[0].x = 1000;
  s.players[0].y = 600;
  s.players[0].invuln = 999;
  s.players[1].x = 300;
  s.players[1].y = 560;
  s.players[1].invuln = 999;
  s.enemy.x = 660;
  s.enemy.y = 450;
  s.enemy.state = "free";
  s.enemy.alive = true;
  s.enemy.hp = 2;
  s.enemy.vx = 0;
  s.enemy.vy = 0;
});
await guest.evaluate(() => {
  const s = window.__hookScene;
  s.players[1].x = 600;
  s.players[1].y = 450;
  s.players[1].invuln = 999;
});
await host.waitForTimeout(500);

const guestEnemy = (await debug(guest)).enemy;
const guestBox = await guest.locator("canvas").boundingBox();
const point = await guest.evaluate(
  ([x, y]) => window.__hookScene.projectWorld(x, y),
  [guestEnemy.x, guestEnemy.y],
);
const enemyScreen = {
  x: guestBox.x + (point.x / 1280) * guestBox.width,
  y: guestBox.y + (point.y / 720) * guestBox.height,
};
await guest.bringToFront();
await guest.mouse.move(enemyScreen.x, enemyScreen.y);
await guest.mouse.click(enemyScreen.x, enemyScreen.y, { button: "right" });
const immediateLocal = await guest.evaluate(() => {
  const p = window.__hookScene.players[1];
  return { meleeAnim: p.meleeAnim, meleeCooldown: p.meleeCooldown, meleeAngle: p.meleeAngle };
});
await host.waitForFunction(() => window.__hookDebug().enemy.hp < 2, null, { timeout: 5000 });
await guest.waitForFunction(() => window.__hookDebug().enemy.hp < 2, null, { timeout: 5000 });
await host.waitForTimeout(300);
const hostAfter = await debug(host);
const guestAfter = await debug(guest);
const guestFloatingTexts = await guest.evaluate(() =>
  window.__hookScene.children.list
    .filter((child) => child.type === "Text")
    .map((child) => child.text),
);

console.log(JSON.stringify({
  immediateLocal,
  hostEnemyHp: hostAfter.enemy.hp,
  guestEnemyHp: guestAfter.enemy.hp,
  guestFloatingTexts,
  errors,
}, null, 2));
await hostBrowser.close();
await guestBrowser.close();
