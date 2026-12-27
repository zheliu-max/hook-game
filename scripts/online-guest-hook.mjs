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
await host.waitForFunction(() => !document.querySelector("#createBtn")?.disabled, null, { timeout: 5000 });
await host.click("#createBtn");
await host.waitForFunction(() => document.querySelector("#roomCode")?.textContent !== "-----", null, { timeout: 5000 });
const code = (await host.locator("#roomCode").innerText()).trim();
await guest.goto(`${BASE}/?room=${encodeURIComponent(code)}`, { waitUntil: "domcontentloaded" });
await host.waitForFunction(() => !document.querySelector("#startBtn")?.disabled, null, { timeout: 8000 });
await host.click("#startBtn");
await host.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 8000 });
await guest.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 8000 });
await host.waitForTimeout(400);

await host.evaluate(() => {
  const s = window.__hookScene;
  s.players[0].x = 1180;
  s.players[0].y = 610;
  s.players[0].invuln = 999;
  s.players[1].x = 260;
  s.players[1].y = 450;
  s.players[1].invuln = 999;
  s.enemy.x = 650;
  s.enemy.y = 450;
  s.enemy.state = "free";
  s.enemy.alive = true;
  s.enemy.hp = 2;
  s.enemy.vx = 0;
  s.enemy.vy = 0;
  s.enemy.respawnTimer = 0;
});
await host.waitForTimeout(400);

const enemy = (await host.evaluate(() => window.__hookDebug())).enemy;
const guestBox = await guest.locator("canvas").boundingBox();
const point = await guest.evaluate(
  ([x, y]) => window.__hookScene.projectWorld(x, y),
  [enemy.x, enemy.y],
);
const enemyScreen = {
  x: guestBox.x + (point.x / 1280) * guestBox.width,
  y: guestBox.y + (point.y / 720) * guestBox.height,
};
await host.bringToFront();
await guest.mouse.move(enemyScreen.x, enemyScreen.y);
await guest.mouse.down();
const guestAfterDown = await guest.evaluate(() => window.__hookDebug());
await host.waitForFunction(() => window.__hookDebug().players[1].hookState === "attached", null, { timeout: 4000 });
await guest.waitForTimeout(100);
const hazardPoint = await guest.evaluate(
  ([x, y]) => window.__hookScene.projectWorld(x, y),
  [1110, 200],
);
const hazardScreen = {
  x: guestBox.x + (hazardPoint.x / 1280) * guestBox.width,
  y: guestBox.y + (hazardPoint.y / 720) * guestBox.height,
};
await guest.mouse.move(hazardScreen.x, hazardScreen.y, { steps: 8 });
await guest.waitForTimeout(100);
await guest.mouse.up();
await host.waitForTimeout(1600);
const hostAfter = await host.evaluate(() => window.__hookDebug());
const guestAfter = await guest.evaluate(() => window.__hookDebug());

console.log(JSON.stringify({
  guestAfterDown: {
    hookState: guestAfterDown.players[1].hookState,
    shots: guestAfterDown.shots,
  },
  hostAfter: {
    score: hostAfter.score,
    enemyState: hostAfter.enemy.state,
    guestHookState: hostAfter.players[1].hookState,
  },
  guestAfter: {
    score: guestAfter.score,
    enemyState: guestAfter.enemy.state,
    guestHookState: guestAfter.players[1].hookState,
  },
  errors,
}, null, 2));
await hostBrowser.close();
await guestBrowser.close();
