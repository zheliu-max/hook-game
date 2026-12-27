import { chromium } from "playwright-core";
import path from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const GUEST_BASE = process.env.GUEST_BASE_URL ?? BASE;

const launchArgs = [
  "--use-angle=swiftshader",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-features=CalculateNativeWinOcclusion",
];
const hostBrowser = await chromium.launch({ executablePath: EDGE, headless: true, args: launchArgs });
const guestBrowser = await chromium.launch({ executablePath: EDGE, headless: true, args: launchArgs });
const extraHTTPHeaders = process.env.TUNNEL_BYPASS
  ? { "bypass-tunnel-reminder": process.env.TUNNEL_BYPASS }
  : {};
const hostContext = await hostBrowser.newContext({
  viewport: { width: 1280, height: 720 },
  extraHTTPHeaders,
});
const guestContext = await guestBrowser.newContext({
  viewport: { width: 1280, height: 720 },
  extraHTTPHeaders,
});
const host = await hostContext.newPage();
const guest = await guestContext.newPage();
const errors = [];

for (const [name, page] of [["host", host], ["guest", guest]]) {
  page.on("pageerror", (error) => errors.push(`${name} pageerror: ${error.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`${name} console: ${msg.text()}`);
  });
}

async function openPage(page, url) {
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
  } catch {
    // LocalTunnel serves its gate as a 511 page; Chromium can surface that as a navigation error.
  }
  if (process.env.TUNNEL_PASSWORD && (await page.title()).includes("Tunnel website ahead")) {
    await page.locator("input").first().fill(process.env.TUNNEL_PASSWORD);
    const continueBtn = page.getByRole("button", { name: /Continue/i });
    if (await continueBtn.count()) {
      await continueBtn.first().click();
    } else {
      await page.locator("button[type=submit], input[type=submit]").first().click();
    }
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(500);
  }
}

await openPage(host, `${BASE}/?online=1`);
await host.waitForFunction(() => document.querySelector("#lobbyStatus")?.textContent?.includes("已连接"), null, { timeout: 20000 });
await host.click("#createBtn");
await host.waitForFunction(() => document.querySelector("#roomCode")?.textContent !== "-----", null, { timeout: 20000 });
const code = (await host.locator("#roomCode").innerText()).trim();
await openPage(guest, `${GUEST_BASE}/?room=${encodeURIComponent(code)}`);
await guest.waitForFunction(
  () => {
    const panel = document.querySelector("#roomPanel");
    const status = document.querySelector("#lobbyStatus")?.textContent ?? "";
    return (panel && !panel.hidden) || status.includes("已连接");
  },
  null,
  { timeout: 20000 },
);
if (process.env.TUNNEL_PASSWORD) {
  // LocalTunnel's interstitial can drop the invite URL's query string on its first visit.
  // Fall back to entering the same room code manually, as a real guest would.
  await guest.waitForTimeout(1500);
  if (await guest.locator("#roomPanel").isHidden()) {
    await guest.locator("#roomCodeInput").fill(code);
    await guest.click("#joinBtn");
  }
}
await host.waitForFunction(
  () => !document.querySelector("#startBtn")?.disabled,
  null,
  { timeout: 20000 },
);
await guest.waitForSelector("#roomPanel:not([hidden])", { timeout: 20000 });
await host.click("#startBtn");
await host.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await guest.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await host.waitForTimeout(600);

const debug = async (page) => page.evaluate(() => window.__hookDebug());
const project = async (page, x, y) =>
  page.evaluate(([wx, wy]) => window.__hookScene.projectWorld(wx, wy), [x, y]);

const initialHost = await debug(host);
const initialGuest = await debug(guest);

// Host moves right, guest moves left for a short while.
await host.bringToFront();
await host.keyboard.down("d");
await guest.keyboard.down("a");
await host.waitForTimeout(500);
await host.keyboard.up("d");
await guest.keyboard.up("a");
await host.waitForTimeout(200);
const afterMoveHost = await debug(host);
const afterMoveGuest = await debug(guest);

// Host hooks the enemy and throws it into the recycler.
await host.bringToFront();
const enemy = afterMoveHost.enemy;
const hostBox = await host.locator("canvas").boundingBox();
const enemyPoint = await project(host, enemy.x, enemy.y);
const enemyScreen = {
  x: hostBox.x + (enemyPoint.x / 1280) * hostBox.width,
  y: hostBox.y + (enemyPoint.y / 720) * hostBox.height,
};
await host.mouse.move(enemyScreen.x, enemyScreen.y);
await host.mouse.down();
await host.waitForFunction(() => window.__hookDebug().hookState === "attached", null, { timeout: 15000 });
await host.waitForTimeout(120);
const afterHookHost = await debug(host);
const hazardPoint = await project(host, 1110, 200);
const hazardScreen = {
  x: hostBox.x + (hazardPoint.x / 1280) * hostBox.width,
  y: hostBox.y + (hazardPoint.y / 720) * hostBox.height,
};
await host.mouse.move(hazardScreen.x, hazardScreen.y, { steps: 8 });
await host.waitForTimeout(250);
await host.mouse.up();
await host.waitForFunction(() => window.__hookDebug().score >= 100, null, { timeout: 15000 });
await guest.waitForFunction(() => window.__hookDebug().score >= 100, null, { timeout: 15000 });
await host.waitForTimeout(500);
const afterThrowHost = await debug(host);
const afterThrowGuest = await debug(guest);

await host.screenshot({ path: path.resolve("shots/13-online-host.png") });
await guest.screenshot({ path: path.resolve("shots/14-online-guest.png") });

await host.click("#leaveGameBtn");
await host.waitForSelector("#lobby:not([hidden])", { timeout: 10000 });
await guest.waitForSelector("#lobby:not([hidden])", { timeout: 10000 });

const summary = {
  code,
  initialHost: { mode: initialHost.mode, players: initialHost.players },
  initialGuest: { mode: initialGuest.mode, players: initialGuest.players },
  afterMoveHost: { players: afterMoveHost.players },
  afterMoveGuest: { players: afterMoveGuest.players },
  afterHookHost: {
    remainingTime: afterHookHost.remainingTime,
    enemy: afterHookHost.enemy,
    pointer: afterHookHost.pointer,
    players: afterHookHost.players,
  },
  afterThrowHost: {
    score: afterThrowHost.score,
    remainingTime: afterThrowHost.remainingTime,
    enemyState: afterThrowHost.enemy.state,
    enemy: afterThrowHost.enemy,
    pointer: afterThrowHost.pointer,
    players: afterThrowHost.players,
  },
  afterThrowGuest: {
    score: afterThrowGuest.score,
    enemyState: afterThrowGuest.enemy.state,
    enemy: afterThrowGuest.enemy,
    players: afterThrowGuest.players,
  },
  errors,
};
console.log(JSON.stringify(summary, null, 2));
await hostBrowser.close();
await guestBrowser.close();
