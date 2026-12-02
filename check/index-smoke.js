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
  style:{}, title:"", clientWidth:300, clientHeight:34, width:0, height:0,
  getContext(){ return {clearRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){},closePath(){},fill(){}} },
};}
const els={};
global.document={ getElementById:id=>els[id]||(els[id]=el(id)) };
// page is served from the Mac's LAN IP; engine base should derive to <that>:8000
global.location={ hostname:"192.168.1.37", search:"" };
global.devicePixelRatio=1; global.prompt=()=>null; global.window=global;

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
global.fetch=async url=>{ if(!url.startsWith("http://192.168.1.37:8000")) throw new Error("bad base (expected derived host:port): "+url);
  const s=queue.length?queue.shift():last; return {ok:true, json:async()=>s}; };
let intervalFn=null; global.setInterval=(fn)=>{intervalFn=fn;return 1}; global.clearInterval=()=>{};

eval(m[1]);
const wait=ms=>new Promise(r=>setTimeout(r,ms));

(async()=>{
  await wait(30);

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
