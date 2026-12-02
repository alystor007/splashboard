import { createCanvas } from "@napi-rs/canvas";
import fs from "fs";

const genSrc = fs.readFileSync(new URL("../logo/generate.py", import.meta.url).pathname, "utf8");
const val = (name) => {
  const m = genSrc.match(new RegExp("^\\s*" + name + "\\s*=\\s*(.+)$", "m"));
  if (!m) throw new Error("no const " + name);
  return m[1].replace(/\s+#.*$/, "").trim();
};
export const TRACE = JSON.parse(val("TRACE").replace(/\(/g, "[").replace(/\)/g, "]"));
export const STROKE = parseFloat(val("STROKE"));
export const TILE_R = parseFloat(val("TILE_R"));
export const DOT_R = parseFloat(val("DOT_R"));
export const GRID_Y = parseFloat(val("GRID_Y"));
export const BG = val("BG").replace(/"/g, "");
export const LINE = val("LINE").replace(/"/g, "");
export const ACC = val("ACC").replace(/"/g, "");
export const VB = parseFloat(val("VB"));

export function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Draw the mark into an S×S canvas on the given page background.
export function drawMark(S, pageBg, accent = ACC) {
  const c = createCanvas(S, S);
  const ctx = c.getContext("2d");
  ctx.fillStyle = pageBg;
  ctx.fillRect(0, 0, S, S);
  const k = S / VB;
  roundedRect(ctx, 0.5, 0.5, S - 1, S - 1, TILE_R * k);
  ctx.fillStyle = BG;
  ctx.fill();
  roundedRect(ctx, 1, 1, S - 2, S - 2, (TILE_R - 1) * k);
  ctx.strokeStyle = LINE;
  ctx.lineWidth = Math.max(0.75, 1.5 * k);
  ctx.globalAlpha = 0.7;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.moveTo(13 * k, GRID_Y * k);
  ctx.lineTo(87 * k, GRID_Y * k);
  ctx.strokeStyle = LINE;
  ctx.lineWidth = Math.max(0.75, 2 * k);
  ctx.stroke();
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
  ctx.beginPath();
  ctx.arc(TRACE[TRACE.length - 1][0] * k, TRACE[TRACE.length - 1][1] * k, DOT_R * k, 0, 7);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.restore();
  return c;
}
