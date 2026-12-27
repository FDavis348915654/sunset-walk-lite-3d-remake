/* CDP 驱动脚本：无头 Chrome 打开页面 → 执行步骤（eval / 截图 / 等待）→ 收集报错
 * 用法：node tools/shot.mjs <url> <scenario.json> <outDir>
 * scenario: [{ "wait": 1500 }, { "eval": "window.__walk.start({clock:.5})" }, { "shot": "a.png" }]
 * 依赖：Node 22 内置 WebSocket + 本机 Chrome（CHROME 环境变量可覆盖路径）。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const [url, scenFile, outDir] = process.argv.slice(2);
if (!url || !scenFile) { console.error("usage: node tools/shot.mjs <url> <scenario.json> <outDir>"); process.exit(1); }
const steps = JSON.parse(fs.readFileSync(scenFile, "utf8"));
fs.mkdirSync(outDir || ".", { recursive: true });

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9300 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "swt-cdp-"));
const [W, H] = (process.env.VIEW || "1280,800").split(",").map(Number);
const chrome = spawn(CHROME, [
  "--headless=new", "--remote-debugging-port=" + PORT, "--user-data-dir=" + profile,
  "--window-size=" + W + "," + H, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--mute-audio",
  "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl", "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
  "about:blank"
], { stdio: ["ignore", "pipe", "pipe"] });
let chromeErr = "";
chrome.stderr.on("data", (d) => { chromeErr += d.toString(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch("http://127.0.0.1:" + PORT + "/json/list");
      const list = await r.json();
      const page = list.find((t) => t.type === "page");
      if (page) return page;
    } catch (e) {}
    await sleep(250);
  }
  throw new Error("chrome devtools not reachable\n" + chromeErr);
}

const page = await getTarget();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); p(m); return; }
  if (m.method === "Runtime.exceptionThrown") {
    const d = m.params.exceptionDetails;
    console.log("[PAGE-EXCEPTION]", d.text, d.exception ? (d.exception.description || d.exception.value) : "", d.url || "", d.lineNumber + ":" + d.columnNumber);
  } else if (m.method === "Runtime.consoleAPICalled") {
    const t = m.params.type;
    if (t === "error" || t === "warning") console.log("[console." + t + "]", m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
  } else if (m.method === "Log.entryAdded") {
    const e = m.params.entry;
    if (e.level === "error") console.log("[log.error]", e.text, e.url || "");
  }
};
function send(method, params = {}) {
  return new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
}
await send("Runtime.enable"); await send("Page.enable"); await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url });
await sleep(1200);

let failed = 0;
for (const st of steps) {
  if (st.wait) await sleep(st.wait);
  if (st.eval) {
    const r = await send("Runtime.evaluate", { expression: st.eval, awaitPromise: true, returnByValue: true });
    const res = r.result || {};
    if (res.exceptionDetails) { failed++; console.log("[EVAL-ERR]", st.eval.slice(0, 80), JSON.stringify(res.exceptionDetails).slice(0, 500)); }
    else if (res.result && res.result.value !== undefined) console.log("[eval]", st.label || st.eval.slice(0, 60), "=>", typeof res.result.value === "object" ? JSON.stringify(res.result.value) : res.result.value);
  }
  if (st.shot) {
    const r = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
    if (r.result && r.result.data) {
      const f = path.join(outDir, st.shot); fs.writeFileSync(f, Buffer.from(r.result.data, "base64")); console.log("[shot]", f);
    } else console.log("[shot-failed]", JSON.stringify(r).slice(0, 300));
  }
}
ws.close(); chrome.kill();
try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
process.exit(failed ? 1 : 0);
