// Core offline portrait readiness logic (shared between browser UI and Node tests)
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PortraitCropCheck = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const DEFAULT_THRESHOLDS = {
    minImageEdgePx: 320,
    minFaceEdgePx: 96,
    maxFileBytes: 10 * 1024 * 1024,
    minMarginRatio: 0.08,
    minLuma: 40,
    maxLuma: 225,
    minSharpnessVar: 25,
    maxFaceAreaRatio: 0.85,
  };

  function validateBox(imgW, imgH, box) {
    if (!box || box.width <= 0 || box.height <= 0) {
      throw new Error("Face box width and height must be positive.");
    }
    if (
      box.x < 0 ||
      box.y < 0 ||
      box.x + box.width > imgW ||
      box.y + box.height > imgH
    ) {
      throw new Error("Face box exceeds image bounds.");
    }
  }

  function suggestedCrop(imgW, imgH, face, paddingRatio) {
    if (!Number.isFinite(imgW) || !Number.isFinite(imgH) || imgW <= 0 || imgH <= 0) {
      throw new Error("Image dimensions must be positive.");
    }
    validateBox(imgW, imgH, face);
    if (!Number.isFinite(paddingRatio) || paddingRatio < 0 || paddingRatio > 2) {
      throw new Error("Padding ratio must be between 0 and 2.");
    }
    const padX = Math.round(face.width * paddingRatio);
    const padY = Math.round(face.height * paddingRatio);
    const x0 = Math.max(0, face.x - padX);
    const y0 = Math.max(0, face.y - padY);
    const x1 = Math.min(imgW, face.x + face.width + padX);
    const y1 = Math.min(imgH, face.y + face.height + padY);
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }

  function computeImageMetrics(rgba, width, height, box) {
    if (!rgba || rgba.length < width * height * 4) {
      throw new Error("Invalid RGBA buffer length.");
    }
    const x0 = box ? Math.max(0, Math.floor(box.x)) : 0;
    const y0 = box ? Math.max(0, Math.floor(box.y)) : 0;
    const x1 = box ? Math.min(width, Math.ceil(box.x + box.width)) : width;
    const y1 = box ? Math.min(height, Math.ceil(box.y + box.height)) : height;
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw < 3 || rh < 3) {
      throw new Error("Region too small to measure sharpness.");
    }

    const gray = new Float64Array(rw * rh);
    let lumaSum = 0;
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const idx = ((y0 + y) * width + (x0 + x)) * 4;
        const g = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
        gray[y * rw + x] = g;
        lumaSum += g;
      }
    }
    const meanLuma = lumaSum / (rw * rh);

    // 4-neighbor discrete Laplacian variance on interior pixels
    let lapSum = 0;
    let lapSqSum = 0;
    let count = 0;
    for (let y = 1; y < rh - 1; y++) {
      for (let x = 1; x < rw - 1; x++) {
        const c = gray[y * rw + x];
        const lap =
          gray[(y - 1) * rw + x] +
          gray[(y + 1) * rw + x] +
          gray[y * rw + (x - 1)] +
          gray[y * rw + (x + 1)] -
          4 * c;
        lapSum += lap;
        lapSqSum += lap * lap;
        count++;
      }
    }
    const lapMean = lapSum / count;
    const sharpnessVar = Math.max(0, lapSqSum / count - lapMean * lapMean);
    return {
      meanLuma: Math.round(meanLuma * 10) / 10,
      sharpnessVar: Math.round(sharpnessVar * 10) / 10,
    };
  }

  function evaluatePortrait(input, cfg) {
    const t = Object.assign({}, DEFAULT_THRESHOLDS, cfg || {});
    if (!input || input.width <= 0 || input.height <= 0) {
      throw new Error("Image width and height must be positive.");
    }
    if (input.fileBytes !== undefined && input.fileBytes < 0) {
      throw new Error("File bytes cannot be negative.");
    }
    if (input.face) validateBox(input.width, input.height, input.face);

    const checks = [];
    let score = 100;
    let status = "ready";

    function add(name, st, penalty, message) {
      checks.push({ name, status: st, message });
      score -= penalty;
      if (st === "reject") status = "reject";
      else if (st === "warning" && status !== "reject") status = "warning";
    }

    const minEdge = Math.min(input.width, input.height);
    if (minEdge < t.minImageEdgePx) {
      add("resolution", "reject", 40, `Shortest edge ${minEdge}px is below ${t.minImageEdgePx}px minimum.`);
    } else {
      add("resolution", "ready", 0, `Image size ${input.width}×${input.height}px meets minimum.`);
    }

    if (input.fileBytes > 0) {
      if (input.fileBytes > t.maxFileBytes) {
        add("file_size", "reject", 30, `File size ${(input.fileBytes / 1048576).toFixed(2)} MB exceeds limit.`);
      } else {
        add("file_size", "ready", 0, `File size ${(input.fileBytes / 1024).toFixed(1)} KB is within limit.`);
      }
    }

    let recommendedCrop = null;
    if (input.face) {
      const f = input.face;
      const faceMin = Math.min(f.width, f.height);
      if (faceMin < t.minFaceEdgePx) {
        add("face_size", "reject", 40, `Face region ${f.width}×${f.height}px is below ${t.minFaceEdgePx}px.`);
      } else {
        add("face_size", "ready", 0, `Face region ${f.width}×${f.height}px is large enough.`);
      }

      const leftR = f.x / f.width;
      const topR = f.y / f.height;
      const rightR = (input.width - (f.x + f.width)) / f.width;
      const bottomR = (input.height - (f.y + f.height)) / f.height;
      const minMargin = Math.min(leftR, topR, rightR, bottomR);
      const areaRatio = (f.width * f.height) / (input.width * input.height);

      if (minMargin < t.minMarginRatio || areaRatio > t.maxFaceAreaRatio) {
        add("framing", "warning", 15, "Crop sits close to image edge; leave margin around head and chin.");
      } else {
        add("framing", "ready", 0, "Framing keeps balanced margin around the selected region.");
      }

      recommendedCrop = suggestedCrop(
        input.width,
        input.height,
        f,
        input.paddingRatio !== undefined ? input.paddingRatio : 0.35
      );
    }

    if (typeof input.meanLuma === "number") {
      if (input.meanLuma < 0 || input.meanLuma > 255 || Number.isNaN(input.meanLuma)) {
        throw new Error("Mean luminance must be between 0 and 255.");
      }
      if (input.meanLuma < t.minLuma) {
        add("brightness", "warning", 20, `Mean luminance ${input.meanLuma} is dark (target ${t.minLuma}–${t.maxLuma}).`);
      } else if (input.meanLuma > t.maxLuma) {
        add("brightness", "warning", 20, `Mean luminance ${input.meanLuma} is overexposed (target ${t.minLuma}–${t.maxLuma}).`);
      } else {
        add("brightness", "ready", 0, `Mean luminance ${input.meanLuma} is well balanced.`);
      }
    }

    if (typeof input.sharpnessVar === "number") {
      if (input.sharpnessVar < 0 || Number.isNaN(input.sharpnessVar)) {
        throw new Error("Sharpness variance must be non-negative.");
      }
      if (input.sharpnessVar < t.minSharpnessVar) {
        add("sharpness", "warning", 20, `Sharpness variance ${input.sharpnessVar} suggests blur (min ${t.minSharpnessVar}).`);
      } else {
        add("sharpness", "ready", 0, `Sharpness variance ${input.sharpnessVar} is crisp.`);
      }
    }

    return { status, score: Math.max(0, score), checks, recommendedCrop };
  }

  return { DEFAULT_THRESHOLDS, suggestedCrop, computeImageMetrics, evaluatePortrait };
});
