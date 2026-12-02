import { createCanvas } from "@napi-rs/canvas";
import fs from "fs";
import { drawMark } from "./mark.mjs";

// Header preview: mark + "splashboard" wordmark, one row per engine state.
const states = [
  ["ok / busy", "#45d68a", "0 0 6px rgba(69,214,138,.5)"],
  ["idle (dimmed)", "#5a6673", "none"],
  ["recovering", "#f5a524", "0 0 6px rgba(245,165,36,.5)"],
  ["offline", "#f0564a", "0 0 6px rgba(240,86,74,.55)"],
];
const rowH = 40, W = 520, H = rowH * states.length + 20;
const c = createCanvas(W, H);
const ctx = c.getContext("2d");
ctx.fillStyle = "#0c0e11";
ctx.fillRect(0, 0, W, H);

states.forEach(([name, color, glow], i) => {
  const y = 8 + i * rowH;
  // mark at 22px (mockup size)
  const small = drawMark(22, "#0c0e11", color);
  ctx.drawImage(small, 12, y);
  // wordmark
  ctx.fillStyle = color;
  ctx.font = "600 17px -apple-system, 'Segoe UI', sans-serif";
  ctx.fillText("splashboard", 44, y + 16);
  // state label
  ctx.fillStyle = "#5a6673";
  ctx.font = "12px ui-monospace, monospace";
  ctx.fillText("← " + name, 44 + ctx.measureText("splashboard").width + 18, y + 16);
});
const __dirname = new URL(".", import.meta.url).pathname;
fs.writeFileSync(__dirname + "/header-preview.png", c.toBuffer("image/png"));
console.log("wrote header-preview.png");
