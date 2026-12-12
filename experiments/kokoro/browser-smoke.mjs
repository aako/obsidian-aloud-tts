import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const output = resolve(process.argv[2] ?? "browser-output");
const origin = "http://127.0.0.1:8765";
await mkdir(output, { recursive: true });
const server = spawn("python3", ["-m", "http.server", "8765", "--bind", "127.0.0.1", "--directory", "dist"], { stdio: "inherit" });
let browser;
try {
  for (let attempt = 0; attempt < 50; attempt++) {
    try { if ((await fetch(origin)).ok) break; }
    catch { /* server starting */ }
    if (attempt === 49) throw new Error("Local test server unavailable");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const blocked = [];
  await context.route("**/*", route => {
    const url = route.request().url();
    if (url.startsWith(origin + "/") || url.startsWith("blob:") || url.startsWith("data:")) return route.continue();
    blocked.push(url);
    return route.abort();
  });
  const page = await context.newPage();
  page.on("console", msg => console.log("[browser]", msg.type(), msg.text()));
  page.on("pageerror", error => console.error("[browser]", error.message));
  await page.goto(origin);
  await page.waitForFunction(() => typeof window.runKokoroExperiment === "function");
  const report = await page.evaluate(() => window.runKokoroExperiment());
  if (blocked.length) throw new Error("Unexpected external requests: " + blocked.join(", "));
  if (report.passages.length !== 4) throw new Error("Incomplete browser inference");
  const audio = await page.locator("audio").evaluateAll(async elements => Promise.all(elements.map(async element => Array.from(new Uint8Array(await (await fetch(element.src)).arrayBuffer())))));
  for (const [index, passage] of report.passages.entries()) await writeFile(resolve(output, passage.id + ".wav"), Buffer.from(audio[index]));
  await writeFile(resolve(output, "browser-report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server.kill();
}
