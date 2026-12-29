import assert from "node:assert/strict";
import api from "./app.js";

// 1. Ready portrait case
const ready = api.evaluatePortrait({
  width: 900,
  height: 1100,
  fileBytes: 320_000,
  face: { x: 270, y: 220, width: 360, height: 400 },
  meanLuma: 130,
  sharpnessVar: 85,
});
assert.equal(ready.status, "ready");
assert.equal(ready.score, 100);
assert.deepEqual(ready.recommendedCrop, { x: 144, y: 80, width: 612, height: 680 });

// 2. Tight crop + dark lighting produces warning
const warn = api.evaluatePortrait({
  width: 480,
  height: 480,
  face: { x: 14, y: 18, width: 420, height: 430 },
  meanLuma: 28,
  sharpnessVar: 60,
});
assert.equal(warn.status, "warning");
assert.equal(warn.score, 65);

// 3. Undersized image and tiny face box trigger reject
const rej = api.evaluatePortrait({
  width: 220,
  height: 220,
  fileBytes: 12 * 1024 * 1024,
  face: { x: 70, y: 55, width: 80, height: 86 },
});
assert.equal(rej.status, "reject");
assert.equal(rej.score, 0);

// 4. Pixel metric check on synthetic checkerboard (crisp) vs flat image (blur=0)
const w = 16, h = 16;
const flat = new Uint8ClampedArray(w * h * 4);
const crisp = new Uint8ClampedArray(w * h * 4);
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    flat[i] = flat[i + 1] = flat[i + 2] = 120; flat[i + 3] = 255;
    const v = (x + y) % 2 === 0 ? 40 : 200;
    crisp[i] = crisp[i + 1] = crisp[i + 2] = v; crisp[i + 3] = 255;
  }
}
const flatM = api.computeImageMetrics(flat, w, h);
const crispM = api.computeImageMetrics(crisp, w, h);
assert.equal(flatM.meanLuma, 120);
assert.equal(flatM.sharpnessVar, 0);
assert.ok(crispM.sharpnessVar > 1000);

// 5. Invalid inputs must throw
assert.throws(() => api.evaluatePortrait({ width: 0, height: 400 }));
assert.throws(() => api.evaluatePortrait({ width: 400, height: 400, face: { x: 350, y: 10, width: 100, height: 100 } }));
assert.throws(() => api.suggestedCrop(400, 400, { x: 10, y: 10, width: 100, height: 100 }, -0.2));

console.log("ALL_JS_TESTS_PASSED");
