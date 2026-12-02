import { createCanvas } from "@napi-rs/canvas";
import fs from "fs";
import { drawMark } from "./mark.mjs";

// Zoomed small-size check: render each size natively, then upscale NEAREST
// so sub-pixel blur / blobbing at favicon sizes is visible.
const sizes = [16, 32, 64];
const UP = 96; // upscale target
const colW = UP + 24;
const H = UP + 56;
const c = createCanvas(sizes.length * colW + 20, H);
const ctx = c.getContext("2d");
ctx.fillStyle = "#0c0e11";
ctx.fillRect(0, 0, c.width, c.height);

sizes.forEach((S, i) => {
  const small = drawMark(S, "#0c0e11");
  const big = createCanvas(UP, UP);
  const b = big.getContext("2d");
  b.imageSmoothingEnabled = false;
  b.drawImage(small, 0, 0, S, S, 0, 0, UP, UP);
  c.getContext("2d").drawImage(big, 12 + i * colW, 14);
  ctx.fillStyle = "#8b98a5";
  ctx.font = "12px monospace";
  ctx.fillText(S + "px native → x" + (UP / S), 12 + i * colW, UP + 34);
});
ctx.fillStyle = "#5a6673";
ctx.font = "11px monospace";
ctx.fillText("nearest-neighbor upscale — what the OS would do to your tab icon", 12, H - 8);
const __dirname = new URL(".", import.meta.url).pathname;
fs.writeFileSync(__dirname + "small-zoom.png", c.toBuffer("image/png"));
console.log("wrote small-zoom.png");
