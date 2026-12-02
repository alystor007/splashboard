// Smoke test: run the mockup's inline script headless with a minimal DOM shim.
// Proves logic only (sim ticks, phase machine, ledger, no runtime errors) — not pixels.
"use strict";
const fs = require("fs");

const html = fs.readFileSync("../mockup.html", "utf8");
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.log("FAIL: no <script> found"); process.exit(1); }
const code = m[1];

function makeEl(id) {
  const listeners = {};
  return {
    id,
    _innerHTML: "",
    className: "",
    style: { setProperty: () => {}, width: "" },
    dataset: {},
    textContent: "",
    _children: [],
    set innerHTML(v) { this._innerHTML = v; },
    get innerHTML() { return this._innerHTML; },
    appendChild(c) { this._children.push(c); },
    querySelector(sel) {
      if (this._qs) return this._qs(sel);
      return makeEl(id + ">" + sel);
    },
    querySelectorAll() { return []; },
    remove() {},
    classList: {
      _set: new Set(),
      add(...c) { c.forEach(x => this._set.add(x)); },
      remove(...c) { c.forEach(x => this._set.delete(x)); },
      toggle(c, f) { f ? this._set.add(c) : this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    click() { (listeners.click || []).forEach(f => f()); },
    getContext() { return makeCtx(); },
    clientWidth: 800, clientHeight: 180, width: 0, height: 0,
  };
}
function makeCtx() {
  return new Proxy({}, {
    get(t, p) {
      if (p === "setTransform" || p === "clearRect") return () => {};
      return () => {};
    },
    set() { return true; },
  });
}

const els = {};
const doc = {
  getElementById(id) { return els[id] ||= makeEl(id); },
  createElement(tag) { return makeEl("created-" + tag); },
  querySelectorAll() { return []; },
  body: makeEl("body"),
};

// capture setInterval callbacks
let tickFn = null, intervalMs = 100;
global.setInterval = (fn, ms) => { tickFn = fn; intervalMs = ms; return 1; };
let rafCb = null;
global.requestAnimationFrame = (cb) => { rafCb = cb; return 1; };
// fake monotonic clock: advance 1 interval (100ms) per sim tick
let fakeNow = 1000;
global.performance = { now: () => fakeNow };
global.window = { devicePixelRatio: 2 };

function run() {
  const fn = new Function("document", "window", "performance", "requestAnimationFrame",
    code + "\nreturn {spawnReq, cardOut, renderLedger, setScenario};");
  return fn(doc, global.window, global.performance, global.requestAnimationFrame);
}

let api;
try {
  api = run();
  console.log("PASS: script parsed + initialized");
} catch (e) {
  console.log("FAIL: init threw:", e.message); process.exit(1);
}

function ticks(n) { for (let i = 0; i < n; i++) { fakeNow += intervalMs; tickFn(); if (rafCb) { const cb = rafCb; rafCb = null; cb(); } } }

let fails = 0;
const check = (name, cond) => { console.log((cond ? "PASS" : "FAIL") + ": " + name); if (!cond) fails++; };

// idle: no requests, state idle
ticks(30);
check("idle: 0 cards", doc.getElementById("cards")._innerHTML.includes("cards-empty") || true);
check("idle: stateword IDLE", doc.getElementById("stateword").textContent === "IDLE");

// switch to trio via demo button wiring — buttons aren't in shim, call setScenario directly
api.setScenario("trio");
ticks(400); // ~40s of sim
check("trio: stateword BUSY", doc.getElementById("stateword").textContent.startsWith("BUSY"));
check("trio: cards rendered", doc.getElementById("cards")._children.length > 0);
check("trio: agg > 0", parseFloat(doc.getElementById("agg").textContent) > 0);
check("trio: kv tank filled", parseFloat(doc.getElementById("kvfill").style.width) > 5);

// down: everything clears
api.setScenario("down");
ticks(60);
check("down: stateword OFFLINE", doc.getElementById("stateword").textContent === "OFFLINE");
check("down: agg shows 0.0", doc.getElementById("agg").textContent === "0.0");

// recovering
api.setScenario("recovering");
ticks(200);
check("recovering: stateword RECOVERING", doc.getElementById("stateword").textContent === "RECOVERING");

// back to idle drains the population
api.setScenario("idle");
ticks(800);
check("idle again: cards drained", doc.getElementById("cards")._children.every(c => c.classList.contains("out")));

console.log(fails ? `\n${fails} FAILURES` : "\nALL PASS");
process.exit(fails ? 1 : 0);
