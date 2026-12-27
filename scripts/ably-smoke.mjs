import { chromium } from "playwright-core";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const BASE = process.env.BASE_URL ?? "https://hook-game-web.pages.dev";
const GUEST_BASE = process.env.GUEST_BASE_URL ?? BASE;
const args = [
  "--use-angle=swiftshader",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-features=CalculateNativeWinOcclusion",
];
const hostBrowser = await chromium.launch({ executablePath: EDGE, headless: true, args });
const guestBrowser = await chromium.launch({ executablePath: EDGE, headless: true, args });
const host = await (await hostBrowser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
const guest = await (await guestBrowser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
const errors = [];
for (const [name, page] of [["host", host], ["guest", guest]]) {
  page.on("pageerror", (error) => errors.push(`${name} pageerror: ${error.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`${name} console: ${msg.text()}`);
  });
}

async function open(page, url) {
  let last;
  for (let i = 0; i < 3; i += 1) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
      return;
    } catch (error) {
      last = error;
      await page.waitForTimeout(1500);
    }
  }
  throw last;
}

await open(host, `${BASE}/?online=1`);
await host.waitForFunction(() => document.querySelector("#lobbyStatus")?.textContent?.includes("已连接"), null, { timeout: 30000 });
await host.click("#createBtn");
await host.waitForFunction(() => document.querySelector("#roomCode")?.textContent !== "-----", null, { timeout: 30000 });
const code = (await host.locator("#roomCode").innerText()).trim();
await open(guest, `${GUEST_BASE}/?room=${encodeURIComponent(code)}`);
await host.waitForFunction(() => !document.querySelector("#startBtn")?.disabled, null, { timeout: 30000 });
await guest.waitForSelector("#roomPanel:not([hidden])", { timeout: 20000 });
await host.waitForFunction(() => window.__hookSocket?.ablyReady === true, null, { timeout: 15000 }).catch(() => {});
await guest.waitForFunction(() => window.__hookSocket?.ablyReady === true, null, { timeout: 15000 }).catch(() => {});

// Both sides should have their room-scoped Ably connection before the 30s
// round starts, so the measured game traffic is steady-state Ably.
const preStart = {
  hostReady: await host.evaluate(() => Boolean(window.__hookSocket?.ablyReady)),
  guestReady: await guest.evaluate(() => Boolean(window.__hookSocket?.ablyReady)),
};
await host.click("#startBtn");
await host.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await guest.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await host.waitForFunction(() => window.__hookDebug().ablyReady === true, null, { timeout: 15000 });
await guest.waitForFunction(() => window.__hookDebug().ablyReady === true, null, { timeout: 15000 });
await host.waitForTimeout(800);

const debug = async (page) => page.evaluate(() => window.__hookDebug());
const initialHost = await debug(host);
const initialGuest = await debug(guest);
const hostBadge = await host.locator("#netMode").innerText();
const guestBadge = await guest.locator("#netMode").innerText();

await host.bringToFront();
await host.keyboard.down("d");
await host.waitForTimeout(700);
await host.keyboard.up("d");
await guest.waitForFunction(() => window.__hookDebug().players[0].x > 330, null, { timeout: 5000 });
const afterHostMove = { host: await debug(host), guest: await debug(guest) };

await guest.bringToFront();
await guest.keyboard.down("a");
await guest.waitForTimeout(700);
await guest.keyboard.up("a");
await host.waitForFunction(() => window.__hookDebug().players[1].x < 275, null, { timeout: 5000 });
const afterGuestMove = { host: await debug(host), guest: await debug(guest) };

// Q on the guest goes through the same Ably guestAction path as weapon
// changes/hook actions; the host snapshot must show the new weapon.
const guestWeaponBefore = initialHost.players[1].weapon;
await guest.bringToFront();
await guest.keyboard.press("q");
await host.waitForFunction(
  (previous) => window.__hookDebug().players[1].weapon !== previous,
  guestWeaponBefore,
  { timeout: 5000 },
);
const hostSeesGuestWeapon = await debug(host);

const checks = [
  { name: "Ably connects before start", ok: preStart.hostReady && preStart.guestReady, detail: preStart },
  { name: "host badge says Ably relay", ok: hostBadge.includes("Ably 中转"), detail: hostBadge },
  { name: "guest badge says Ably relay", ok: guestBadge.includes("Ably 中转"), detail: guestBadge },
  {
    name: "host snapshots reach guest over Ably",
    ok: afterHostMove.guest.players[0].x > initialGuest.players[0].x + 20,
    detail: { before: initialGuest.players[0].x, after: afterHostMove.guest.players[0].x },
  },
  {
    name: "guest input reaches host over Ably",
    ok: afterGuestMove.host.players[1].x < initialHost.players[1].x - 20,
    detail: { before: initialHost.players[1].x, after: afterGuestMove.host.players[1].x },
  },
  {
    name: "guest weapon action reaches the host over Ably",
    ok: hostSeesGuestWeapon.players[1].weapon !== guestWeaponBefore,
    detail: { before: guestWeaponBefore, after: hostSeesGuestWeapon.players[1].weapon },
  },
  {
    name: "Ably has a measured RTT",
    ok: /\d+\s*ms/.test(hostBadge),
    detail: hostBadge,
  },
];

console.log(JSON.stringify({
  code,
  preStart,
  rtt: { host: hostBadge, guest: guestBadge },
  debug: {
    host: { ablyReady: initialHost.ablyReady, ablyRttMs: initialHost.ablyRttMs, transport: initialHost.transport, icePath: initialHost.icePath },
    guest: { ablyReady: initialGuest.ablyReady, ablyRttMs: initialGuest.ablyRttMs, transport: initialGuest.transport, icePath: initialGuest.icePath },
  },
  checks,
  errors,
}, null, 2));
await hostBrowser.close();
await guestBrowser.close();
if (checks.some((check) => !check.ok) || errors.length > 0) process.exitCode = 1;
