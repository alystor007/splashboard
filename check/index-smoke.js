"use strict";
// Headless smoke: instrument-style live index.html — stubs /status (real
// splash schema v8) + /sys (exact serve.py contract, real 19:21 mactop
// values), rAF pump + lazy DOM shim, asserts the pipeline renders real data.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) throw new Error("no script block");
const src = m[1];

// ---- minimal DOM shim (lazy elements) ----
function el(id){ return {
  id, _txt:"", _html:"", _cls:"",
  get textContent(){return this._txt}, set textContent(v){this._txt=String(v)},
  get innerHTML(){return this._html}, set innerHTML(v){this._html=String(v)},
  get className(){return this._cls}, set className(v){this._cls=String(v)},
  setAttribute(n,v){ if(n==="class") this._cls=String(v); },
  getAttribute(n){ return n==="class"? this._cls : null; },
  style:{}, title:"",
  clientWidth:300, clientHeight:34, width:0, height:0,
  dataset:{},
  getContext(){ return {setTransform(){},clearRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){},closePath(){},fill(){},arc(){},setLineDash(){}}; },
};}
const els = {};
global.document = {
  getElementById(id){ if(!els[id]) els[id]=el(id); return els[id]; },
  body: el("__body")
};
let now = 0;
global.performance = { now: ()=>now };
let rafQ = [];
global.requestAnimationFrame = fn => { rafQ.push(fn); return rafQ.length; };
global.devicePixelRatio = 1;
global.prompt = () => null;
global.window = global;
let intervalFn = null;
global.setInterval = (fn) => { if(intervalFn===null) intervalFn=fn; return 1; };
global.clearInterval = () => {};
const pump = (n, step=16) => { for(let i=0;i<n;i++){ now+=step; const q=rafQ; rafQ=[]; q.forEach(f=>f(now)); } };
const wait = ms => new Promise(r => setTimeout(r, ms));

// ---- /sys — exact shape of serve.py build_sys() (real 2026-12-02 mactop values) ----
const SYS_PAYLOAD = {
  ok: true, ts: 123,
  system: {model:"Apple M5 Max", core_count:"18", p_core_count:"12", s_core_count:"6", gpu_core_count:"40"},
  cpu: {percent:2.36435, p:66.344, s:1.267, e:0,
        cores:[{i:0,t:"p",p:14.81},{i:1,t:"p",p:9.39},{i:2,t:"p",p:5.7},
               {i:11,t:"p",p:0.41},{i:12,t:"s",p:1.22},{i:13,t:"s",p:1.63},{i:17,t:"s",p:0}]},
  gpu: {percent:99.85015, freq_mhz:1619},
  mem: {used_gb:57.142857, total_gb:64, swap_used_gb:12.48779, swap_total_gb:13,
        compressed_gb:3.34, pressure_level:1, pressure_approx:27.467},
  dram: {read_gbs:66.58784, write_gbs:15.76266, combined_gbs:82.35049},
  power: {total_w:159.13517, gpu_w:94.66902, cpu_w:1.59745, dram_w:3.22361, ane_w:0, system_w:59.64508},
  temp: {soc_c:79.229, gpu_c:79.229, thermal:0},
  fans: [{id:0, rpm:2144}]
};

// ---- /status — real splash schema v8; 3 samples drive the aggregate math:
// decode counter A=100tok/11000ms, B=260tok/23000ms, C=300tok/26000ms
//  -> A: no prev, B: (260-100)/12s=13.33 tok/s, C: (300-260)/3s=13.33
const mk = (outTok, wallMs, req) => ({
  instance: {model:"unsloth/Qwen3.8-27B-GGUF:UD-Q6_K", pid:1, started_at:Date.now()/1000-7200},
  ready: true, memory_pressure:"nominal", thermal_state:"nominal",
  transport: {recovering:false, status_stale:false, restarts:0},
  metrics: {decode_output_tokens:outTok, decode_wall_ms:wallMs,
            ttft_ms:{p50:4000, p95:9000}, itl_ms:{p50:18, p95:55}, draft_acceptance_rate:0.8},
  state: {active_lanes: req?1:0},
  memory_plan: {budget:{maximum_batch_width:2, kv_capacity_bytes:24945623040,
                        hard_budget_bytes:51539607552, kv_capacity_tokens:749568}},
  kv: {active_bytes:4498391040},
  memory_actual: {current_bytes:43872541184, peak_bytes:49000000000},
  admission: {waiting:0, oldest_wait_ms:0, suspended:0},
  scheduler: {queued:0, waiting_resources:0, waiting_prefix:0, waiting_mask:0,
              prefilling:0, decoding:req?1:0, terminal:0},
  requests: {submitted:10, completed:9, cancelled:0, failed:0, timed_out:0},
  disk: {used_bytes:1000000000, limit_bytes:34359738368},
  active_requests: req?[req]:[]
});
const reqA = {id:489, phase:"decode", priority:"normal", prompt_tokens:64, prompt_processed:64,
              generated_tokens:10, max_new_tokens:180, age_ms:120};
const reqB = {id:489, phase:"decode", priority:"normal", prompt_tokens:64, prompt_processed:64,
              generated_tokens:23, max_new_tokens:180, age_ms:276};
const queue = [mk(100,11000,reqA), mk(260,23000,reqB), mk(300,26000,null)];
let last = queue[queue.length-1];
let sysCalls = 0;
global.fetch = async url => {
  if (url === "/sys") { sysCalls++; return {ok:true, json:async()=>SYS_PAYLOAD}; }
  if (!url.startsWith("http://192.168.1.37:8000")) throw new Error("bad base: "+url);
  const s = queue.length ? queue.shift() : null;
  if (!s) return {ok:false, status:500};
  return {ok:true, json:async()=>s};
};
global.location = { hostname:"192.168.1.37", search:"" };

vm.runInThisContext(src);
const t = id => (els[id]? els[id].textContent : "(missing)");
const h = id => (els[id]? els[id].innerHTML : "(missing)");

(async () => {
  await wait(30); // auto tick (sample A) + auto sysTick

  // --- header: real data (model · host · RAM), state word, sys tiles ---
  if (!/^Qwen3\.8-27B/.test(t("sub").trim())) throw new Error("sub model: "+t("sub"));
  if (!/M5 Max/.test(t("sub"))) throw new Error("sub host: "+t("sub"));
  if (!/64 GB/.test(t("sub"))) throw new Error("sub ram: "+t("sub"));
  if (!/BUSY · 1/.test(t("stateword"))) throw new Error("stateword busy@A: "+t("stateword"));
  if (!/^99\.[89]$/.test(t("sys-gpu"))) throw new Error("sys gpu: "+t("sys-gpu"));
  if (t("sys-gpumhz") !== "1,619") throw new Error("sys mhz: "+t("sys-gpumhz"));
  if (t("sys-gpuw") !== "95") throw new Error("sys gpuw: "+t("sys-gpuw"));
  if (!/57\.1 \/ 64\.0 G/.test(t("sys-memtxt"))) throw new Error("sys mem: "+t("sys-memtxt"));
  if (!/^82$/.test(t("sys-bw"))) throw new Error("sys bw: "+t("sys-bw"));
  if (!/^159$/.test(t("sys-pow"))) throw new Error("sys power: "+t("sys-pow"));
  if (h("sys-cores").indexOf("t-s") < 0) throw new Error("sys cores: no S-core class");
  if (!/Nominal/.test(h("sys-therm"))) throw new Error("sys thermal: "+h("sys-therm"));
  if (sysCalls < 1) throw new Error("/sys never polled");

  // --- busy: sample B -> aggregate 13.3 tok/s, live card with rate ---
  await intervalFn(); await wait(10);
  pump(3, 50);
  if (!/^13\.3$/.test(t("agg"))) throw new Error("agg: "+t("agg"));
  if (!/BUSY · 1/.test(t("stateword"))) throw new Error("stateword busy: "+t("stateword"));
  if (!/S1/.test(h("cards"))) throw new Error("card label: "+h("cards").slice(0,100));
  if (!/#489/.test(h("cards"))) throw new Error("card rid");
  const rateM = h("cards").match(/crv">([\d.]+)/);
  if (!rateM || +rateM[1] < 8) throw new Error("card rate: "+(rateM&&rateM[1]));
  if (!/decode/.test(h("cards"))) throw new Error("card phase");
  if (!/4\.2 \/ 23\.2 G/.test(t("kvtxt"))) throw new Error("kv tank: "+t("kvtxt"));
  if (!/40\.9 \/ 48\.0 G/.test(t("memtxt"))) throw new Error("mem tank: "+t("memtxt"));
  if (h("lanes").split("seg ").length < 3) throw new Error("lanes segs: "+h("lanes"));

  // --- idle: sample C -> card leaves, ledger entry, sparkline history ---
  await intervalFn(); await wait(10);
  if (!/IDLE/.test(t("stateword"))) throw new Error("stateword idle: "+t("stateword"));
  if (h("cards").indexOf("S1") >= 0) throw new Error("card should be gone");
  if (!/S1/.test(h("ledger")) || !/tok/.test(h("ledger"))) throw new Error("ledger: "+h("ledger"));
  if (!/13\.3/.test(t("peak"))) throw new Error("peak: "+t("peak"));

  // --- engine down: red state everywhere, sys keeps last good value ---
  await intervalFn(); await wait(10); // fetch -> 500 -> offline
  if (!/OFFLINE/.test(t("stateword"))) throw new Error("stateword down: "+t("stateword"));
  if (document.body.dataset.state !== "down") throw new Error("body data-state: "+document.body.dataset.state);
  if (!/engine offline/.test(h("cards"))) throw new Error("down cards: "+h("cards").slice(0,60));
  if (t("sys-gpu") === "–") throw new Error("sys cleared on engine down: "+t("sys-gpu"));

  console.log("SMOKE OK — instrument index: /status pipeline + /sys pipeline render real data");
})().catch(e => { console.error("SMOKE FAIL:", e.message); process.exit(1); });
