// Regenerate media/mockup.gif — the README hero.
//
// Builds a capture harness from the REAL index.html (so the gif can never
// drift from the UI), stubs fetch with fake trio-scenario data, drives it in
// headless Chrome over raw CDP (no puppeteer), screenshots for 15 s as fast
// as the compositor allows (~3-4 fps here — capture-bound, same cadence as
// the original gif), encoded at the measured rate so playback is real-time.
// Two-pass palette via ffmpeg.
//
// Usage:  node check/mockup-gif.mjs [--seconds 15] [--fps 10]
// Needs:  ffmpeg on PATH + a Chrome/Chromium binary (auto-found: $CHROME_BIN,
//         standard app locations, then ~/.hermes/tools/chromium-*).
//
// Scenario (seconds from page load):
//   0-2      idle
//   2-8      trio busy (3 cards, tok/s climbs, KV fills)
//   8        parked chip clicked  -> switch dispatch
//   8.4-8.7  engine down (OFFLINE)
//   8.7-9.5  new model recovering (chips + port flipped)
//   9.5-12   duo busy on the new model
//   12       restart clicked      -> OFFLINE
//   12.8-13.4 recovering again
//   13.4-15  drain to idle
import { spawn, spawnSync, execSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : dflt;
};
const SECONDS = arg("seconds", 15);
const FPS = arg("fps", 10);

/* ── browser resolution ── */
function findChrome(){
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN))
    return process.env.CHROME_BIN;
  for (const c of [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ]) if (fs.existsSync(c)) return c;
  // Hermes tools chromium (newest first)
  try {
    const dirs = execSync("ls -d $HOME/.hermes/tools/chromium-*/ 2>/dev/null | sort -V -r",
                          { shell: "/bin/bash" }).toString().trim();
    for (const d of dirs.split("\n").filter(Boolean)) {
      const hit = execSync(`find "${d}" -maxdepth 7 -type f -path "*Contents/MacOS/*" 2>/dev/null | head -1`,
                           { shell: "/bin/bash" }).toString().trim();
      if (hit && fs.existsSync(hit)) return hit;
    }
  } catch { /* fall through */ }
  throw new Error("no Chrome/Chromium found — set CHROME_BIN");
}

/* ── harness: the real page + stubs ── */
const STUB = String.raw`
/* mockup-gif harness — generated fake data + scripted scenario */
(function(){
  window.confirm = function(){ return true; };
  window.__ctl = [];
  var T0 = Date.now();
  var M27 = { model: "unsloth/Qwen3.8-27B-GGUF:UD-Q6_K", port: 8000 };
  var M4  = { model: "unsloth/Qwen4-35B-A3B-GGUF:UD-Q6_K", port: 8001 };
  var M = M27;                       // flipped by the driver at the switch
  var tok = 850;                     // cumulative decode tokens (monotonic)
  var lastPoll = Date.now();

  function t(){ return Date.now() - T0; }
  function phase(x){
    if (x < 2000)  return "idle";
    if (x < 8000)  return "busy";
    if (x < 8400)  return "busy";        // click dispatched; engine still up
    if (x < 8700)  return "down1";
    if (x < 9500)  return "rec1";
    if (x < 12000) return "busy2";
    if (x < 12800) return "down2";
    if (x < 13400) return "rec2";
    return "idle2";
  }
  function req(id, ph, gen, age, procs){
    return { id: id, phase: ph, priority: "normal", prompt_tokens: 64,
             prompt_processed: procs == null ? 64 : procs, generated_tokens: gen,
             max_new_tokens: 180, age_ms: age };
  }
  function statusFor(x){
    var ph = phase(x), up = (x < 8700 ? 7200 : (x - 8700) / 1000) ;
    var inst = { model: M.model, pid: 4242, started_at: Date.now()/1000 - up };
    var base = {
      instance: inst, ready: true,
      memory_pressure: "nominal", thermal_state: "nominal",
      transport: { recovering: false, status_stale: false,
                   restarts: x < 8700 ? 0 : (x < 12800 ? 1 : 2) },
      metrics: { decode_output_tokens: tok, decode_wall_ms: Math.max(1, (tok - 850) * 8),
                 ttft_ms: { p50: 4000, p95: 9000 }, itl_ms: { p50: 18, p95: 55 },
                 draft_acceptance_rate: 0.8 },
      state: { active_lanes: 0 },
      memory_plan: { budget: { maximum_batch_width: 2, kv_capacity_bytes: 24945623040,
                     hard_budget_bytes: 51539607552, kv_capacity_tokens: 749568 } },
      kv: { active_bytes: 1200000000 },
      memory_actual: { current_bytes: 38000000000, peak_bytes: 49000000000 },
      admission: { waiting: 0, oldest_wait_ms: 0, suspended: 0 },
      scheduler: { queued: 0, waiting_resources: 0, waiting_prefix: 0, waiting_mask: 0,
                   prefilling: 0, decoding: 0, terminal: 0 },
      requests: { submitted: 0, completed: 0, cancelled: 0, failed: 0, timed_out: 0 },
      disk: { used_bytes: 1000000000, limit_bytes: 34359738368 },
      active_requests: []
    };
    if (ph === "rec1" || ph === "rec2") {
      base.transport.recovering = true;
      base.kv.active_bytes = 1500000000;
      return base;
    }
    if (ph === "idle" || ph === "idle2") return base;
    if (ph === "down1" || ph === "down2") return null;   // fetch throws
    if (ph === "busy") {
      var el = (x - 2000) / 1000;
      tok += Math.round(120 * (Date.now() - lastPoll) / 1000);
      base.state.active_lanes = 2;
      base.kv.active_bytes = Math.min(8500000000, 1200000000 + el * 2200000000);
      base.memory_actual.current_bytes = 43800000000;
      base.scheduler.prefilling = 1; base.scheduler.decoding = 2;
      base.requests = { submitted: 3, completed: 0, cancelled: 0, failed: 0, timed_out: 0 };
      base.active_requests = [
        req(489, "decode",  Math.round(el * 26), Math.round(el * 1000) + 120),
        req(490, "decode",  Math.round(el * 19), Math.round(el * 1000) + 640),
        req(491, "prefill", 0, Math.round(el * 1000) + 1500, Math.min(64, Math.round(el * 32)))
      ];
    }
    if (ph === "busy2") {
      var el2 = (x - 9500) / 1000;
      tok += Math.round(95 * (Date.now() - lastPoll) / 1000);
      base.state.active_lanes = 2;
      base.kv.active_bytes = Math.min(7500000000, 1500000000 + el2 * 1900000000);
      base.memory_actual.current_bytes = 42500000000;
      base.scheduler.decoding = 2;
      base.requests = { submitted: 5, completed: 3, cancelled: 0, failed: 0, timed_out: 0 };
      base.active_requests = [
        req(492, "decode", Math.round(el2 * 24), Math.round(el2 * 1000) + 210),
        req(493, "decode", Math.round(el2 * 17), Math.round(el2 * 1000) + 730)
      ];
    }
    return base;
  }
  function sysFor(){
    var j = function(v, a){ return v + (Math.random() * 2 - 1) * a; };
    return {
      ok: true, ts: Date.now() / 1000,
      system: { model: "Apple M5 Max", core_count: "18", p_core_count: "12",
                s_core_count: "6", gpu_core_count: "40" },
      cpu: { percent: j(12.4, 3), p: j(66, 6), s: j(1.3, 0.6), e: 0,
             cores: [{i:0,t:"p",p:14.8},{i:1,t:"p",p:9.4},{i:2,t:"p",p:5.7},
                     {i:11,t:"p",p:0.4},{i:12,t:"s",p:1.2},{i:13,t:"s",p:1.6},{i:17,t:"s",p:0}] },
      gpu: { percent: j(97.5, 2.4), freq_mhz: j(1619, 12) },
      mem: { used_gb: j(57.1, 0.4), total_gb: 64, swap_used_gb: 12.5, swap_total_gb: 13,
             compressed_gb: 3.3, pressure_level: 1, pressure_approx: 27.5 },
      dram: { read_gbs: j(66.6, 5), write_gbs: j(15.8, 2), combined_gbs: j(82.4, 6) },
      power: { total_w: j(159, 6), gpu_w: j(94.7, 4), cpu_w: j(1.6, 0.4),
               dram_w: j(3.2, 0.5), ane_w: 0, system_w: j(59.6, 3) },
      temp: { soc_c: j(79.2, 0.8), gpu_c: j(79.2, 0.8), thermal: 0 },
      fans: [{ id: 0, name: "Fan 0", rpm: j(2144, 40) }, { id: 1, name: "Fan 1", rpm: j(1980, 40) }],
      ane: { active: 40.4, gbs: 8 },
      splash: {
        version: "1.7.6", port: M.port, model: M.model, active: null, up: true,
        profiles: {
          "Qwen3.8-27B-GGUF:UD-Q6_K": { model: M27.model, port: "8000" },
          "q4-35b": { model: M4.model, port: "8001" }
        }
      }
    };
  }
  window.fetch = async function(url, opts){
    var u = String(url), x = t();
    if (/\/sys$/.test(u)) return { ok: true, json: async function(){ return sysFor(); } };
    if (/\/control$/.test(u)) {
      window.__ctl.push(JSON.parse((opts && opts.body) || "{}"));
      return { ok: true, json: async function(){ return { ok: true, detail: "dispatched" }; } };
    }
    if (/\/status$/.test(u)) {
      var s = statusFor(x);          // increments tok off the PREVIOUS poll
      lastPoll = Date.now();
      if (s === null) throw new Error("ECONNREFUSED");
      return { ok: true, json: async function(){ return s; } };
    }
    throw new Error("harness: unexpected fetch " + u);
  };
  // driver: chip click -> model swap -> restart click
  setTimeout(function(){
    var c = document.querySelector("#profiles .chip:not(.active)");
    if (c) c.click();
  }, 8000);
  setTimeout(function(){ M = M4; }, 8700);
  setTimeout(function(){
    var b = document.getElementById("restart");
    if (b) b.click();
  }, 12000);
})();
`;

function buildHarness(){
  const html = fs.readFileSync(path.join(REPO, "index.html"), "utf8");
  if (!html.includes("<script>")) throw new Error("index.html has no <script> block");
  const harness = html.replace("<script>", "<script>" + STUB + "</script>\n<script>");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mockup-gif-"));
  const file = path.join(dir, "harness.html");
  fs.writeFileSync(file, harness);
  return { dir, file };
}

/* ── minimal CDP client over the global WebSocket ── */
class CDP {
  constructor(ws){
    this.ws = ws; this.nextId = 0; this.pending = new Map(); this.handlers = {};
    ws.addEventListener("message", ev => {
      const m = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
      if (m.id !== undefined && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? rej(new Error(m.method + ": " + m.error.message)) : res(m.result);
      } else if (m.method) {
        (this.handlers[m.method] || []).forEach(fn => fn(m.params));
      }
    });
  }
  on(method, fn){ (this.handlers[method] = this.handlers[method] || []).push(fn); }
  once(method){
    return new Promise(res => {
      const fn = p => { (this.handlers[method] = this.handlers[method] || []).splice(
        this.handlers[method].indexOf(fn), 1); res(p); };
      this.on(method, fn);
    });
  }
  send(method, params, sessionId){
    return new Promise((res, rej) => {
      const id = ++this.nextId;
      this.pending.set(id, { res, rej });
      const msg = { id, method, params: params || {} };
      if (sessionId) msg.sessionId = sessionId;
      this.ws.send(JSON.stringify(msg));
    });
  }
}

async function launchChrome(bin){
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "mockup-gif-chrome-"));
  const child = spawn(bin, [
    "--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + userData,
    "--no-first-run", "--no-default-browser-check", "--disable-gpu",
    "--hide-scrollbars", "--mute-audio", "--disable-extensions",
    "--window-size=960,1199", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((res, rej) => {
    let buf = "";
    const to = setTimeout(() => rej(new Error("chrome: no DevTools URL in 20 s\n" + buf)), 20000);
    child.stderr.on("data", d => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(to); res(m[1]); }
    });
    child.on("exit", code => { clearTimeout(to); rej(new Error("chrome exited early: " + code + "\n" + buf)); });
  });
  return { child, userData, wsUrl };
}

/* ── main ── */
const bin = findChrome();
console.log("chrome:", bin);
const { dir: hDir, file: hFile } = buildHarness();
console.log("harness:", hFile);
const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), "mockup-gif-frames-"));
let launched = null;
try {
  launched = await launchChrome(bin);
  const ws = new WebSocket(launched.wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws connect failed")), { once: true });
  });
  const cdp = new CDP(ws);
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  await cdp.send("Page.enable", {}, sessionId);
  // Pin the viewport to the tallest observed page height (3-card busy = 1199px):
  // every frame MUST be the same size — ffmpeg's image2 demuxer stops at the
  // first dimension change, so mixed-height full-page captures truncate the gif.
  await cdp.send("Emulation.setDeviceMetricsOverride",
                 { width: 960, height: 1199, deviceScaleFactor: 1, mobile: false }, sessionId);
  const loaded = cdp.once("Page.loadEventFired");
  await cdp.send("Page.navigate", { url: "file://" + hFile }, sessionId);
  await Promise.race([loaded, new Promise(r => setTimeout(r, 8000))]);
  console.log("page loaded — capturing");

  const durMs = SECONDS * 1000, pace = 1000 / FPS;
  const t0 = Date.now();
  let n = 0;
  while (Date.now() - t0 < durMs) {
    const shot = await cdp.send("Page.captureScreenshot",
                                { format: "png", captureBeyondViewport: false }, sessionId);
    fs.writeFileSync(path.join(framesDir, "frame_" + String(n).padStart(4, "0") + ".png"),
                     Buffer.from(shot.data, "base64"));
    n++;
    const elapsed = Date.now() - t0;
    const nextDue = n * pace;
    if (nextDue > elapsed) await new Promise(r => setTimeout(r, Math.min(nextDue - elapsed, 500)));
  }
  const took = (Date.now() - t0) / 1000;
  console.log("frames:", n, "in", took.toFixed(1) + "s");
  ws.close();

  const out = path.join(REPO, "media", "mockup.gif");
  const fps = (n / took).toFixed(4);
  const ffmpegArgs = [
    "-y", "-loglevel", "error", "-start_number", "0",
    "-framerate", fps, "-i", path.join(framesDir, "frame_%04d.png"),
    "-vf", "split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4",
    "-loop", "0", out,
  ];
  console.log("encoding:", ["ffmpeg", ...ffmpegArgs].join(" "));
  const ff = spawnSync("ffmpeg", ffmpegArgs, { stdio: "inherit" });
  if (ff.status !== 0) throw new Error("ffmpeg exited " + ff.status);
  const sz = fs.statSync(out).size;
  console.log("WROTE", out, (sz / 1048576).toFixed(2) + " MB", "|", n, "frames @", fps, "fps |", took.toFixed(1) + "s wall");
} finally {
  if (launched) {
    try { launched.child.kill("SIGTERM"); } catch {}
    setTimeout(() => { try { launched.child.kill("SIGKILL"); } catch {} }, 2000).unref?.();
    try { fs.rmSync(launched.userData, { recursive: true, force: true }); } catch {}
  }
  try { fs.rmSync(hDir, { recursive: true, force: true }); } catch {}
  // frames kept for QC; remove with --clean-frames
  if (argv.includes("--clean-frames")) { try { fs.rmSync(framesDir, { recursive: true, force: true }); } catch {} }
  else console.log("frames:", framesDir);
}
