// Records the README walkthrough and screenshots against the demo server (node server/server.mjs --demo).
// Needs playwright-core (with its Chromium: npx playwright-core install chromium) and ffmpeg on PATH.
// Works on Windows, macOS and Linux. Run from any folder that has playwright-core installed:
//   node <repo>/scripts/record-demo.mjs <repo>/docs
// PITWALL_CHROMIUM=<path> picks a browser binary; PITWALL_DEMO_URL picks the demo server (default :47810).
import { chromium } from "playwright-core";
import { readdirSync, renameSync, rmSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const OUT = process.argv[2] ?? "docs", URL = process.env.PITWALL_DEMO_URL || "http://127.0.0.1:47810";
const exe = process.env.PITWALL_CHROMIUM || undefined; // undefined = playwright's own Chromium
const W = 1280, H = 800, VID = join(OUT, "vid");
rmSync(VID, { recursive: true, force: true }); mkdirSync(VID, { recursive: true });
const b = await chromium.launch({ executablePath: exe });
const ctx = await b.newContext({ viewport: { width: W, height: H }, colorScheme: "dark", recordVideo: { dir: VID, size: { width: W, height: H } } });
// A visible pointer, since headless video has none.
await ctx.addInitScript(() => addEventListener("DOMContentLoaded", () => {
  const c = document.createElement("div");
  c.style.cssText = "position:fixed;left:0;top:0;width:22px;height:22px;z-index:99999;pointer-events:none;transform:translate(-100px,-100px);transition:transform .05s linear";
  c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l15 11-7 1-4 7z" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/></svg>';
  document.body.appendChild(c);
  addEventListener("mousemove", (e) => { c.style.transform = `translate(${e.clientX - 3}px,${e.clientY - 2}px)`; }, true);
  addEventListener("mousedown", () => { c.firstChild.style.transform = "scale(.85)"; }, true);
  addEventListener("mouseup", () => { c.firstChild.style.transform = ""; }, true);
}));
const p = await ctx.newPage();
const errs = []; p.on("pageerror", (e) => errs.push(String(e))); p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
const wait = (ms) => p.waitForTimeout(ms);
async function go(loc) { await loc.scrollIntoViewIfNeeded(); const box = await loc.boundingBox(); await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 }); await wait(250); }
async function click(loc) { await go(loc); await p.mouse.down(); await wait(90); await p.mouse.up(); }
const t0 = Date.now();
// 1. Overview: what needs you, what runs, who opened each PR
await p.goto(URL + "/#overview"); await p.waitForSelector(".need"); await p.mouse.move(700, 420); await wait(2600);
// 2. Pause everything, then undo it from the message
await click(p.locator("#bPauseAll")); await wait(1800);
await click(p.locator("#toastUndo")); await wait(2000);
// 3. Stop one running review from its row
await click(p.locator('nav a[data-p="reviews"]')); await wait(1500);
await click(p.locator('#revList [data-do^="review-stop:"]').first()); await wait(1400);
await click(p.locator("#cfmYes")); await wait(1800);
// 3b. Up next: the reviews you picked, in your order
await go(p.locator("#revUp")); await wait(1800);
await click(p.locator("#ntRev")); await wait(2000);
// 4b. Issue sync: run it now and open what it found
if (await p.locator("#syncCard").isVisible()) { await click(p.locator("#syncBtn")); await wait(3200); await p.locator("#syncDet summary").click({ timeout: 4000 }).then(() => wait(2000), () => {}); }
await p.mouse.wheel(0, 700); await wait(1800);
// 5. Settings: turn a switch on (its On line lights up), change a number under More settings (open in the demo, it holds a change), then Reset all
await click(p.locator('nav a[data-p="settings"]')); await wait(1800);
await click(p.locator('button[data-set2="rule.review.finishPopup:true"]')); await wait(2200);
const waitBox = p.locator('input[data-rule="review.checkEveryMin"]');
await click(waitBox); await p.keyboard.press("Control+A"); await p.keyboard.type("2", { delay: 120 }); await p.keyboard.press("Enter"); await wait(1800);
await p.mouse.wheel(0, -2000); await wait(800);
await click(p.locator("[data-sreset]")); await wait(2400);
await click(p.locator("#cfmYes")); await wait(2200);
await click(p.locator('nav a[data-p="help"]')); await p.mouse.move(700, 300, { steps: 12 }); await wait(5000);
await p.mouse.wheel(0, 650); await wait(2600);
await p.mouse.wheel(0, 650); await wait(2400);
console.log("seconds:", (Date.now() - t0) / 1000, "errors:", errs);
// Stills: Settings on a computer, Overview on a phone
await p.goto(URL + "/#settings"); await p.waitForSelector("#rules .tg"); await wait(800);
await p.screenshot({ path: join(OUT, "settings.png") });
await p.goto(URL + "/#help"); await p.waitForSelector("#hv-needs-you"); await wait(1200);
await p.screenshot({ path: join(OUT, "help.png") });
await p.goto(URL + "/#overview"); await p.waitForSelector(".need"); await wait(800);
await p.screenshot({ path: join(OUT, "overview.png") });
await ctx.close();
const phone = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: "dark", isMobile: true, hasTouch: true });
const q = await phone.newPage(); await q.goto(URL + "/#overview"); await q.waitForSelector(".need"); await q.waitForTimeout(800);
await q.screenshot({ path: join(OUT, "phone.png") });
await phone.close(); await b.close();
const f = readdirSync(VID).find((x) => x.endsWith(".webm")); renameSync(join(VID, f), join(OUT, "walkthrough.webm")); rmSync(VID, { recursive: true, force: true });
const src = join(OUT, "walkthrough.webm");
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", src, "-vf", "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4", join(OUT, "demo.gif")]);
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", src, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "26", "-movflags", "+faststart", join(OUT, "demo.mp4")]);
rmSync(src);
console.log("ok");
