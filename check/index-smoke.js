"use strict";
// Headless smoke: instrument-style live index.html — stubs /status (real
// splash schema v8) + /sys (exact serve.py contract, real 19:21 mactop
// values), mini-DOM + rAF pump. Asserts real data renders AND that card
// nodes are persistent (created once, updated in place — no per-tick
// innerHTML rebuild that would replay the cardin animation).
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) throw new Error("no script block");
const src = m[1];

/* ── tiny HTML parser → element tree ── */
function parseHTML(srcHtml){
  const VOID = new Set(["br","hr","img","input","meta","link","rect","path","circle","line"]);
  const root = { children: [] };
  const stack = [root];
  let i = 0;
  const tok = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9]*)>|<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*?)>|([^<]+)/g;
  let t;
  while ((t = tok.exec(srcHtml)) !== null){
    const top = stack[stack.length-1];
    if(t[1] !== undefined){                      // closing
      for(let j=stack.length-1;j>0;j--){
        if(stack[j].tag === t[1].toLowerCase()){ stack.length = j; break; }
      }
    } else if(t[2] !== undefined){              // opening
      const tag = t[2].toLowerCase();
      const el = { tag, attrs: parseAttrs(t[3]||""), children: [], text: "", parent: stack[stack.length-1] };
      top.children.push(el);
      if(!VOID.has(tag)) stack.push(el);
    } else if(t[4] !== undefined){              // text
      top.text += t[4];
    }
  }
  return root.children;
}
function parseAttrs(s){
  const out = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"|([a-zA-Z_:][\w:.-]*)\s*=\s*'([^']*)'|([a-zA-Z_:][\w:.-]*)/g;
  let a;
  while((a = re.exec(s)) !== null){
    if(a[1]) out[a[1]] = a[2];
    else if(a[3]) out[a[3]] = a[4];
    else if(a[5]) out[a[5]] = "";
  }
  return out;
}

/* ── element wrapper with query support ── */
let CREATE_COUNT = 0;
function mkEl(tag){
  const classes = new Set();
  const el = {
    tag: tag||"div",
    _children: [], _parent: null,
    _txt: "", _html: "",
    dataset: {},
    style: { setProperty(){}, width:"", height:"", getPropertyValue:()=>"", opacity:1 },
    clientWidth: 300, clientHeight: 34, width: 0, height: 0,
    get className(){ return [...classes].join(" "); },
    set className(v){ classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c=>classes.add(c)); },
    get textContent(){
      if(this._children.length) return this._children.map(c=>c.textContent).join("");
      return this._txt;
    },
    set textContent(v){ this._txt = String(v); this._children = []; this._html = ""; },
    get innerHTML(){ return this._html; },
    set innerHTML(v){
      this._html = String(v);
      this._children = buildTree(String(v));
      this._txt = "";
    },
    appendChild(c){ c._parent = this; this._children.push(c); return c; },
    remove(){ if(this._parent){ const i=this._parent._children.indexOf(this); if(i>=0)this._parent._children.splice(i,1); this._parent=null; } },
    querySelector(sel){ return this._query(sel, true); },
    querySelectorAll(sel){ return this._query(sel, false); },
    getContext(){ return {setTransform(){},clearRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){},closePath(){},fill(){},arc(){},setLineDash(){}}; },
    _classes(){ return classes; },
    _match(sel){ return matchBase(this, sel, this._classes()); },
    _query(sel, first){
      const out = [];
      const parts = sel.split(/\s*>\s*/);
      const walk = (c, chain) => {
        for(const ch of c._children){
          const chain2 = chain.concat([ch]);
          if(matchParts(ch, parts, chain2)){ out.push(ch); if(first) return; }
          walk(ch, chain2);
        }
      };
      walk(this, [this]);
      return first ? (out[0]||null) : out;
    }
  };
  el.classList = {
    add:(...c)=>{ c.forEach(x=>classes.add(x)); },
    remove:(...c)=>{ c.forEach(x=>classes.delete(x)); },
    contains: c => classes.has(c),
    toggle: c => classes.has(c) ? (classes.delete(c),false) : (classes.add(c),true)
  };
  return el;
}
function buildTree(htmlStr){
  const parsed = parseHTML(htmlStr);
  return parsed.map(p => toEl(p));
}
function toEl(p){
  const el = mkEl(p.tag);
  if(p.attrs.class) el.className = p.attrs.class;
  for(const k in p.attrs){ if(k.startsWith("data-")) el.dataset[k.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())] = p.attrs[k]; }
  if(p.text) el._txt = p.text;
  el._children = p.children.map(toEl);
  return el;
}
function matchParts(el, parts, chain){
  // parts[last] must match el; parts[i] matches the i-th ancestor up from el
  const n = parts.length;
  if(chain.length < n) return false;
  for(let i=0;i<n;i++){
    const node = chain[chain.length - n + i];
    if(!matchBase(node, parts[i], node._classes())) return false;
  }
  return true;
}
function matchBase(el, sel, classes){
  sel = sel.trim();
  // compound like .card:not(.out)
  let m = sel.match(/^([^.#:\[]+|\.[-\w]+|#[\w-]+|\[.*?\])(?::not\(\.[-\w]+\))?$/);
  const base = m ? m[1] : sel;
  const notPart = sel.match(/:not\(\.([-\w]+)\)/);
  let ok = true;
  if(base[0] === ".") ok = ok && classes.has(base.slice(1));
  else if(base[0] === "#") ok = ok && (el.tag === base.slice(1));
  else if(base.startsWith("[")){
    const mm = base.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if(mm){ const dv = el.dataset[mm[1].replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]; ok = ok && (mm[2]==null ? dv!==undefined : dv===mm[2]); }
  } else { ok = ok && (el.tag === base); }
  if(notPart) ok = ok && !classes.has(notPart[1]);
  return ok;
}

const els = {};
const body = mkEl("body");
global.document = {
  getElementById(id){ if(!els[id]) els[id] = mkEl("div"); return els[id]; },
  createElement(tag){ const e = mkEl(tag); CREATE_COUNT++; return e; },
  body,
};
let rafQ = [];
global.requestAnimationFrame = fn => { rafQ.push(fn); return rafQ.length; };
global.devicePixelRatio = 1;
global.prompt = () => null;
global.window = global;
global.setTimeout = () => 0;
global.clearTimeout = () => {};
global.clearInterval = () => {};
let intervalFn = null;
global.setInterval = fn => { if(intervalFn===null) intervalFn=fn; return 1; };
global.location = { hostname:"192.168.1.37", search:"" };
let now = 0;
global.performance = { now: ()=>now };
const pump = (n, step=16) => { for(let i=0;i<n;i++){ now+=step; const q=rafQ; rafQ=[]; q.forEach(f=>f(now)); } };
const wait = ms => new Promise(r => setImmediate(r));

/* /sys — exact serve.py build_sys() shape (real 2026-12-02 mactop values) */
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
  fans: [{id:0, name:"Fan 0", rpm:2144}, {id:1, name:"Fan 1", rpm:1980}],
  ane: {active:40.4, gbs:8},
  // splash control block — exact serve.py shape (plist found, 2 profiles)
  splash: {
    version: "1.7.6", port: 8000,
    model: "unsloth/Qwen3.8-27B-GGUF:UD-Q6_K", active: null, up: true,
    profiles: {
      "Qwen3.8-27B-GGUF:UD-Q6_K": {model: "unsloth/Qwen3.8-27B-GGUF:UD-Q6_K", port: "8000"},
      "q4-35b": {model: "unsloth/Qwen4-35B-A3B-GGUF:UD-Q6_K", port: "8001"}
    }
  }
};
/* /status — real splash schema v8 */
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
const reqBpre = {id:489, phase:"prefill", priority:"normal", prompt_tokens:64, prompt_processed:32,
                 generated_tokens:0, max_new_tokens:180, age_ms:60};
const reqB = {id:489, phase:"decode", priority:"normal", prompt_tokens:64, prompt_processed:64,
              generated_tokens:23, max_new_tokens:180, age_ms:276};
const queue = [mk(100,11000,reqA), mk(100,11000,reqBpre), mk(260,23000,reqB), mk(300,26000,null)];
let sysCalls = 0;
let sysPayload = SYS_PAYLOAD;
let ctlCalls = [];
let lastStatusBase = null;
global.fetch = async (url, opts) => {
  if (url === "/sys") { sysCalls++; return {ok:true, json:async()=>sysPayload}; }
  if (url === "/control") {
    ctlCalls.push(JSON.parse((opts && opts.body) || "{}"));
    return {ok:true, json:async()=>({ok:true, detail:"dispatched"})};
  }
  if (!/^http:\/\/192\.168\.1\.37:800[01]\/status$/.test(url)) throw new Error("bad base: " + url);
  lastStatusBase = url.split("/status")[0];
  const s = queue.length ? queue.shift() : null;
  if (!s) return {ok:false, status:500};
  return {ok:true, json:async()=>s};
};
global.confirm = () => true;

vm.runInThisContext(src);
const t = id => (els[id]? els[id].textContent : "(missing)");
const cardsEl = () => els["cards"];

(async () => {
  await wait(30);

  // header: real data (model · splash version · host · RAM)
  if (!/^Qwen3\.8-27B/.test(t("sub").trim())) throw new Error("sub model: "+t("sub"));
  if (!/splash 1\.7\.6/.test(t("sub"))) throw new Error("sub engine version: "+t("sub"));
  if (!/M5 Max/.test(t("sub"))) throw new Error("sub host: "+t("sub"));
  if (!/64 GB/.test(t("sub"))) throw new Error("sub ram: "+t("sub"));
  // profile chips: active (27b) + parked (q4), restart button visible
  const chips = els["profiles"].querySelectorAll(".chip");
  if (chips.length !== 2) throw new Error("chip count: "+chips.length);
  if (chips[0].textContent !== "Q3.8 27B Q6_K" || !chips[0]._classes().has("active"))
    throw new Error("active chip: "+chips[0].textContent+" "+chips[0].className);
  if (chips[1].textContent !== "Q4 35B A3B Q6_K") throw new Error("parked chip: "+chips[1].textContent);
  if (els["restart"].style.display === "none") throw new Error("restart button hidden");
  // clicking the parked chip dispatches the switch with its profile id
  chips[1].onclick();
  if (JSON.stringify(ctlCalls) !== JSON.stringify([{action:"switch", profile:"q4-35b"}]))
    throw new Error("control dispatch: "+JSON.stringify(ctlCalls));
  // restart button dispatches restart
  els["restart"].onclick();
  if (JSON.stringify(ctlCalls) !== JSON.stringify([{action:"switch", profile:"q4-35b"},{action:"restart"}]))
    throw new Error("control dispatch 2: "+JSON.stringify(ctlCalls));
  if (!/^99\.[89]$/.test(t("sys-gpu"))) throw new Error("sys gpu: "+t("sys-gpu"));
  if (t("sys-gpumhz") !== "1,619") throw new Error("sys mhz: "+t("sys-gpumhz"));
  if (!/^159$/.test(t("sys-pow"))) throw new Error("sys power: "+t("sys-pow"));
  // ANE card: powered/idle from the headless stream (ane_active) + fabric BW sub
  if (t("sys-ane") !== "POWERED") throw new Error("sys ane state: "+t("sys-ane"));
  if (!/v2 ok/.test(els["sys-ane"].className)) throw new Error("sys ane class: "+els["sys-ane"].className);
  if (!/8\.0 GB\/s fabric/.test(t("sys-anesub"))) throw new Error("sys ane sub: "+t("sys-anesub"));
  // thermals split boxes: cpu, gpu, thermal, one per fan (5 total)
  const therm = els["sys-therm"].querySelectorAll("div > div");
  const thermHtml = els["sys-therm"]._html;
  if (!/cpu/.test(thermHtml) || !/gpu/.test(thermHtml)) throw new Error("thermals missing cpu/gpu: "+thermHtml.slice(0,120));
  if (!/Fan 0/.test(thermHtml) || !/Fan 1/.test(thermHtml)) throw new Error("fan boxes missing: "+thermHtml.slice(0,200));
  if ((thermHtml.match(/<div class="ek">/g)||[]).length !== 5) throw new Error("expected 5 therm boxes (cpu,gpu,thermal,fan0,fan1): "+(thermHtml.match(/<div class="ek">/g)||[]).length);
  if (!/79°/.test(thermHtml)) throw new Error("cpu temp value missing: "+thermHtml.slice(0,120));
  if (!/1,650|2,144/.test(thermHtml)) throw new Error("fan rpm missing: "+thermHtml.slice(0,200));
  if (sysCalls < 1) throw new Error("/sys never polled");

  // ANE cosmetic gate: no data (ane:null, first ~2 s or reused exporter) → IDLE dim; data → POWERED
  sysPayload = { ...SYS_PAYLOAD, ane: null };
  await sysTick();
  if (t("sys-ane") !== "IDLE") throw new Error("ane gate: no data must gate to idle, got "+t("sys-ane"));
  if (!/v2 idle/.test(els["sys-ane"].className)) throw new Error("ane gate class: "+els["sys-ane"].className);
  if (t("sys-anesub") !== "–") throw new Error("ane gate sub: "+t("sys-anesub"));
  sysPayload = { ...SYS_PAYLOAD, ane: { active:0, gbs:8 } };   // data present, ane_active=0 → still idle
  await sysTick();
  if (t("sys-ane") !== "IDLE") throw new Error("ane zero active must stay idle, got "+t("sys-ane"));
  if (!/8\.0 GB\/s fabric/.test(t("sys-anesub"))) throw new Error("ane sub with data: "+t("sys-anesub"));
  sysPayload = SYS_PAYLOAD;
  await sysTick();
  if (t("sys-ane") !== "POWERED") throw new Error("ane gate: powered again, got "+t("sys-ane"));

  // initial engine endpoint is the page's host on the active port
  if (lastStatusBase !== "http://192.168.1.37:8000") throw new Error("initial engine base: "+lastStatusBase);

  // sample A created exactly one card node
  if (CREATE_COUNT !== 1) throw new Error("expected 1 card node created, got "+CREATE_COUNT);
  const live = () => cardsEl().querySelectorAll(".card:not(.out)");
  if (live().length !== 1) throw new Error("expected 1 live card, got "+live().length);

  // sample B (prefill): updates the SAME node, bar = real prefill progress 32/64 = 50%, amber
  await intervalFn(); await wait(10); pump(3, 50);
  if (CREATE_COUNT !== 1) throw new Error("card re-created on update (FLASH): "+CREATE_COUNT);
  if (live().length !== 1) throw new Error("live card count changed: "+live().length);
  const card = live()[0];
  if (card.dataset.reqid !== "489") throw new Error("card reqid: "+card.dataset.reqid);
  const bar = card.querySelector(".cbar > i");
  if (!bar) throw new Error("bar node missing");
  if (bar.style.width !== "50.0%") throw new Error("prefill bar not 50% (real prompt progress): "+bar.style.width);
  if (!bar._classes().has("warn")) throw new Error("prefill bar not amber: "+bar._classes());
  if (card._classes().has("queued")) throw new Error("prefill card should map to prefill phase, not queued");

  // sample C (decode): bar becomes the pace gauge (age/typical), green, ≈ label present
  await intervalFn(); await wait(10); pump(3, 50);
  if (!/^13\.3$/.test(t("agg"))) throw new Error("agg: "+t("agg"));
  if (CREATE_COUNT !== 1) throw new Error("card re-created (FLASH): "+CREATE_COUNT);
  const card2 = live()[0];
  if (card2 !== card) throw new Error("card node identity changed");
  const bar2 = card2.querySelector(".cbar > i");
  if (bar2.style.width !== "4.0%") throw new Error("decode gauge should be age/30000 clamped min: "+bar2.style.width);
  if (bar2._classes().has("warn")) throw new Error("decode bar should be green, not amber");
  if (!card2.querySelector(".gaugelab")) throw new Error("gauge ≈ label missing");
  const crv = card2.querySelector(".crv");
  if (!crv || !/[\d.]+/.test(crv.textContent)) throw new Error("card rate: "+(crv&&crv.textContent));
  const cv = card2.querySelectorAll(".cv");
  if (cv.length !== 3) throw new Error("card cv count: "+cv.length);
  if (!/64/.test(cv[0].textContent)) throw new Error("card prompt cv: "+cv[0].textContent);

  // sample D: finished → node gets .out (kept, fading), not destroyed
  await intervalFn(); await wait(10);
  if (CREATE_COUNT !== 1) throw new Error("card re-created on completion: "+CREATE_COUNT);
  if (live().length !== 0) throw new Error("finished card still live (should be .out): "+live().length);
  if (!/S1/.test(els["ledger"]._html)) throw new Error("ledger missing S1");
  if (!/13\.3/.test(t("peak"))) throw new Error("peak: "+t("peak"));

  // engine down: OFFLINE, cards hidden (kept alive), sys holds last good value
  // (after verifying the port re-point doesn't consume samples)
  // profile switch → /sys says port 8001 → the next /status poll re-points
  // to :8001 (engine endpoint is live, no page reload needed)
  sysPayload = { ...SYS_PAYLOAD, splash: { ...SYS_PAYLOAD.splash, port: 8001 } };
  await sysTick();
  await intervalFn(); await wait(10);
  if (lastStatusBase !== "http://192.168.1.37:8001") throw new Error("engine base not re-pointed: "+lastStatusBase);
  sysPayload = SYS_PAYLOAD; // restore (queue is now empty → next tick is the down case)

  await intervalFn(); await wait(10);
  if (!/OFFLINE/.test(t("stateword"))) throw new Error("stateword down: "+t("stateword"));
  if (body.dataset && body.dataset.state !== "down") throw new Error("body data-state: "+(body.dataset&&body.dataset.state));
  if (!/engine offline/.test(els["cards-off"]._html)) throw new Error("cards-off: "+els["cards-off"]._html);
  if (t("sys-gpu") === "–") throw new Error("sys cleared on down: "+t("sys-gpu"));

  console.log("SMOKE OK — persistent card nodes (no per-tick rebuild), /status + /sys render real data");
})().catch(e => { console.error("SMOKE FAIL:", e.message); process.exit(1); });
