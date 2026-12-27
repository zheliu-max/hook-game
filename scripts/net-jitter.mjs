import { chromium } from "playwright-core";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8788";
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

await host.goto(`${BASE}/?online=1`, { waitUntil: "domcontentloaded", timeout: 45000 });
await host.waitForFunction(() => document.querySelector("#lobbyStatus")?.textContent?.includes("已连接"), null, { timeout: 30000 });
await host.click("#createBtn");
await host.waitForFunction(() => document.querySelector("#roomCode")?.textContent !== "-----", null, { timeout: 30000 });
const code = (await host.locator("#roomCode").innerText()).trim();
await guest.goto(`${GUEST_BASE}/?room=${encodeURIComponent(code)}`, { waitUntil: "domcontentloaded", timeout: 45000 });
await host.waitForFunction(() => !document.querySelector("#startBtn")?.disabled, null, { timeout: 30000 });
await guest.waitForSelector("#roomPanel:not([hidden])", { timeout: 20000 });
await host.click("#startBtn");
await host.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await guest.waitForFunction(() => typeof window.__hookDebug === "function", null, { timeout: 15000 });
await host.waitForTimeout(900);

// Batch host snapshots into 120 ms bursts, simulating a bad cellular/Wi-Fi link
// without changing the host timestamps. A receive-time interpolator collapses
// each burst into the same instant; a sender-time interpolator should stay smooth.
const patched = await host.evaluate(() => {
  const socket = window.__hookScene.context.socket;
  const channel = socket?.stateChannel;
  if (!channel) return { patched: false, reason: "state channel missing" };
  const original = channel.send.bind(channel);
  const pending = [];
  channel.send = (data) => {
    pending.push(data);
  };
  window.__jitterTimer = window.setInterval(() => {
    const batch = pending.splice(0, pending.length);
    for (const data of batch) original(data);
  }, 120);
  return { patched: true, path: socket.connectionPath };
});

await guest.bringToFront();
await guest.evaluate(() => {
  window.__jitterSamples = [];
  const start = performance.now();
  const tick = (now) => {
    const d = window.__hookDebug();
    window.__jitterSamples.push({ t: now, x: d.players[0].x, y: d.players[0].y });
    if (now - start < 2200) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

await host.bringToFront();
await host.waitForTimeout(150);
const moveStart = performance.now();
await host.keyboard.down("d");
await host.waitForTimeout(1300);
await host.keyboard.up("d");
await host.waitForTimeout(900);

const samples = await guest.evaluate(() => window.__jitterSamples);
const wallStart = samples.length ? samples[0].t : 0;
const moving = samples.filter((s) => s.t >= wallStart + 400 && s.t <= wallStart + 1150);
const deltas = [];
for (let i = 1; i < moving.length; i += 1) {
  const dt = (moving[i].t - moving[i - 1].t) / 1000;
  if (dt > 0) deltas.push({ dx: moving[i].x - moving[i - 1].x, dt, speed: (moving[i].x - moving[i - 1].x) / dt });
}
const maxDx = deltas.reduce((m, d) => Math.max(m, Math.abs(d.dx)), 0);
const maxSpeed = deltas.reduce((m, d) => Math.max(m, Math.abs(d.speed)), 0);
const stalls = deltas.filter((d) => Math.abs(d.dx) < 0.5).length;
const result = {
  code,
  patched,
  hostPath: (await host.evaluate(() => window.__hookDebug())).icePath,
  guestPath: (await guest.evaluate(() => window.__hookDebug())).icePath,
  samples: samples.length,
  movingFrames: moving.length,
  maxDx,
  maxSpeed,
  stalls,
  errors,
};
console.log(JSON.stringify(result, null, 2));
await hostBrowser.close();
await guestBrowser.close();
if (!patched.patched || errors.length > 0 || stalls > 2 || maxSpeed > 500) process.exitCode = 1;
