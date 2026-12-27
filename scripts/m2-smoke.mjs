import { chromium } from "playwright-core";
import path from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8788";
const GUEST_BASE = process.env.GUEST_BASE_URL ?? BASE;
const ABLY_MODE = process.env.ABLY_MODE === "1";
const ABLY_OFF_QUERY = ABLY_MODE ? "" : "ably=0";
const HOST_QUERY = ["online=1", ABLY_OFF_QUERY].filter(Boolean).join("&");

const launchArgs = [
  "--use-angle=swiftshader",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-features=CalculateNativeWinOcclusion",
];
const hostBrowser = await chromium.launch({ executablePath: EDGE, headless: true, args: launchArgs });
const guestBrowser = await chromium.launch({ executablePath: EDGE, headless: true, args: launchArgs });
const hostContext = await hostBrowser.newContext({ viewport: { width: 1280, height: 720 } });
const guestContext = await guestBrowser.newContext({ viewport: { width: 1280, height: 720 } });
const host = await hostContext.newPage();
const guest = await guestContext.newPage();
const errors = [];

for (const [name, page] of [["host", host], ["guest", guest]]) {
  page.on("pageerror", (error) => errors.push(`${name} pageerror: ${error.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`${name} console: ${msg.text()}`);
  });
}

await host.goto(`${BASE}/?${HOST_QUERY}`, { waitUntil: "domcontentloaded", timeout: 45000 });
await host.waitForFunction(() => document.querySelector("#lobbyStatus")?.textContent?.includes("已连接"), null, { timeout: 30000 });
await host.click("#createBtn");
await host.waitForFunction(() => document.querySelector("#roomCode")?.textContent !== "-----", null, { timeout: 30000 });
const code = (await host.locator("#roomCode").innerText()).trim();
await guest.goto(
  `${GUEST_BASE}/?room=${encodeURIComponent(code)}${ABLY_OFF_QUERY ? `&${ABLY_OFF_QUERY}` : ""}`,
  { waitUntil: "domcontentloaded", timeout: 45000 },
);
await host.waitForFunction(() => !document.querySelector("#startBtn")?.disabled, null, { timeout: 30000 });
await guest.waitForSelector("#roomPanel:not([hidden])", { timeout: 20000 });
await host.click("#startBtn");
await host.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await guest.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await host.waitForTimeout(700);

const debug = async (page) => page.evaluate(() => window.__hookDebug());
const project = async (page, x, y) =>
  page.evaluate(([wx, wy]) => window.__hookScene.projectWorld(wx, wy), [x, y]);
const boxes = {
  host: await host.locator("canvas").boundingBox(),
  guest: await guest.locator("canvas").boundingBox(),
};
async function screenPoint(page, name, x, y) {
  const p = await project(page, x, y);
  const box = boxes[name];
  return {
    x: box.x + (p.x / 1280) * box.width,
    y: box.y + (p.y / 720) * box.height,
  };
}
async function aimAt(page, name, x, y) {
  const p = await screenPoint(page, name, x, y);
  await page.mouse.move(p.x, p.y);
  return p;
}
async function resetRound() {
  await host.evaluate(() => window.__hookScene.resetGame());
  await host.waitForTimeout(550);
  await host.bringToFront();
}

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

// 0. Connection path: Ably mode is the low-latency relay; the legacy mode
// keeps the direct WebRTC path test.
if (ABLY_MODE) {
  await host.waitForFunction(() => window.__hookDebug().ablyReady === true, null, { timeout: 20000 });
  await guest.waitForFunction(() => window.__hookDebug().ablyReady === true, null, { timeout: 20000 });
  const ablyInfo = {
    hostReady: (await debug(host)).ablyReady,
    guestReady: (await debug(guest)).ablyReady,
    hostRttMs: (await debug(host)).ablyRttMs,
    guestRttMs: (await debug(guest)).ablyRttMs,
  };
  check("Ably relay is connected on both sides", ablyInfo.hostReady && ablyInfo.guestReady, ablyInfo);
  await guest.waitForFunction(
    () => document.querySelector("#netMode")?.textContent?.includes("Ably 中转"),
    null,
    { timeout: 5000 },
  );
  const ablyBadge = await guest.locator("#netMode").innerText();
  check("guest badge shows the Ably relay", ablyBadge.includes("Ably 中转"), ablyBadge);
} else {
  await host.waitForFunction(() => window.__hookDebug().icePath !== "none", null, { timeout: 5000 }).catch(() => {});
  await guest.waitForFunction(() => window.__hookDebug().icePath !== "none", null, { timeout: 5000 }).catch(() => {});
  await host.waitForFunction(() => window.__hookDebug().relayRttMs !== null, null, { timeout: 5000 }).catch(() => {});
  await guest.waitForFunction(() => window.__hookDebug().relayRttMs !== null, null, { timeout: 5000 }).catch(() => {});
  const pathInfo = {
    host: (await debug(host)).icePath,
    guest: (await debug(guest)).icePath,
    hostRttMs: (await debug(host)).rttMs,
    guestRttMs: (await debug(guest)).rttMs,
    hostRelayRttMs: (await debug(host)).relayRttMs,
    guestRelayRttMs: (await debug(guest)).relayRttMs,
  };
  check("WebRTC path is detected as direct", pathInfo.host === "direct" && pathInfo.guest === "direct", pathInfo);
  check(
    "room WebSocket ping RTT is measured",
    typeof pathInfo.hostRelayRttMs === "number" && typeof pathInfo.guestRelayRttMs === "number",
    { hostRelayRttMs: pathInfo.hostRelayRttMs, guestRelayRttMs: pathInfo.guestRelayRttMs },
  );
  await guest.waitForFunction(
    () => document.querySelector("#netMode")?.textContent?.includes("P2P 直连"),
    null,
    { timeout: 5000 },
  );
  const directBadge = await guest.locator("#netMode").innerText();
  check("guest badge shows the direct path", directBadge.includes("P2P 直连"), directBadge);
}

// 1. Host and guest weapon switching, and the peer's view of it.
await host.bringToFront();
await host.keyboard.press("q");
await host.waitForFunction(() => window.__hookDebug().weapon === "fork", null, { timeout: 5000 });
await guest.waitForFunction(() => window.__hookDebug().players[0].weapon === "fork", null, { timeout: 5000 });
check("host switches to fork and guest sees it", true);

await host.keyboard.press("q");
await host.waitForFunction(() => window.__hookDebug().weapon === "nailgun", null, { timeout: 5000 });
await guest.waitForFunction(() => window.__hookDebug().players[0].weapon === "nailgun", null, { timeout: 5000 });
check("host switches to nail gun and guest sees it", true);

await guest.bringToFront();
await guest.keyboard.press("q");
await guest.waitForFunction(() => window.__hookDebug().weapon === "fork", null, { timeout: 5000 });
await host.waitForFunction(() => window.__hookDebug().players[1].weapon === "fork", null, { timeout: 5000 });
check("guest switches to fork and host sees it", true);

await guest.bringToFront();
await guest.waitForTimeout(160);
await guest.keyboard.press("q");
await guest.waitForFunction(() => window.__hookDebug().weapon === "nailgun", null, { timeout: 5000 });
await host.waitForFunction(() => window.__hookDebug().players[1].weapon === "nailgun", null, { timeout: 5000 });
check("guest switches to nail gun and host sees it", true);

// 2. Host anchor self-pull.
await resetRound();
const hostStart = await debug(host);
const anchor = hostStart.anchor;
await aimAt(host, "host", anchor.x, anchor.y);
await host.mouse.down();
await host.waitForFunction(() => {
  const d = window.__hookDebug();
  return d.hookState === "attached" && d.hookTarget === "anchor";
}, null, { timeout: 5000 });
const hostAnchorY0 = (await debug(host)).player.y;
await host.waitForFunction((y0) => window.__hookDebug().player.y < y0 - 30, hostAnchorY0, { timeout: 3000 });
const hostAnchorY1 = (await debug(host)).player.y;
await host.mouse.up();
await host.waitForFunction(() => window.__hookDebug().hookState !== "attached", null, { timeout: 3000 });
check("host anchor self-pull moves the player", hostAnchorY1 < hostAnchorY0 - 30, { from: hostAnchorY0, to: hostAnchorY1 });

// 3. Guest anchor self-pull, with host seeing the same anchor target.
await resetRound();
await guest.bringToFront();
const guestStart = await debug(guest);
await aimAt(guest, "guest", guestStart.anchor.x, guestStart.anchor.y);
await guest.mouse.down();
await guest.waitForFunction(() => {
  const d = window.__hookDebug();
  return d.hookState === "attached" && d.hookTarget === "anchor";
}, null, { timeout: 5000 });
await host.waitForFunction(() => window.__hookDebug().players[1].hookTarget === "anchor", null, { timeout: 3000 });
const guestAnchorY0 = (await debug(guest)).player.y;
await guest.waitForFunction((y0) => window.__hookDebug().player.y < y0 - 30, guestAnchorY0, { timeout: 3000 });
const guestAnchorY1 = (await debug(guest)).player.y;
await guest.mouse.up();
await guest.waitForFunction(() => window.__hookDebug().hookState !== "attached", null, { timeout: 3000 });
check("guest anchor self-pull moves the player", guestAnchorY1 < guestAnchorY0 - 30, { from: guestAnchorY0, to: guestAnchorY1 });

// 4. Perfect release on the host (hook the crate, wait for the window, release).
await resetRound();
await host.bringToFront();
const hostCrate = (await debug(host)).crate;
await aimAt(host, "host", hostCrate.x, hostCrate.y);
await host.mouse.down();
await host.waitForFunction(() => {
  const d = window.__hookDebug();
  return d.hookState === "attached" && d.hookTarget === "crate";
}, null, { timeout: 5000 });
await aimAt(host, "host", 190, 610);
await host.waitForFunction(() => window.__hookDebug().perfectWindow > 0, null, { timeout: 5000 });
await host.mouse.up();
await host.waitForFunction(() => window.__hookDebug().perfectThrows >= 1, null, { timeout: 3000 });
const perfectState = await debug(host);
check("perfect release triggers and adds bonus score", perfectState.perfectThrows >= 1 && perfectState.score >= 15, {
  perfectThrows: perfectState.perfectThrows,
  score: perfectState.score,
});

// 5. Nail gun breaks a shell, reloads with R, then finishes the enemy.
await resetRound();
await host.bringToFront();
const weaponBeforeNailSetup = (await debug(host)).weapon;
await host.keyboard.press("q");
await host.waitForTimeout(120);
const weaponAfterOneNailSetup = (await debug(host)).weapon;
await host.keyboard.press("q");
await host.waitForTimeout(120);
const weaponAfterTwoNailSetup = (await debug(host)).weapon;
check("host weapon cycles crowbar → fork → nail gun", weaponBeforeNailSetup === "crowbar" && weaponAfterOneNailSetup === "fork" && weaponAfterTwoNailSetup === "nailgun", {
  weaponBeforeNailSetup,
  weaponAfterOneNailSetup,
  weaponAfterTwoNailSetup,
});
await host.waitForFunction(() => window.__hookDebug().weapon === "nailgun", null, { timeout: 5000 });
await host.keyboard.down("d");
await host.waitForTimeout(800);
await host.keyboard.up("d");
await host.waitForTimeout(200);
const beforeNail = await debug(host);
const firstNailPoint = await aimAt(host, "host", beforeNail.enemy.x, beforeNail.enemy.y);
await host.mouse.click(firstNailPoint.x, firstNailPoint.y, { button: "right" });
await host.waitForTimeout(180);
const afterFirstNail = await debug(host);
if (afterFirstNail.enemy.hp >= beforeNail.enemy.hp) {
  await host.waitForTimeout(600);
  const p = await aimAt(host, "host", afterFirstNail.enemy.x, afterFirstNail.enemy.y);
  await host.mouse.click(p.x, p.y, { button: "right" });
  await host.waitForTimeout(250);
}
const afterNail = await debug(host);
check("nail gun reduces a shell and ammo", afterNail.enemy.hp < beforeNail.enemy.hp && afterNail.ammo < 6, {
  hp: [beforeNail.enemy.hp, afterNail.enemy.hp],
  ammo: afterNail.ammo,
});

await host.keyboard.press("r");
await host.waitForFunction(() => window.__hookDebug().reloadTimer > 0, null, { timeout: 2000 });
check("R starts nail gun reload", true);
await host.waitForFunction(() => window.__hookDebug().ammo === 6 && window.__hookDebug().reloadTimer === 0, null, { timeout: 3000 });
check("nail gun reloads to full ammo", true);

const beforeFinish = await debug(host);
if (beforeFinish.enemy.alive && beforeFinish.enemy.hp > 0) {
  const p = await aimAt(host, "host", beforeFinish.enemy.x, beforeFinish.enemy.y);
  await host.mouse.click(p.x, p.y, { button: "right" });
  await host.waitForTimeout(300);
}
const afterFinish = await debug(host);
check("nail gun can finish the last shell", afterFinish.kills > 0, { kills: afterFinish.kills, hp: afterFinish.enemy.hp });

// 6. Net gun roots but does not damage.
await host.keyboard.press("q");
await host.waitForFunction(() => window.__hookDebug().weapon === "netgun", null, { timeout: 5000 });
await host.waitForFunction(() => window.__hookDebug().enemy.alive, null, { timeout: 4000 });
const beforeNet = await debug(host);
const netPoint = await aimAt(host, "host", beforeNet.enemy.x, beforeNet.enemy.y);
await host.mouse.click(netPoint.x, netPoint.y, { button: "right" });
await host.waitForFunction(() => window.__hookDebug().enemy.rootTime > 0, null, { timeout: 2500 });
const afterNet = await debug(host);
check("net gun roots without damage", afterNet.enemy.rootTime > 0 && afterNet.enemy.hp === beforeNet.enemy.hp, {
  rootTime: afterNet.enemy.rootTime,
  hpBefore: beforeNet.enemy.hp,
  hpAfter: afterNet.enemy.hp,
});

await host.screenshot({ path: path.resolve("shots/15-m2-host.png") });
await guest.screenshot({ path: path.resolve("shots/16-m2-guest.png") });

// 7. Guest weapon attacks: nail gun hit, reload, and net gun root are host-validated.
await resetRound();
await guest.bringToFront();
await guest.keyboard.press("q");
await guest.waitForTimeout(100);
await guest.keyboard.press("q");
await guest.waitForTimeout(120);
await host.waitForFunction(() => window.__hookDebug().players[1].weapon === "nailgun", null, { timeout: 5000 });
await guest.keyboard.down("d");
await guest.waitForTimeout(700);
await guest.keyboard.up("d");
await guest.keyboard.down("w");
await guest.waitForTimeout(280);
await guest.keyboard.up("w");
await guest.waitForTimeout(200);
const guestBeforeNail = await debug(host);
const guestNailPoint = await aimAt(guest, "guest", guestBeforeNail.enemy.x, guestBeforeNail.enemy.y);
await guest.mouse.click(guestNailPoint.x, guestNailPoint.y, { button: "right" });
await host.waitForTimeout(300);
const guestNailResult = await debug(host);
check("guest nail gun attack is host-validated", guestNailResult.enemy.hp < guestBeforeNail.enemy.hp, {
  hp: [guestBeforeNail.enemy.hp, guestNailResult.enemy.hp],
  guestAmmo: guestNailResult.players[1].ammo,
});

await guest.keyboard.press("r");
await host.waitForFunction(() => window.__hookDebug().players[1].reloadTimer > 0, null, { timeout: 2000 });
await host.waitForFunction(() => window.__hookDebug().players[1].ammo === 6 && window.__hookDebug().players[1].reloadTimer === 0, null, { timeout: 3000 });
check("guest R reload is mirrored on host", true);

await guest.keyboard.press("q");
await guest.waitForTimeout(100);
await host.waitForFunction(() => window.__hookDebug().players[1].weapon === "netgun", null, { timeout: 5000 });
const guestBeforeNet = await debug(host);
const guestNetPoint = await aimAt(guest, "guest", guestBeforeNet.enemy.x, guestBeforeNet.enemy.y);
await guest.mouse.click(guestNetPoint.x, guestNetPoint.y, { button: "right" });
await host.waitForFunction(() => window.__hookDebug().enemy.rootTime > 0, null, { timeout: 2500 });
const guestNetResult = await debug(host);
check("guest net gun attack roots the enemy", guestNetResult.enemy.rootTime > 0, {
  rootTime: guestNetResult.enemy.rootTime,
});

// 8. A stalled host (for example, the host tab was moved to the background)
// should leave a visible explanation on the guest instead of a silent freeze.
await host.evaluate(() => {
  window.__hookScene.paused = true;
});
await guest.waitForFunction(
  () => document.querySelector("#netMode")?.textContent?.includes("主机画面暂停"),
  null,
  { timeout: 6000 },
);
const staleLabel = await guest.locator("#netMode").innerText();
check("guest warns when host frames stop", staleLabel.includes("主机画面暂停"), staleLabel);
await host.evaluate(() => {
  window.__hookScene.paused = false;
});
await guest.waitForFunction(
  () => !document.querySelector("#netMode")?.textContent?.includes("主机画面暂停"),
  null,
  { timeout: 6000 },
).catch(() => {});

const summary = { code, checks, errors };
console.log(JSON.stringify(summary, null, 2));
await hostBrowser.close();
await guestBrowser.close();
if (checks.some((c) => !c.ok) || errors.length > 0) process.exitCode = 1;
