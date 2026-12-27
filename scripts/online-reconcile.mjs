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
await host.waitForFunction(() => !document.querySelector("#createBtn")?.disabled, null, { timeout: 15000 });
await host.click("#createBtn");
await host.waitForFunction(() => document.querySelector("#roomCode")?.textContent !== "-----", null, { timeout: 15000 });
const code = (await host.locator("#roomCode").innerText()).trim();
await guest.goto(`${BASE}/?room=${encodeURIComponent(code)}`, { waitUntil: "domcontentloaded" });
await host.waitForFunction(() => !document.querySelector("#startBtn")?.disabled, null, { timeout: 15000 });
await host.click("#startBtn");
await host.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await guest.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await host.waitForTimeout(400);
const debug = (page) => page.evaluate(() => window.__hookDebug());

// Move the host's copy of P2 far away. The guest's own predicted P2 must not
// hard-snap across that distance while the player is moving.
await guest.keyboard.down("a");
await host.waitForTimeout(100);
await host.evaluate(() => {
  window.__hookScene.players[1].x = 760;
  window.__hookScene.players[1].y = 500;
});
await host.waitForTimeout(350);
const hostWhileDiverged = await debug(host);
const guestWhileDiverged = await debug(guest);
await guest.keyboard.up("a");

// A new host round must still snap the guest back to the spawn points.
await host.keyboard.press("r");
await host.waitForFunction(() => !window.__hookDebug().gameOver, null, { timeout: 3000 });
await guest.waitForFunction(
  () => {
    const p = window.__hookDebug().players[1];
    return Math.abs(p.x - 300) < 2 && Math.abs(p.y - 560) < 2;
  },
  null,
  { timeout: 5000 },
);
const hostAfterReset = await debug(host);
const guestAfterReset = await debug(guest);

const guestDivergedX = guestWhileDiverged.players[1].x;
const guestReset = guestAfterReset.players[1];
console.log(JSON.stringify({
  whileDiverged: {
    hostP2X: hostWhileDiverged.players[1].x,
    guestP2X: guestDivergedX,
    guestP2Y: guestWhileDiverged.players[1].y,
    guestDidNotHardSnap: guestDivergedX < 520,
  },
  afterReset: {
    hostP2: [hostAfterReset.players[1].x, hostAfterReset.players[1].y],
    guestP2: [guestReset.x, guestReset.y],
    roundPaired: Math.abs(guestReset.x - 300) < 1 && Math.abs(guestReset.y - 560) < 1,
  },
  errors,
}, null, 2));
await hostBrowser.close();
await guestBrowser.close();
