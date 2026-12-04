// Headless check for serve.py: fake mactop exporter (real Prometheus text,
// the exact shapes mactop emits) + fake mactop binary. Boots serve.py on a
// scratch port, verifies /sys mapping and static serving.
"use strict";
const { execFileSync, spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");

const REPO = path.resolve(__dirname, "..");
let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log("ok   " + name);
  else { console.log("FAIL " + name + (extra ? "  [" + extra + "]" : "")); failures++; }
}
function get(port, p) {
  return new Promise((res, rej) => {
    http.get({ host: "127.0.0.1", port, path: p }, r => {
      let b = "";
      r.on("data", c => b += c);
      r.on("end", () => res({ status: r.statusCode, body: b, type: r.headers["content-type"] || "" }));
    }).on("error", rej);
  });
}

// ── fixture: the exact metric shapes mactop v2.1.6 exports ──
const PROM = `# HELP mactop_battery_charging 1 if battery is charging, 0 otherwise
# TYPE mactop_battery_charging gauge
mactop_battery_charging 0
# HELP mactop_battery_percent Battery charge percentage (0-100, -1 if no battery)
# TYPE mactop_battery_percent gauge
mactop_battery_percent 0
# HELP mactop_cpu_core_usage_percent Per-core CPU usage percentage
# TYPE mactop_cpu_core_usage_percent gauge
mactop_cpu_core_usage_percent{core="0",type="p"} 14.814814814814813
mactop_cpu_core_usage_percent{core="1",type="p"} 9.387755102040817
mactop_cpu_core_usage_percent{core="11",type="p"} 0.40816326530612246
mactop_cpu_core_usage_percent{core="12",type="s"} 1.2195121951219512
mactop_cpu_core_usage_percent{core="13",type="s"} 1.6260162601626018
mactop_cpu_core_usage_percent{core="17",type="s"} 0
# HELP mactop_cpu_usage_percent Current total CPU usage percentage
# TYPE mactop_cpu_usage_percent gauge
mactop_cpu_usage_percent 2.364350136320713
# HELP mactop_ecore_usage_percent Current E-core CPU usage percentage
# TYPE mactop_ecore_usage_percent gauge
mactop_ecore_usage_percent 0
# HELP mactop_gpu_usage_percent Current GPU usage percentage
# TYPE mactop_gpu_usage_percent gauge
mactop_gpu_usage_percent 99.85015062068707
# HELP mactop_gpu_freq_mhz Current GPU frequency in MHz
# TYPE mactop_gpu_freq_mhz gauge
mactop_gpu_freq_mhz 1619
# HELP mactop_gpu_temp_celsius GPU temperature
# TYPE mactop_gpu_temp_celsius gauge
mactop_gpu_temp_celsius 79.229004
# HELP mactop_soc_temp_celsius Current SoC temperature in Celsius
# TYPE mactop_soc_temp_celsius gauge
mactop_soc_temp_celsius 79.229004
# HELP mactop_thermal_state Current thermal state (0=Nominal .. 4=Sleeping)
# TYPE mactop_thermal_state gauge
mactop_thermal_state 0
# HELP mactop_memory_gb Memory usage in GB
# TYPE mactop_memory_gb gauge
mactop_memory_gb{type="used"} 57.142857142857146
mactop_memory_gb{type="total"} 64
mactop_memory_gb{type="swap_used"} 12.48779296875
mactop_memory_gb{type="swap_total"} 13
mactop_memory_gb{type="compressed"} 3.34
# HELP mactop_memory_pressure_level Kernel memory pressure level
# TYPE mactop_memory_pressure_level gauge
mactop_memory_pressure_level 1
# HELP mactop_memory_pressure_approx Approximate memory pressure score 0-100
# TYPE mactop_memory_pressure_approx gauge
mactop_memory_pressure_approx 27.466975173950196
# HELP mactop_dram_bandwidth_gbs DRAM bandwidth in GB/s
# TYPE mactop_dram_bandwidth_gbs gauge
mactop_dram_bandwidth_gbs{direction="read"} 66.58784149828067
mactop_dram_bandwidth_gbs{direction="write"} 15.76265750314924
mactop_dram_bandwidth_gbs{direction="combined"} 82.3504990014299
# HELP mactop_power_watts Current power usage in watts
# TYPE mactop_power_watts gauge
mactop_power_watts{component="cpu"} 1.5974515396708764
mactop_power_watts{component="gpu"} 94.66902851685828
mactop_power_watts{component="ane"} 0
mactop_power_watts{component="dram"} 3.2236099243164062
mactop_power_watts{component="gpu_sram"} 0
mactop_power_watts{component="system"} 59.645087631459134
mactop_power_watts{component="total"} 159.1351776123047
# HELP mactop_fan_rpm Fan speed in RPM
# TYPE mactop_fan_rpm gauge
mactop_fan_rpm{fan_id="0",fan_name="Fan 0"} 2144
mactop_fan_rpm{fan_id="1",fan_name="Fan 1"} 2144
# HELP mactop_pcore_usage_percent Current P-core CPU usage percentage
# TYPE mactop_pcore_usage_percent gauge
mactop_pcore_usage_percent 66.34442162552784
# HELP mactop_score_usage_percent Current S-core (Super) CPU usage percentage
# TYPE mactop_score_usage_percent gauge
mactop_score_usage_percent 1.2669438915707933
# HELP mactop_system_info System information (labels carry the info)
# TYPE mactop_system_info gauge
mactop_system_info{model="Apple M5 Max",core_count="18",e_core_count="0",p_core_count="12",s_core_count="6",gpu_core_count="40"} 1
# HELP mactop_temp_sensor_celsius Temperature sensor reading
# TYPE mactop_temp_sensor_celsius gauge
mactop_temp_sensor_celsius{key="Tp0",name="CPU P-Core 0"} 65
# HELP mactop_network_kbytes_per_sec Network speed in KB/s
# TYPE mactop_network_kbytes_per_sec gauge
mactop_network_kbytes_per_sec{direction="download"} 16
# HELP mactop_disk_kbytes_per_sec Disk I/O speed in KB/s
# TYPE mactop_disk_kbytes_per_sec gauge
mactop_disk_kbytes_per_sec{operation="read"} 1.3
`;

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "splashboard-serve-"));
  const EXP_PORT = 21991, SRV_PORT = 21992;

  // fake mactop binary: serves the Prometheus exporter on -p <port> AND
  // streams one headless JSON sample to stdout per second (real mactop does
  // both — the exporter has no ANE %, the stream carries soc_metrics).
  const fakebin = path.join(tmp, "mactop");
  fs.writeFileSync(fakebin, `#!/usr/bin/env python3
import http.server, json, sys, threading, time
port = 2112
args = sys.argv[1:]
for i, a in enumerate(args):
    if a == "-p": port = int(args[i+1])
PROM = ${JSON.stringify(PROM)}.encode()
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; version=0.0.4")
        self.send_header("Content-Length", str(len(PROM)))
        self.end_headers()
        self.wfile.write(PROM)
    def log_message(self, *a): pass
def stream():
    while True:
        time.sleep(0.5)
        sys.stdout.write(json.dumps({"soc_metrics": {"ane_active": 40.4, "ane_bw_combined_gbs": 8, "ane_power": 0}}) + "\\n")
        sys.stdout.flush()
threading.Thread(target=stream, daemon=True).start()
http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
`);
  fs.chmodSync(fakebin, 0o755);

  const portFile = path.join(tmp, "port");
  fs.writeFileSync(portFile, String(SRV_PORT));
  const child = spawn("python3", [path.join(REPO, "serve.py"), String(SRV_PORT)], {
    env: { ...process.env, MACTOP_BIN: fakebin, MACTOP_PROM_PORT: String(EXP_PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let clog = "";
  child.stdout.on("data", d => clog += d);
  child.stderr.on("data", d => clog += d);

  // wait for the server (and the exporter pre-check) to settle
  let srv;
  for (let i = 0; i < 40; i++) {
    try { srv = await get(SRV_PORT, "/"); break; }
    catch (e) { await new Promise(r => setTimeout(r, 150)); }
  }
  check("serve.py boots and serves static", !!srv && srv.status === 200 && srv.body.includes("splashboard"),
    srv ? srv.status + "" : "no response");

  // /sys mapping
  let sys;
  try { sys = JSON.parse((await get(SRV_PORT, "/sys")).body); } catch (e) { sys = {}; }
  check("/sys is 200 JSON with ok:true", sys.ok === true, JSON.stringify(sys).slice(0, 120));
  check("cpu.percent mapped", sys.cpu && Math.abs(sys.cpu.percent - 2.364350136320713) < 1e-6);
  check("cpu P/S split mapped", sys.cpu && sys.cpu.p > 66 && sys.cpu.s > 1 && sys.cpu.s < 2);
  check("per-core list sorted, typed", sys.cpu && Array.isArray(sys.cpu.cores)
    && sys.cpu.cores.length === 6
    && sys.cpu.cores[0].i === 0 && sys.cpu.cores[0].t === "p" && sys.cpu.cores[3].t === "s");
  check("gpu percent + mhz", sys.gpu && sys.gpu.percent > 99 && sys.gpu.freq_mhz === 1619);
  check("mem block (GB units)", sys.mem && Math.abs(sys.mem.total_gb - 64) < 1e-9
    && sys.mem.used_gb > 57 && sys.mem.used_gb < 58
    && sys.mem.swap_used_gb > 12 && sys.mem.pressure_level === 1 && sys.mem.pressure_approx > 27);
  check("dram bw r/w/combined", sys.dram && sys.dram.read_gbs > 66 && sys.dram.write_gbs > 15
    && Math.abs(sys.dram.combined_gbs - (sys.dram.read_gbs + sys.dram.write_gbs)) < 0.5);
  check("power split + total", sys.power && Math.abs(sys.power.total_w - 159.1351776123047) < 1e-3
    && sys.power.gpu_w > 94 && sys.power.cpu_w < 2 && sys.power.dram_w > 3);
  check("temps + thermal state", sys.temp && sys.temp.soc_c > 79 && sys.temp.gpu_c > 79 && sys.temp.thermal === 0);
  check("fans list", sys.fans && sys.fans.length === 2 && sys.fans[0].rpm === 2144);
  check("fan names", sys.fans && sys.fans[0].name === "Fan 0" && sys.fans[1].name === "Fan 1");
  check("system info labels", sys.system && sys.system.model === "Apple M5 Max" && sys.system.core_count === "18");
  check("irrelevant sensors not in core series", sys.cpu.cores.every(c => !/temp_sensor/.test(JSON.stringify(c))));
  // splash block: absent on this box (no LaunchAgents dir) — /sys must stay clean
  check("splash block absent without a splash LaunchAgent", !("splash" in sys), JSON.stringify(sys.splash));

  // ANE: comes from the headless JSON stream, not the exporter — poll until
  // the first streamed line lands (fake streams every 0.5 s)
  let ane = null;
  for (let i = 0; i < 25; i++) {
    const s2 = JSON.parse((await get(SRV_PORT, "/sys")).body);
    if (s2.ane) { ane = s2.ane; break; }
    await new Promise(r => setTimeout(r, 200));
  }
  check("ane captured from headless stream", ane && Math.abs(ane.active - 40.4) < 1e-9 && ane.gbs === 8,
    JSON.stringify(ane));

  // static: index.html + a logo asset + 404
  const idx = await get(SRV_PORT, "/index.html");
  check("index.html served", idx.status === 200 && idx.type.includes("text/html"));
  const logo = await get(SRV_PORT, "/logo/logo.svg");
  check("logo asset served", logo.status === 200 && logo.body.includes("<svg"));
  const missing = await get(SRV_PORT, "/nope.bin");
  check("404 for missing", missing.status === 404);

  child.kill("SIGTERM");
  await new Promise(r => child.on("exit", r));
  check("clean shutdown", /shutting down/.test(clog), clog.split("\n").slice(-3).join(" | "));
  fs.rmSync(path.join(REPO, "mactop.log"), { force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failures ? "FAILURES: " + failures : "ALL PASS");
  process.exit(failures ? 1 : 0);
})().catch(e => { console.log("ERROR " + e.stack); process.exit(1); });
