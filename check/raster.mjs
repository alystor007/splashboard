import { createCanvas } from "@napi-rs/canvas";
import fs from "fs";
import path from "path";

// Load the real geometry from the generator (source of truth)
const genSrc = fs.readFileSync(new URL("../logo/generate.py", import.meta.url).pathname, "utf8");
const val = (name) => {
  const m = genSrc.match(new RegExp("^\\s*" + name + "\\s*=\\s*(.+)$", "m"));
  if (!m) throw new Error("no const " + name);
  return m[1].replace(/\s+#.*$/, "").trim(); // strip python comment (keep hex #)
};
const TRACE = JSON.parse(val("TRACE").replace(/\(/g, "[").replace(/\)/g, "]"));
const STROKE = parseFloat(val("STROKE"));
const TILE_R = parseFloat(val("TILE_R"));
const DOT_R = parseFloat(val("DOT_R"));
const GRID_Y = parseFloat(val("GRID_Y"));
const BG = val("BG").replace(/"/g, "");
const LINE = val("LINE").replace(/"/g, "");
const ACC = val("ACC").replace(/"/g, "");
const VB = parseFloat(val("VB"));

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Draw the mark into a canvas of size S (square), on the given page background.
function drawMark(S, pageBg, accent = ACC) {
  const c = createCanvas(S, S);
  const ctx = c.getContext("2d");
  ctx.fillStyle = pageBg;
  ctx.fillRect(0, 0, S, S);
  const k = S / VB;
  // tile
  roundedRect(ctx, 0.5, 0.5, S - 1, S - 1, TILE_R * k);
  ctx.fillStyle = BG;
  ctx.fill();
  // hairline
  roundedRect(ctx, 1, 1, S - 2, S - 2, (TILE_R - 1) * k);
  ctx.strokeStyle = LINE;
  ctx.lineWidth = Math.max(0.75, 1.5 * k);
  ctx.globalAlpha = 0.7;
  ctx.stroke();
  ctx.globalAlpha = 1;
  // graticule baseline
  ctx.beginPath();
  ctx.moveTo(13 * k, GRID_Y * k);
  ctx.lineTo(87 * k, GRID_Y * k);
  ctx.strokeStyle = LINE;
  ctx.lineWidth = Math.max(0.75, 2 * k);
  ctx.stroke();
  // trace with glow (approx of feGaussianBlur stdDeviation=4)
  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = 4 * k;
  ctx.beginPath();
  TRACE.forEach(([x, y], i) => (i ? ctx.lineTo(x * k, y * k) : ctx.moveTo(x * k, y * k)));
  ctx.strokeStyle = accent;
  ctx.lineWidth = STROKE * k;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
  // head dot
  ctx.beginPath();
  ctx.arc(TRACE[TRACE.length - 1][0] * k, TRACE[TRACE.length - 1][1] * k, DOT_R * k, 0, 7);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.restore();
  return c;
}

// ── contact sheet ──
const sizes = [16, 32, 64, 128];
const pad = 18, cellGap = 10, labelH = 26, headerH = 44;
const rowH = Math.max(...sizes) + labelH + pad;
const W = 8 + sizes.length * (Math.max(...sizes) + cellGap) + 8;
const H = headerH + 2 * (rowH) + 8;
const sheet = createCanvas(W, H);
const s = sheet.getContext("2d");
s.fillStyle = "#07090b";
s.fillRect(0, 0, W, H);
s.fillStyle = "#8b98a5";
s.font = "13px monospace";
s.fillText("splashboard mark — favicon legibility check (16 / 32 / 64 / 128)", 12, 26);
s.font = "11px monospace";
const rows = [["dark page", "#0c0e11", ACC], ["light page", "#eef1f4", ACC]];
rows.forEach(([name, pageBg, accent], ri) => {
  const y0 = headerH + ri * rowH;
  s.fillStyle = ri ? "#5a6673" : "#8b98a5";
  s.fillText(name, 10, y0 + 18);
  sizes.forEach((S, ci) => {
    const x = 10 + ci * (Math.max(...sizes) + cellGap);
    const mark = drawMark(S, pageBg, accent);
    s.drawImage(mark, x, y0 + 6); // s = sheet.getContext("2d") — drawImage lives on the context
    s.fillStyle = "#5a6673";
    s.font = "10px monospace";
    s.fillText(S + "px", x + (S - 22) / 2, y0 + 6 + Math.max(...sizes) + 16);
    s.font = "11px monospace";
  });
});
const __dirname = new URL(".", import.meta.url).pathname;
fs.writeFileSync(__dirname + "sheet.png", sheet.toBuffer("image/png"));
console.log("wrote sheet.png", fs.statSync(__dirname + "sheet.png").size, "bytes");
