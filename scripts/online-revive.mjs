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
const debug = (page) => page.evaluate(() => window.__hookDebug());

// Host downs the guest, then stands nearby and holds E.
await host.evaluate(() => {
  const s = window.__hookScene;
  s.players[0].x = 300;
  s.players[0].y = 430;
  s.players[0].invuln = 999;
  s.players[1].x = 300;
  s.players[1].y = 470;
  s.players[1].hp = 1;
  s.players[1].invuln = 0;
  s.enemy.x = 1180;
  s.enemy.y = 600;
  s.damagePlayer(s.players[1], "测试");
});
await host.waitForTimeout(200);
const guestDowned = await debug(host);
await host.keyboard.down("e");
await host.waitForFunction(() => window.__hookDebug().players[1].downed === false, null, { timeout: 4000 });
await host.keyboard.up("e");
await host.waitForTimeout(250);
const guestRevivedHost = await debug(host);
const guestRevivedGuest = await debug(guest);

// Guest downs the host, then holds E to revive from the guest side.
await guest.evaluate(() => {
  const s = window.__hookScene;
  s.players[1].x = 300;
  s.players[1].y = 470;
  s.players[1].invuln = 999;
});
await host.evaluate(() => {
  const s = window.__hookScene;
  s.players[0].x = 300;
  s.players[0].y = 430;
  s.players[0].hp = 1;
  s.players[0].invuln = 0;
  s.players[1].x = 300;
  s.players[1].y = 470;
  s.damagePlayer(s.players[0], "测试");
});
await guest.waitForTimeout(200);
const hostDowned = await debug(host);
await guest.keyboard.down("e");
await host.waitForFunction(() => window.__hookDebug().players[0].downed === false, null, { timeout: 4000 });
await guest.keyboard.up("e");
await host.waitForTimeout(250);
const hostRevivedHost = await debug(host);
const hostRevivedGuest = await debug(guest);

// Both players down: round ends for both, and host R resets the shared round.
await host.evaluate(() => {
  const s = window.__hookScene;
  s.players[0].x = 300;
  s.players[0].y = 430;
  s.players[1].x = 300;
  s.players[1].y = 470;
  s.players[0].hp = 1;
  s.players[0].invuln = 0;
  s.players[1].hp = 1;
  s.players[1].invuln = 0;
  s.damagePlayer(s.players[1], "测试");
  s.damagePlayer(s.players[0], "测试");
});
await host.waitForFunction(() => window.__hookDebug().gameOver, null, { timeout: 2000 });
await guest.waitForFunction(() => window.__hookDebug().gameOver, null, { timeout: 2000 });
await host.screenshot({ path: "shots/18-online-both-down.png" });
await host.keyboard.press("r");
await host.waitForFunction(() => !window.__hookDebug().gameOver, null, { timeout: 2000 });
await guest.waitForFunction(() => !window.__hookDebug().gameOver, null, { timeout: 2000 });
const afterResetHost = await debug(host);
const afterResetGuest = await debug(guest);

// Closing the host must close the room for the guest.
await host.screenshot({ path: "shots/15-online-revive-host.png" });
await hostBrowser.close();
await guest.waitForSelector("#lobby:not([hidden])", { timeout: 6000 });

console.log(JSON.stringify({
  guestDowned: {
    hostDowned: guestDowned.players[1].downed,
    guestDowned: guestDowned.players[1].downed,
    remainingTime: guestDowned.remainingTime,
  },
  guestRevived: {
    hostHost: guestRevivedHost.players[1].downed,
    guestHost: guestRevivedGuest.players[1].downed,
  },
  hostDowned: {
    hostDowned: hostDowned.players[0].downed,
  },
  hostRevived: {
    hostHost: hostRevivedHost.players[0].downed,
    hostGuest: hostRevivedGuest.players[0].downed,
  },
  afterBothDownReset: {
    hostGameOver: afterResetHost.gameOver,
    guestGameOver: afterResetGuest.gameOver,
    hostScore: afterResetHost.score,
    guestScore: afterResetGuest.score,
  },
  guestLobbyAfterHostClose: true,
  errors,
}, null, 2));
await guestBrowser.close();
