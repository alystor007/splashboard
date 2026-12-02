"use strict";
const fs = require("fs");
const html = fs.readFileSync("../index.html", "utf8");
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) throw new Error("no script block");

// ---- minimal DOM shim ----
function el(id){ return {
  id, _txt:"", _html:"", _cls:"",
  get textContent(){return this._txt}, set textContent(v){this._txt=String(v)},
  get innerHTML(){return this._html}, set innerHTML(v){this._html=String(v)},
  get className(){return this._cls}, set className(v){this._cls=String(v)},
  setAttribute(n,v){ if(n==="class") this._cls=String(v); }, getAttribute(n){ return n==="class"?this._cls:null },
  get nextElementSibling(){ return el(id+":sib"); },
  style:{}, title:"", clientWidth:300, clientHeight:34, width:0, height:0,
  getContext(){ return {clearRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){},closePath(){},fill(){}} },
};}
const els={};
global.document={ getElementById:id=>els[id]||(els[id]=el(id)) };
// page is served from the Mac's LAN IP; engine base should derive to <that>:8000
global.location={ hostname:"192.168.1.37", search:"" };
global.devicePixelRatio=1; global.prompt=()=>null; global.window=global;

// ---- fake /sys (serve.py contract) ----
const SYS_PAYLOAD = {
  ok:true, ts:123,
  system:{model:"Apple M5 Max",core_count:"18",p_core_count:"12",s_core_count:"6",gpu_core_count:"40"},
  cpu:{percent:2.36435,p:66.344,s:1.267,e:0,
       cores:[{i:0,t:"p",p:14.81},{i:1,t:"p",p:9.39},{i:11,t:"p",p:0.41},
              {i:12,t:"s",p:1.22},{i:13,t:"s",p:1.63},{i:17,t:"s",p:0}]},
  gpu:{percent:99.85015,freq_mhz:1619},
  mem:{used_gb:57.142857,total_gb:64,swap_used_gb:12.48779,swap_total_gb:13,compressed_gb:3.34,
       pressure_level:1,pressure_approx:27.467},
  dram:{read_gbs:66.58784,write_gbs:15.76266,combined_gbs:82.35049},
  power:{total_w:159.13517,gpu_w:94.66902,cpu_w:1.59745,dram_w:3.22361,ane_w:0,system_w:59.64508},
  temp:{soc_c:79.229,gpu_c:79.229,thermal:0},
  fans:[{id:0,rpm:2144},{id:1,rpm:2144}],
};

// ---- fake engine: 3 snapshots ----
// decode counter: A=100tok/11000ms, B=260tok/23000ms, C=300tok/26000ms
//  -> B: (260-100)/(12s)=13.33, C: (300-260)/(3s)=13.33  aggregate
// req 489: A gen=10 age=120, B gen=23 age=276, C gone
//  -> B per-req: (23-10)/(1.56s)=8.33
const mk=(outTok, wallMs, req)=>({
  instance:{model:"unsloth/Qwen3.8-27B-GGUF:UD-Q6_K",pid:1,started_at:Date.now()/1000-7200},
  ready:true, memory_pressure:"nominal", thermal_state:"nominal",
  transport:{recovering:false,status_stale:false,restarts:0},
  metrics:{decode_output_tokens:outTok,decode_wall_ms:wallMs,ttft_ms:{p50:4000,p95:9000},itl_ms:{p50:18,p95:55},draft_acceptance_rate:0.8},
  state:{active_lanes: req?1:0},
  memory_plan:{device:{device_name:"Apple M5 Max 40"},budget:{maximum_batch_width:2,kv_capacity_bytes:24945623040,hard_budget_bytes:51539607552,kv_capacity_tokens:749568}},
  kv:{active_bytes:4498391040}, cache:{token_hit_rate:0.973},
  memory_actual:{current_bytes:43872541184,peak_bytes:49000000000},
  admission:{waiting:0,oldest_wait_ms:0,suspended:0},
  scheduler:{queued:0,waiting_resources:0,waiting_prefix:0,waiting_mask:0,prefilling:0,decoding:req?1:0,terminal:0},
  requests:{submitted:10,completed:9,cancelled:0,failed:0,timed_out:0},
  disk:{used_bytes:1000000000,limit_bytes:34359738368},
  active_requests: req?[req]:[],
});
const reqA={id:489,phase:"decode",priority:"normal",prompt_tokens:64,prompt_processed:64,generated_tokens:10,max_new_tokens:180,age_ms:120};
const reqB={id:489,phase:"decode",priority:"normal",prompt_tokens:64,prompt_processed:64,generated_tokens:23,max_new_tokens:180,age_ms:276};
const queue=[mk(100,11000,reqA), mk(260,23000,reqB), mk(300,26000,null)];
let last=queue[queue.length-1];
let sysCalls=0;
global.fetch=async url=>{
  if(url==="/sys"){ sysCalls++; return {ok:true, json:async()=>SYS_PAYLOAD}; }
  if(!url.startsWith("http://192.168.1.37:8000")) throw new Error("bad base (expected derived host:port): "+url);
  const s=queue.length?queue.shift():last; return {ok:true, json:async()=>s};
};
// page registers two intervals (engine tick, then sysTick); keep the FIRST.
let intervalFn=null; global.setInterval=(fn)=>{ if(intervalFn===null) intervalFn=fn; return 1; };
global.clearInterval=()=>{};

eval(m[1]);
const wait=ms=>new Promise(r=>setTimeout(r,ms));

(async()=>{
  await wait(30);

  // sys tile (auto sysTick at eval time consumed the fake /sys)
  const sysgpu=els["sys-gpu"].textContent;
  if(!/^99\.[89]$/.test(sysgpu)) throw new Error("sys gpu not rendered: "+sysgpu);
  if(els["sys-gpumhz"].textContent!=="1,619") throw new Error("sys mhz fmt: "+els["sys-gpumhz"].textContent);
  if(!els["sys-cores"].innerHTML.includes("t-s")) throw new Error("sys cores: no S-core class");
  if(!/64/.test(els["sys-memtot"].textContent)) throw new Error("sys mem total: "+els["sys-memtot"].textContent);
  if(!/^82$/.test(els["sys-bw"].textContent)) throw new Error("sys bw: "+els["sys-bw"].textContent);
  if(!/^159$/.test(els["sys-pow"].textContent)) throw new Error("sys power: "+els["sys-pow"].textContent);
  if(!/Apple M5 Max/.test(els["syshead"].textContent)) throw new Error("sys head: "+els["syshead"].textContent);
  if(!/Nominal/.test(els["sys-therm"].innerHTML)) throw new Error("sys therm: "+els["sys-therm"].innerHTML);
  if(sysCalls<1) throw new Error("sys fetch never called");

  // auto tick at eval time already consumed sample A.
  // manual #1 -> sample B (per-request rate now computable, aggregate now computable)
  await intervalFn(); await wait(10);
  let cardsB=els["cards"].innerHTML;
  if(!cardsB.includes("S1")||!cardsB.includes("#489")) throw new Error("B: card missing. "+cardsB.slice(0,80));
  const aggB=els["agg"].textContent;
  if(!/^\d+$/.test(aggB)) throw new Error("B: agg not numeric: "+aggB);
  if(Math.abs(+aggB-13.33)>3) throw new Error("B: aggregate math off: "+aggB);
  const mrate=cardsB.match(/class="rate">(\d+)/);
  if(!mrate||+mrate[1]<1) throw new Error("B: per-request rate not shown. "+cardsB.slice(0,200));

  // manual #2 -> sample C (req 489 gone -> ledger)
  await intervalFn(); await wait(10);
  let cardsC=els["cards"].innerHTML;
  const ledger=els["ledger"].innerHTML;
  if(!/idle/.test(cardsC)) throw new Error("C: cards should be idle. "+cardsC.slice(0,80));
  if(!ledger.includes("S1")) throw new Error("C: ledger missing finished S1. "+ledger);
  if(!/tok/.test(ledger)) throw new Error("C: ledger missing tok. "+ledger);

  console.log("A cards has S1/#489 ✓  |  B agg=",aggB,"tok/s, per-req~",mrate[1],
              " |  C idle ✓, ledger:", ledger.replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim());
  console.log("lanes:", els["lanes"].textContent, els["lanemax"].textContent,
    "| queue:", els["queue"].textContent, "| kv:", els["kv"].textContent+"G",
    "| hit:", els["kvh"].textContent, "| mem:", els["mem"].textContent);
  console.log("SMOKE OK");
})().catch(e=>{console.error("SMOKE FAIL:", e.message); process.exit(1);});
