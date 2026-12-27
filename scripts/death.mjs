import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  headless: true,
  args: ["--use-angle=swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(process.env.GAME_URL ?? "http://127.0.0.1:3000/?solo=1", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => typeof window.__hookDebug === "function");
await page.waitForTimeout(9000);
const dead = await page.evaluate(() => window.__hookDebug());
await page.keyboard.down("r");
await page.waitForTimeout(120);
await page.keyboard.up("r");
await page.waitForTimeout(200);
const reset = await page.evaluate(() => window.__hookDebug());
console.log(JSON.stringify({ dead, reset }, null, 2));
await browser.close();
