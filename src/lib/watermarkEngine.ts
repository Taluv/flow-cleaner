export type WatermarkPresetId =
  | 'auto'
  | 'flow-1k'
  | 'flow-scaled'
  | 'gemini-48'
  | 'gemini-96'
  | 'manual';

export type ResolvedPresetId = Exclude<WatermarkPresetId, 'auto' | 'manual'>;

export interface WatermarkParams {
  cx: number;
  cy: number;
  radius: number;
  alpha: number;
  feather: number;
  edgeExpand: number;
  curveA: number;
  curveB: number;
}

export interface DetectionResult {
  detected: boolean;
  confidence: number;
  presetUsed: ResolvedPresetId;
  presetLabel: string;
  params: WatermarkParams;
  lobeScores: [number, number, number, number];
}

export const PRESET_LABELS: Record<WatermarkPresetId, string> = {
  auto: 'Tự động dò (Khuyên dùng)',
  'flow-1k': 'Flow Chuẩn (48px)',
  'flow-scaled': 'Flow 2K/4K (Theo tỷ lệ)',
  'gemini-48': 'Gemini 48px',
  'gemini-96': 'Gemini 96px',
  manual: 'Chỉnh tay',
};

const SUBPIXEL_OFFSETS = [-0.375, -0.125, 0.125, 0.375];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function medianSorted(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return (sorted.length & 1) === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function applySeparableGaussianBlur(
  src: Float32Array,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  if (sigma <= 0.05) return src;
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernelSize = radius * 2 + 1;
  const kernel = new Float32Array(kernelSize);
  const denom = 2 * sigma * sigma;
  let kSum = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) / denom);
    kernel[i + radius] = w;
    kSum += w;
  }
  for (let i = 0; i < kernelSize; i++) {
    kernel[i] /= kSum;
  }

  const tmp = new Float32Array(width * height);
  const dst = new Float32Array(width * height);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const sx = clamp(x + k, 0, width - 1);
        acc += src[rowOff + sx] * kernel[k + radius];
      }
      tmp[rowOff + x] = acc;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const sy = clamp(y + k, 0, height - 1);
        acc += tmp[sy * width + x] * kernel[k + radius];
      }
      dst[rowOff + x] = acc;
    }
  }

  return dst;
}

interface BezierCurveLut {
  bx: Float32Array;
  by: Float32Array;
  yOfX: Float32Array;
}

const LUT_Y_SIZE = 512;

function buildBezierCurveLut(
  a: number,
  b: number,
  samples = 64,
): BezierCurveLut {
  const bx = new Float32Array(samples + 1);
  const by = new Float32Array(samples + 1);

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const u = 1 - t;
    const u2 = u * u;
    const t2 = t * t;
    bx[i] = 3 * u2 * t * a + 3 * u * t2 * b + t2 * t;
    by[i] = u2 * u + 3 * u2 * t * b + 3 * u * t2 * a;
  }

  const yOfX = new Float32Array(LUT_Y_SIZE + 1);
  let k = 0;
  for (let j = 0; j <= LUT_Y_SIZE; j++) {
    const x = j / LUT_Y_SIZE;
    while (k < samples - 1 && bx[k + 1] < x) {
      k++;
    }
    const x0 = bx[k];
    const x1 = bx[k + 1];
    const frac = x1 > x0 ? clamp((x - x0) / (x1 - x0), 0, 1) : 0;
    yOfX[j] = by[k] * (1 - frac) + by[k + 1] * frac;
  }

  return { bx, by, yOfX };
}

function lookupYOfX(yOfX: Float32Array, ax: number): number {
  if (ax <= 0) return yOfX[0];
  if (ax >= 1) return -1;
  const f = ax * LUT_Y_SIZE;
  const i = Math.floor(f);
  const frac = f - i;
  return yOfX[i] * (1 - frac) + yOfX[Math.min(LUT_Y_SIZE, i + 1)] * frac;
}

/**
 * Generates an anti-aliased 4-pointed sparkle alpha mask using 4x4 supersampling
 * of the calibrated Cubic Bézier star geometry P0=(0,1), P1=(a,b), P2=(b,a), P3=(1,0)
 * plus optional Gaussian edge feathering.
 */
export function generateSparkleMask(
  roiW: number,
  roiH: number,
  localCx: number,
  localCy: number,
  radius: number,
  featherSigma = 0.4,
  curveA = 0.2,
  curveB = 0.4,
  supersample = true,
): Float32Array {
  const mask = new Float32Array(roiW * roiH);
  const r = Math.max(4, radius);
  const invR = 1 / r;
  const { yOfX } = buildBezierCurveLut(curveA, curveB, 128);

  if (!supersample) {
    for (let y = 0; y < roiH; y++) {
      const rowOff = y * roiW;
      const ay = Math.abs(y - localCy) * invR;
      if (ay > 1.05) continue;
      for (let x = 0; x < roiW; x++) {
        const ax = Math.abs(x - localCx) * invR;
        if (ax > 1.05) continue;
        if (ax <= 1 && ay <= lookupYOfX(yOfX, ax)) {
          mask[rowOff + x] = 1;
        }
      }
    }
    return applySeparableGaussianBlur(mask, roiW, roiH, featherSigma);
  }

  for (let y = 0; y < roiH; y++) {
    const rowOff = y * roiW;
    for (let x = 0; x < roiW; x++) {
      // Quick bounding box cull before 16-tap supersampling
      if (
        Math.abs(x - localCx) > r + 1.5 ||
        Math.abs(y - localCy) > r + 1.5
      ) {
        continue;
      }
      let hits = 0;
      for (let sy = 0; sy < 4; sy++) {
        const py = y + SUBPIXEL_OFFSETS[sy];
        const ay = Math.abs(py - localCy) * invR;
        if (ay > 1) continue;
        for (let sx = 0; sx < 4; sx++) {
          const px = x + SUBPIXEL_OFFSETS[sx];
          const ax = Math.abs(px - localCx) * invR;
          if (ax > 1) continue;
          if (ay <= lookupYOfX(yOfX, ax)) {
            hits++;
          }
        }
      }
      mask[rowOff + x] = hits / 16;
    }
  }

  return applySeparableGaussianBlur(mask, roiW, roiH, featherSigma);
}

export function curveBForA(a: number): number {
  return Math.max(0.2, Number((0.45 - 0.44 * a).toFixed(3)));
}

/**
 * Returns calibrated preset parameters for a given image dimension.
 */
export function getPresetParams(
  presetId: WatermarkPresetId,
  imgW: number,
  imgH: number,
): WatermarkParams {
  switch (presetId) {
    case 'flow-1k':
      return {
        cx: imgW - 96.5,
        cy: imgH - 96.5,
        radius: 19.75,
        alpha: 0.305,
        feather: 0.4,
        edgeExpand: 1.4,
        curveA: 0.3,
        curveB: 0.318,
      };
    case 'flow-scaled': {
      const s = Math.min(imgW, imgH) / 576;
      return {
        cx: imgW - 96.5 * s,
        cy: imgH - 96.5 * s,
        radius: Math.max(8, 19.5 * s),
        alpha: 0.305,
        feather: 0.4,
        edgeExpand: Math.min(2.8, Math.max(1.4, 1.0 * s)),
        curveA: 0.34,
        curveB: 0.3,
      };
    }
    case 'gemini-48':
      return {
        cx: imgW - 56,
        cy: imgH - 56,
        radius: 24,
        alpha: 0.5,
        feather: 0.4,
        edgeExpand: 1.4,
        curveA: 0.0,
        curveB: 0.45,
      };
    case 'gemini-96':
      return {
        cx: imgW - 112,
        cy: imgH - 112,
        radius: 48,
        alpha: 0.5,
        feather: 0.45,
        edgeExpand: 1.8,
        curveA: 0.0,
        curveB: 0.45,
      };
    case 'auto':
    case 'manual':
    default: {
      const useFixed = Math.min(imgW, imgH) <= 600;
      return getPresetParams(useFixed ? 'flow-1k' : 'flow-scaled', imgW, imgH);
    }
  }
}

interface CandidateSpec {
  presetUsed: ResolvedPresetId;
  presetLabel: string;
  params: WatermarkParams;
}

interface EvalScore {
  score: number;
  matchScore: number;
  overallMedian: number;
  positiveLobes: number;
  lobeScores: [number, number, number, number];
  brightBgFraction: number;
}

function extractLumaRoi(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  rx0: number,
  ry0: number,
  roiW: number,
  roiH: number,
): Float32Array {
  const luma = new Float32Array(roiW * roiH);
  for (let y = 0; y < roiH; y++) {
    const iy = clamp(ry0 + y, 0, imgH - 1);
    const dstRow = y * roiW;
    const srcRow = iy * imgW;
    for (let x = 0; x < roiW; x++) {
      const ix = clamp(rx0 + x, 0, imgW - 1);
      const p = (srcRow + ix) * 4;
      luma[dstRow + x] =
        0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    }
  }
  return luma;
}

function computeGradients(
  field: Float32Array,
  w: number,
  h: number,
): { gx: Float32Array; gy: Float32Array } {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      gx[i] = 0.5 * (field[i + 1] - field[i - 1]);
      gy[i] = 0.5 * (field[i + w] - field[i - w]);
    }
  }
  return { gx, gy };
}

interface BoundaryDescriptor {
  ox: Float32Array;
  oy: Float32Array;
  nx: Float32Array;
  ny: Float32Array;
  gmag: Float32Array;
  quad: Uint8Array;
  count: number;
}

function buildBoundaryDescriptor(
  radius: number,
  feather: number,
  curveA: number,
  curveB: number,
  supersample = true,
): BoundaryDescriptor {
  const margin = Math.max(4, Math.ceil(feather * 3) + 2);
  const half = Math.ceil(radius + margin);
  const sz = half * 2;
  const mask = generateSparkleMask(
    sz,
    sz,
    half,
    half,
    radius,
    feather,
    curveA,
    curveB,
    supersample,
  );
  const { gx: mx, gy: my } = computeGradients(mask, sz, sz);
  const minGmag = feather <= 0.5 ? 0.06 : 0.04;

  const oxList: number[] = [];
  const oyList: number[] = [];
  const nxList: number[] = [];
  const nyList: number[] = [];
  const gmagList: number[] = [];
  const quadList: number[] = [];

  for (let y = 1; y < sz - 1; y++) {
    const row = y * sz;
    const dy = y - half;
    for (let x = 1; x < sz - 1; x++) {
      const i = row + x;
      const gmag = Math.hypot(mx[i], my[i]);
      if (gmag <= minGmag) continue;
      const dx = x - half;
      oxList.push(dx);
      oyList.push(dy);
      nxList.push(mx[i] / gmag);
      nyList.push(my[i] / gmag);
      gmagList.push(gmag);
      quadList.push((dx >= 0 ? 0 : 1) + (dy >= 0 ? 0 : 2));
    }
  }

  return {
    ox: new Float32Array(oxList),
    oy: new Float32Array(oyList),
    nx: new Float32Array(nxList),
    ny: new Float32Array(nyList),
    gmag: new Float32Array(gmagList),
    quad: new Uint8Array(quadList),
    count: oxList.length,
  };
}

function scoreDescriptor(
  desc: BoundaryDescriptor,
  luma: Float32Array,
  gx: Float32Array,
  gy: Float32Array,
  roiW: number,
  roiH: number,
  localCx: number,
  localCy: number,
): EvalScore {
  let weightedSum = 0;
  let sumW = 0;
  let sumW2 = 0;
  let totalCount = 0;
  let brightCount = 0;
  const lobeSum = [0, 0, 0, 0];
  const lobeW = [0, 0, 0, 0];

  const maxX = roiW - 2;
  const maxY = roiH - 2;

  for (let k = 0; k < desc.count; k++) {
    const px = localCx + desc.ox[k];
    const py = localCy + desc.oy[k];
    if (px < 1 || py < 1 || px >= maxX || py >= maxY) continue;

    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const fx = px - x0;
    const fy = py - y0;
    const ifx = 1 - fx;
    const ify = 1 - fy;

    const w00 = ifx * ify;
    const w10 = fx * ify;
    const w01 = ifx * fy;
    const w11 = fx * fy;

    const i00 = y0 * roiW + x0;
    const i10 = i00 + 1;
    const i01 = i00 + roiW;
    const i11 = i01 + 1;

    const lVal =
      luma[i00] * w00 + luma[i10] * w10 + luma[i01] * w01 + luma[i11] * w11;
    const gxv =
      gx[i00] * w00 + gx[i10] * w10 + gx[i01] * w01 + gx[i11] * w11;
    const gyv =
      gy[i00] * w00 + gy[i10] * w10 + gy[i01] * w01 + gy[i11] * w11;

    if (lVal > 245) brightCount++;
    const denom = Math.max(255 - lVal, 20);
    const jump = (gxv * desc.nx[k] + gyv * desc.ny[k]) / denom;
    const cj = clamp(jump, -0.05, 0.22);

    const w = desc.gmag[k];
    weightedSum += cj * w;
    sumW += w;
    sumW2 += w * w;
    totalCount++;
    const q = desc.quad[k];
    lobeSum[q] += cj * w;
    lobeW[q] += w;
  }

  const overallMean = sumW > 0 ? weightedSum / sumW : 0;
  const lobeScores: [number, number, number, number] = [
    lobeW[0] > 0 ? lobeSum[0] / lobeW[0] : 0,
    lobeW[1] > 0 ? lobeSum[1] / lobeW[1] : 0,
    lobeW[2] > 0 ? lobeSum[2] / lobeW[2] : 0,
    lobeW[3] > 0 ? lobeSum[3] / lobeW[3] : 0,
  ];

  let positiveLobes = 0;
  for (let q = 0; q < 4; q++) {
    if (lobeScores[q] > 0.005) positiveLobes++;
  }

  const lobeFactor = 0.5 + (0.5 * positiveLobes) / 4;
  const score = overallMean * lobeFactor;
  const matchScore =
    (sumW2 > 0 ? weightedSum / Math.sqrt(sumW2) : 0) * lobeFactor;
  const brightBgFraction = totalCount > 0 ? brightCount / totalCount : 1;

  return {
    score,
    matchScore,
    overallMedian: overallMean,
    positiveLobes,
    lobeScores,
    brightBgFraction,
  };
}

function estimateOptimalAlpha(
  luma: Float32Array,
  roiW: number,
  roiH: number,
  localCx: number,
  localCy: number,
  radius: number,
  feather: number,
  curveA: number,
  curveB: number,
  priorAlpha: number,
  brightBgFraction: number,
): number {
  const mask = generateSparkleMask(
    roiW,
    roiH,
    localCx,
    localCy,
    radius,
    feather,
    curveA,
    curveB,
  );
  const { gx: mx, gy: my } = computeGradients(mask, roiW, roiH);

  const edgeIndices: number[] = [];
  const edgeGmags: number[] = [];
  for (let y = 1; y < roiH - 1; y++) {
    const row = y * roiW;
    for (let x = 1; x < roiW - 1; x++) {
      const i = row + x;
      const gmag = Math.hypot(mx[i], my[i]);
      if (gmag > 0.04) {
        edgeIndices.push(i);
        edgeGmags.push(gmag);
      }
    }
  }

  if (edgeIndices.length < 16) return priorAlpha;

  const cleanLuma = new Float32Array(roiW * roiH);
  let bestAlpha = priorAlpha;
  let bestAbsMed = Number.POSITIVE_INFINITY;

  for (let step = 15; step <= 72; step++) {
    const ap = step / 100;
    for (let i = 0; i < luma.length; i++) {
      const a = Math.min(mask[i] * ap, 0.88);
      cleanLuma[i] = clamp((luma[i] - a * 255) / (1 - a), 0, 255);
    }

    const projs: number[] = new Array(edgeIndices.length);
    for (let k = 0; k < edgeIndices.length; k++) {
      const i = edgeIndices[k];
      const cxGrad = 0.5 * (cleanLuma[i + 1] - cleanLuma[i - 1]);
      const cyGrad = 0.5 * (cleanLuma[i + roiW] - cleanLuma[i - roiW]);
      const denom = Math.max(255 - cleanLuma[i], 20);
      projs[k] = (cxGrad * mx[i] + cyGrad * my[i]) / edgeGmags[k] / denom;
    }

    const absMed = Math.abs(medianSorted(projs));
    if (absMed < bestAbsMed) {
      bestAbsMed = absMed;
      bestAlpha = ap;
    }
  }

  // Blend gently toward preset prior only if most boundary pixels are near-white (>245)
  if (brightBgFraction > 0.65) {
    const blend = clamp((brightBgFraction - 0.65) / 0.35, 0, 0.75);
    return bestAlpha * (1 - blend) + priorAlpha * blend;
  }

  return bestAlpha;
}

function estimateAlphaFromRgbPairs(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  cx: number,
  cy: number,
  radius: number,
  curveA: number,
  curveB: number,
): { alpha: number; pairCount: number } {
  const numPts = 48;
  const d1 = clamp(radius * 0.1, 2.0, 5.5);
  const d2 = d1 + clamp(radius * 0.08, 2.0, 5.5);

  const values: number[] = [];
  const weights: number[] = [];

  for (let k = 0; k < numPts; k++) {
    const t = 0.12 + (0.76 * k) / (numPts - 1);
    const u = 1 - t;
    const u2 = u * u;
    const t2 = t * t;

    const bx = (3 * u2 * t * curveA + 3 * u * t2 * curveB + t2 * t) * radius;
    const by = (u2 * u + 3 * u2 * t * curveB + 3 * u * t2 * curveA) * radius;

    const dbx =
      (3 * u2 * curveA + 6 * u * t * (curveB - curveA) + 3 * t2 * (1 - curveB)) *
      radius;
    const dby =
      (-3 * u2 * (1 - curveB) +
        6 * u * t * (curveA - curveB) -
        3 * t2 * curveA) *
      radius;
    const nlen = Math.hypot(dbx, dby) + 1e-6;
    const nx = -dby / nlen;
    const ny = dbx / nlen;

    for (const [sx, sy] of [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ] as const) {
      const px = cx + sx * bx;
      const py = cy + sy * by;
      const ix = Math.round(px - sx * nx * d1);
      const iy = Math.round(py - sy * ny * d1);
      const ix2 = Math.round(px - sx * nx * d2);
      const iy2 = Math.round(py - sy * ny * d2);
      const ox = Math.round(px + sx * nx * d1);
      const oy = Math.round(py + sy * ny * d1);
      const ox2 = Math.round(px + sx * nx * d2);
      const oy2 = Math.round(py + sy * ny * d2);

      if (
        ix < 0 ||
        iy < 0 ||
        ix2 < 0 ||
        iy2 < 0 ||
        ox < 0 ||
        oy < 0 ||
        ox2 < 0 ||
        oy2 < 0 ||
        ix >= imgW ||
        ix2 >= imgW ||
        ox >= imgW ||
        ox2 >= imgW ||
        iy >= imgH ||
        iy2 >= imgH ||
        oy >= imgH ||
        oy2 >= imgH
      ) {
        continue;
      }

      const pIn = (iy * imgW + ix) * 4;
      const pIn2 = (iy2 * imgW + ix2) * 4;
      const pOut = (oy * imgW + ox) * 4;
      const pOut2 = (oy2 * imgW + ox2) * 4;

      const bgJump = Math.max(
        Math.abs(rgba[pOut] - rgba[pOut2]),
        Math.abs(rgba[pOut + 1] - rgba[pOut2 + 1]),
        Math.abs(rgba[pOut + 2] - rgba[pOut2 + 2]),
      );
      const inJump = Math.max(
        Math.abs(rgba[pIn] - rgba[pIn2]),
        Math.abs(rgba[pIn + 1] - rgba[pIn2 + 1]),
        Math.abs(rgba[pIn + 2] - rgba[pIn2 + 2]),
      );
      if (bgJump > 14 || inJump > 14) continue;

      const dR = 255 - rgba[pOut];
      const dG = 255 - rgba[pOut + 1];
      const dB = 255 - rgba[pOut + 2];
      if (Math.min(dR, dG, dB) < 24) continue;

      const aR = (rgba[pIn] - rgba[pOut]) / dR;
      const aG = (rgba[pIn + 1] - rgba[pOut + 1]) / dG;
      const aB = (rgba[pIn + 2] - rgba[pOut + 2]) / dB;
      const spread = Math.max(aR, aG, aB) - Math.min(aR, aG, aB);
      const aMean = (aR + aG + aB) / 3;
      if (spread > 0.065 || aMean < 0.08 || aMean > 0.78) continue;

      const wt =
        (1 / (1 + 0.15 * (bgJump + inJump))) * (1 / (0.02 + spread));
      values.push(aMean);
      weights.push(wt);
    }
  }

  if (values.length < 6) {
    return { alpha: 0, pairCount: values.length };
  }

  const indices = values.map((_, idx) => idx);
  indices.sort((i, j) => values[i] - values[j]);

  let totalWeight = 0;
  for (let i = 0; i < indices.length; i++) {
    totalWeight += weights[indices[i]];
  }
  let cumWeight = 0;
  const halfWeight = totalWeight * 0.5;
  let weightedMedian = values[indices[indices.length >> 1]];
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i];
    cumWeight += weights[idx];
    if (cumWeight >= halfWeight) {
      weightedMedian = values[idx];
      break;
    }
  }

  return { alpha: weightedMedian, pairCount: values.length };
}

/**
 * Automatically detects the Flow or Gemini sparkle watermark in the bottom-right region,
 * refines sub-pixel center & radius, and estimates the blending alpha.
 */
export function detectFlowWatermark(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
): DetectionResult {
  const candidates: CandidateSpec[] = [];

  // 1. Flow 1K fixed
  candidates.push({
    presetUsed: 'flow-1k',
    presetLabel: PRESET_LABELS['flow-1k'],
    params: getPresetParams('flow-1k', imgW, imgH),
  });

  // 2. Flow Scaled
  const s = Math.min(imgW, imgH) / 576;
  if (Math.abs(s - 1) > 0.05) {
    candidates.push({
      presetUsed: 'flow-scaled',
      presetLabel: PRESET_LABELS['flow-scaled'],
      params: getPresetParams('flow-scaled', imgW, imgH),
    });
  }

  // 3. Flow 2K fixed
  if (imgW >= 1600 && imgH >= 900) {
    candidates.push({
      presetUsed: 'flow-scaled',
      presetLabel: 'Flow 2K (Cố định)',
      params: {
        cx: imgW - 192.5,
        cy: imgH - 192.5,
        radius: 39.0,
        alpha: 0.305,
        feather: 0.4,
        edgeExpand: 2.4,
        curveA: 0.34,
        curveB: 0.3,
      },
    });
  }

  // 4. Gemini 48
  candidates.push({
    presetUsed: 'gemini-48',
    presetLabel: PRESET_LABELS['gemini-48'],
    params: getPresetParams('gemini-48', imgW, imgH),
  });

  // 5. Gemini 96
  if (imgW > 1024 && imgH > 1024) {
    candidates.push({
      presetUsed: 'gemini-96',
      presetLabel: PRESET_LABELS['gemini-96'],
      params: getPresetParams('gemini-96', imgW, imgH),
    });
  }

  let bestCand: CandidateSpec | null = null;
  let bestEval: EvalScore | null = null;

  for (const cand of candidates) {
    const { cx, cy, radius, curveA, curveB } = cand.params;
    const isLargeCand = radius > 28;
    const candSearchSpan = isLargeCand ? 14 : 0;
    const pad = Math.ceil(radius + candSearchSpan + 14);
    if (
      cx - radius < 0 ||
      cy - radius < 0 ||
      cx + radius >= imgW ||
      cy + radius >= imgH
    ) {
      continue;
    }

    const rx0 = Math.max(0, Math.floor(cx - pad));
    const ry0 = Math.max(0, Math.floor(cy - pad));
    const rx1 = Math.min(imgW, Math.ceil(cx + pad));
    const ry1 = Math.min(imgH, Math.ceil(cy + pad));
    const roiW = rx1 - rx0;
    const roiH = ry1 - ry0;
    if (roiW < 16 || roiH < 16) continue;

    const luma = extractLumaRoi(rgba, imgW, imgH, rx0, ry0, roiW, roiH);
    const { gx, gy } = computeGradients(luma, roiW, roiH);
    const detectFeather = isLargeCand ? 2.6 : 0.45;
    const desc = buildBoundaryDescriptor(
      radius,
      detectFeather,
      curveA,
      curveB,
      false,
    );
    const offsets = isLargeCand ? [-14, 0, 14] : [0];

    for (const dy of offsets) {
      for (const dx of offsets) {
        const ev = scoreDescriptor(
          desc,
          luma,
          gx,
          gy,
          roiW,
          roiH,
          cx + dx - rx0,
          cy + dy - ry0,
        );

        if (!bestEval || ev.score > bestEval.score) {
          bestEval = ev;
          bestCand = {
            ...cand,
            params: {
              ...cand.params,
              cx: cx + dx,
              cy: cy + dy,
            },
          };
        }
      }
    }
  }

  const fallbackPreset: ResolvedPresetId =
    Math.min(imgW, imgH) <= 600 ? 'flow-1k' : 'flow-scaled';

  if (!bestCand || !bestEval) {
    return {
      detected: false,
      confidence: 0,
      presetUsed: fallbackPreset,
      presetLabel: PRESET_LABELS[fallbackPreset],
      params: getPresetParams(fallbackPreset, imgW, imgH),
      lobeScores: [0, 0, 0, 0],
    };
  }

  // Refine (cx, cy, radius, curve) around best candidate using precomputed sparse boundary descriptors
  let refinedCx = Math.round(bestCand.params.cx * 2) / 2;
  let refinedCy = Math.round(bestCand.params.cy * 2) / 2;
  let refinedR = bestCand.params.radius;
  const sharpFeather = bestCand.params.feather;
  let refinedCurveA = bestCand.params.curveA;
  let refinedCurveB = bestCand.params.curveB;

  const candScale = Math.max(1, refinedR / 19.75);
  const coarseRange = Math.min(28, Math.round(8 * candScale));
  const coarseStep = Math.max(2, Math.round(1.5 * candScale));

  const pad = Math.ceil(refinedR + coarseRange + Math.round(5 * candScale) + 12);
  const rx0 = Math.max(0, Math.floor(refinedCx - pad));
  const ry0 = Math.max(0, Math.floor(refinedCy - pad));
  const rx1 = Math.min(imgW, Math.ceil(refinedCx + pad));
  const ry1 = Math.min(imgH, Math.ceil(refinedCy + pad));
  const roiW = rx1 - rx0;
  const roiH = ry1 - ry0;
  const luma = extractLumaRoi(rgba, imgW, imgH, rx0, ry0, roiW, roiH);
  const { gx, gy } = computeGradients(luma, roiW, roiH);

  // Stage 1: Wide capture basin
  const stage1Feather = Math.min(2.6, Math.max(0.8, 0.95 * candScale));
  const s1Desc = buildBoundaryDescriptor(
    refinedR,
    stage1Feather,
    refinedCurveA,
    refinedCurveB,
    false,
  );
  let stage1Best = -Number.POSITIVE_INFINITY;
  let stage1BestMatch = -Number.POSITIVE_INFINITY;
  const nominalCx = refinedCx;
  const nominalCy = refinedCy;

  for (let dy = -coarseRange; dy <= coarseRange; dy += coarseStep) {
    for (let dx = -coarseRange; dx <= coarseRange; dx += coarseStep) {
      const cCx = nominalCx + dx;
      const cCy = nominalCy + dy;
      const ev = scoreDescriptor(
        s1Desc,
        luma,
        gx,
        gy,
        roiW,
        roiH,
        cCx - rx0,
        cCy - ry0,
      );
      if (ev.score > stage1Best) {
        stage1Best = ev.score;
        stage1BestMatch = ev.matchScore;
        refinedCx = cCx;
        refinedCy = cCy;
      }
    }
  }

  if (candScale > 1.25) {
    const baseStage1R = refinedR;
    for (const mult of [-2, 2]) {
      const cR = Math.max(10, Math.round(baseStage1R + mult * candScale));
      const rDesc = buildBoundaryDescriptor(
        cR,
        stage1Feather,
        refinedCurveA,
        refinedCurveB,
        false,
      );
      const ev = scoreDescriptor(
        rDesc,
        luma,
        gx,
        gy,
        roiW,
        roiH,
        refinedCx - rx0,
        refinedCy - ry0,
      );
      if (ev.matchScore > stage1BestMatch) {
        stage1BestMatch = ev.matchScore;
        refinedR = cR;
      }
    }
  }

  // Stage 2: Medium lock
  const stage2Feather = 0.65;
  const stage2Step = Math.max(1, Math.floor(coarseStep / 2));
  const s2Desc = buildBoundaryDescriptor(
    refinedR,
    stage2Feather,
    refinedCurveA,
    refinedCurveB,
    false,
  );
  const medBaseCx = refinedCx;
  const medBaseCy = refinedCy;
  let stage2Best = -Number.POSITIVE_INFINITY;
  let stage2BestMatch = -Number.POSITIVE_INFINITY;

  for (let dy = -coarseStep; dy <= coarseStep; dy += stage2Step) {
    for (let dx = -coarseStep; dx <= coarseStep; dx += stage2Step) {
      const cCx = medBaseCx + dx;
      const cCy = medBaseCy + dy;
      const ev = scoreDescriptor(
        s2Desc,
        luma,
        gx,
        gy,
        roiW,
        roiH,
        cCx - rx0,
        cCy - ry0,
      );
      if (ev.score > stage2Best) {
        stage2Best = ev.score;
        stage2BestMatch = ev.matchScore;
        refinedCx = cCx;
        refinedCy = cCy;
      }
    }
  }

  if (candScale > 1.25) {
    const rSpan = Math.round(1.5 * candScale);
    const medBaseR = refinedR;
    for (let cR = Math.max(10, medBaseR - rSpan); cR <= medBaseR + rSpan; cR += 1) {
      const rDesc = buildBoundaryDescriptor(
        cR,
        stage2Feather,
        refinedCurveA,
        refinedCurveB,
        false,
      );
      const ev = scoreDescriptor(
        rDesc,
        luma,
        gx,
        gy,
        roiW,
        roiH,
        refinedCx - rx0,
        refinedCy - ry0,
      );
      if (ev.matchScore > stage2BestMatch) {
        stage2BestMatch = ev.matchScore;
        refinedR = cR;
      }
    }
  }

  // Stage 3: Tight ROI + Pass 3a (0.5px center snap) -> Pass 3b (joint R, curveA) -> Pass 3c (polish)
  const pad3 = Math.ceil(refinedR + 10);
  const rx0_3 = Math.max(0, Math.floor(refinedCx - pad3));
  const ry0_3 = Math.max(0, Math.floor(refinedCy - pad3));
  const rx1_3 = Math.min(imgW, Math.ceil(refinedCx + pad3));
  const ry1_3 = Math.min(imgH, Math.ceil(refinedCy + pad3));
  const roiW3 = rx1_3 - rx0_3;
  const roiH3 = ry1_3 - ry0_3;
  const luma3 = extractLumaRoi(rgba, imgW, imgH, rx0_3, ry0_3, roiW3, roiH3);
  const { gx: gx3, gy: gy3 } = computeGradients(luma3, roiW3, roiH3);

  // Pass 3a: 0.5px center snap in +-2px
  let winDesc = buildBoundaryDescriptor(
    refinedR,
    sharpFeather,
    refinedCurveA,
    refinedCurveB,
    true,
  );
  const s3BaseCx = refinedCx;
  const s3BaseCy = refinedCy;
  let bestRefinedEval = scoreDescriptor(
    winDesc,
    luma3,
    gx3,
    gy3,
    roiW3,
    roiH3,
    s3BaseCx - rx0_3,
    s3BaseCy - ry0_3,
  );

  for (let dy = -2; dy <= 2; dy += 0.5) {
    for (let dx = -2; dx <= 2; dx += 0.5) {
      const cCx = s3BaseCx + dx;
      const cCy = s3BaseCy + dy;
      const ev = scoreDescriptor(
        winDesc,
        luma3,
        gx3,
        gy3,
        roiW3,
        roiH3,
        cCx - rx0_3,
        cCy - ry0_3,
      );
      if (ev.score > bestRefinedEval.score) {
        bestRefinedEval = ev;
        refinedCx = cCx;
        refinedCy = cCy;
      }
    }
  }

  // Pass 3b: Joint (R, curveA) lock at snapped center for 2K/4K using Cauchy-Schwarz matchScore
  if (candScale > 1.25) {
    const isFlow =
      bestCand.presetUsed === 'flow-1k' || bestCand.presetUsed === 'flow-scaled';
    const curveCandidates = isFlow
      ? [0.2, 0.25, 0.3, 0.35, 0.39]
      : [refinedCurveA];
    const baseJointR = refinedR;
    const baseCurveB = refinedCurveB;

    for (const cA of curveCandidates) {
      const cB = isFlow ? curveBForA(cA) : baseCurveB;
      for (let dr = -4; dr <= 5; dr++) {
        const cR = Math.max(6, baseJointR + dr);
        const desc = buildBoundaryDescriptor(cR, sharpFeather, cA, cB, true);
        const ev = scoreDescriptor(
          desc,
          luma3,
          gx3,
          gy3,
          roiW3,
          roiH3,
          refinedCx - rx0_3,
          refinedCy - ry0_3,
        );
        if (ev.matchScore > bestRefinedEval.matchScore) {
          bestRefinedEval = ev;
          refinedR = cR;
          refinedCurveA = cA;
          refinedCurveB = cB;
          winDesc = desc;
        }
      }
    }
  }

  // Pass 3c: Final 0.5px center + 0.5px radius polish
  const baseCx = refinedCx;
  const baseCy = refinedCy;
  for (let dy = -1; dy <= 1; dy += 0.5) {
    for (let dx = -1; dx <= 1; dx += 0.5) {
      const cCx = baseCx + dx;
      const cCy = baseCy + dy;
      const ev = scoreDescriptor(
        winDesc,
        luma3,
        gx3,
        gy3,
        roiW3,
        roiH3,
        cCx - rx0_3,
        cCy - ry0_3,
      );
      if (ev.score > bestRefinedEval.score) {
        bestRefinedEval = ev;
        refinedCx = cCx;
        refinedCy = cCy;
      }
    }
  }

  const basePolishR = refinedR;
  const radiusThreshold = candScale > 1.25 ? 1.0 : 1.06;
  for (const dr of [-0.5, 0.5]) {
    const cR = Math.max(6, basePolishR + dr);
    const desc = buildBoundaryDescriptor(
      cR,
      sharpFeather,
      refinedCurveA,
      refinedCurveB,
      true,
    );
    const ev = scoreDescriptor(
      desc,
      luma3,
      gx3,
      gy3,
      roiW3,
      roiH3,
      refinedCx - rx0_3,
      refinedCy - ry0_3,
    );
    if (ev.matchScore > bestRefinedEval.matchScore * radiusThreshold) {
      bestRefinedEval = ev;
      refinedR = cR;
    }
  }

  const detected =
    bestRefinedEval.score > 0.01 && bestRefinedEval.positiveLobes >= 3;

  const gradAlpha = detected
    ? estimateOptimalAlpha(
        luma3,
        roiW3,
        roiH3,
        refinedCx - rx0_3,
        refinedCy - ry0_3,
        refinedR,
        sharpFeather,
        refinedCurveA,
        refinedCurveB,
        bestCand.params.alpha,
        bestRefinedEval.brightBgFraction,
      )
    : bestCand.params.alpha;

  let finalAlpha = bestCand.params.alpha;
  if (detected) {
    const { alpha: pairAlpha, pairCount } = estimateAlphaFromRgbPairs(
      rgba,
      imgW,
      imgH,
      refinedCx,
      refinedCy,
      refinedR,
      refinedCurveA,
      refinedCurveB,
    );

    if (pairCount >= 20) {
      finalAlpha =
        Math.abs(pairAlpha - gradAlpha) <= 0.08
          ? 0.65 * pairAlpha + 0.35 * gradAlpha
          : pairAlpha;
    } else if (pairCount >= 8) {
      finalAlpha =
        Math.abs(pairAlpha - gradAlpha) <= 0.08
          ? 0.5 * pairAlpha + 0.5 * gradAlpha
          : 0.35 * pairAlpha + 0.65 * gradAlpha;
    } else {
      finalAlpha = gradAlpha;
    }
    finalAlpha = clamp(finalAlpha, 0.16, 0.72);
  }

  const confidence = detected
    ? clamp(Math.round((bestRefinedEval.score / 0.045) * 100), 35, 99)
    : clamp(Math.round((Math.max(0, bestRefinedEval.score) / 0.045) * 100), 0, 34);

  if (!detected) {
    return {
      detected: false,
      confidence,
      presetUsed: fallbackPreset,
      presetLabel: PRESET_LABELS[fallbackPreset],
      params: getPresetParams(fallbackPreset, imgW, imgH),
      lobeScores: bestRefinedEval.lobeScores,
    };
  }

  return {
    detected: true,
    confidence,
    presetUsed: bestCand.presetUsed,
    presetLabel: bestCand.presetLabel,
    params: {
      cx: Math.round(refinedCx * 10) / 10,
      cy: Math.round(refinedCy * 10) / 10,
      radius: Math.round(refinedR * 100) / 100,
      alpha: Math.round(finalAlpha * 1000) / 1000,
      feather: sharpFeather,
      edgeExpand: bestCand.params.edgeExpand,
      curveA: refinedCurveA,
      curveB: refinedCurveB,
    },
    lobeScores: bestRefinedEval.lobeScores,
  };
}

function bezierContourDist(
  x: number,
  y: number,
  cx: number,
  cy: number,
  r: number,
  lutBx: Float32Array,
  lutBy: Float32Array,
): number {
  const ax = Math.abs(x - cx);
  const ay = Math.abs(y - cy);
  let minD2 = Number.POSITIVE_INFINITY;
  for (let k = 0; k < lutBx.length; k++) {
    const dx = ax - lutBx[k] * r;
    const dy = ay - lutBy[k] * r;
    const d2 = dx * dx + dy * dy;
    if (d2 < minD2) minD2 = d2;
  }
  return Math.sqrt(minD2);
}

/**
 * Removes the white semi-transparent sparkle watermark via Reverse Alpha Blending
 * within the tight bounding ROI and applies edge-preserving 5x5 bilateral diffusion
 * along an expanded perimeter ribbon (`edgeExpand`) to eliminate JPEG halo outlines.
 */
export function removeWatermarkRegion(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  params: WatermarkParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const { cx, cy, radius, alpha, feather, edgeExpand, curveA, curveB } = params;
  if (alpha <= 0.001 || radius < 2) return out;

  const kRad =
    edgeExpand > 0.1
      ? Math.max(2, Math.min(5, Math.ceil(edgeExpand + 1)))
      : 2;
  const pad = Math.ceil(radius + Math.max(0, edgeExpand) + kRad + 6);
  const rx0 = Math.max(0, Math.floor(cx - pad));
  const ry0 = Math.max(0, Math.floor(cy - pad));
  const rx1 = Math.min(imgW, Math.ceil(cx + pad));
  const ry1 = Math.min(imgH, Math.ceil(cy + pad));
  const roiW = rx1 - rx0;
  const roiH = ry1 - ry0;
  if (roiW <= 0 || roiH <= 0) return out;

  const localCx = cx - rx0;
  const localCy = cy - ry0;
  const mask = generateSparkleMask(
    roiW,
    roiH,
    localCx,
    localCy,
    radius,
    feather,
    curveA,
    curveB,
  );

  // Step 1: Reverse Alpha Blending into float ROI buffer
  const cleanRgb = new Float32Array(roiW * roiH * 3);

  for (let y = 0; y < roiH; y++) {
    const iy = ry0 + y;
    const mRow = y * roiW;
    const imgRow = iy * imgW;
    for (let x = 0; x < roiW; x++) {
      const m = mask[mRow + x];
      const ix = rx0 + x;
      const p = (imgRow + ix) * 4;
      const cIdx = (mRow + x) * 3;

      if (m <= 0.0005) {
        cleanRgb[cIdx] = out[p];
        cleanRgb[cIdx + 1] = out[p + 1];
        cleanRgb[cIdx + 2] = out[p + 2];
        continue;
      }

      const a = Math.min(m * alpha, 0.88);
      const inv = 1 / (1 - a);
      const a255 = a * 255;

      const r = clamp((out[p] - a255) * inv, 0, 255);
      const g = clamp((out[p + 1] - a255) * inv, 0, 255);
      const b = clamp((out[p + 2] - a255) * inv, 0, 255);

      cleanRgb[cIdx] = r;
      cleanRgb[cIdx + 1] = g;
      cleanRgb[cIdx + 2] = b;

      out[p] = Math.round(r);
      out[p + 1] = Math.round(g);
      out[p + 2] = Math.round(b);
    }
  }

  // Step 2: Edge-preserving adaptive bilateral perimeter ribbon healing along the exact Bezier contour
  if (edgeExpand > 0.1 && roiW > kRad * 2 && roiH > kRad * 2) {
    const { bx: lutBx, by: lutBy } = buildBezierCurveLut(curveA, curveB, 64);
    const totalPixels = roiW * roiH;
    const absSds = new Float32Array(totalPixels);
    const inBand = new Uint8Array(totalPixels);
    const updX: number[] = [];
    const updY: number[] = [];
    const maxCheck = radius + edgeExpand + 2;

    for (let y = 0; y < roiH; y++) {
      const row = y * roiW;
      const dy = Math.abs(y - localCy);
      for (let x = 0; x < roiW; x++) {
        const i = row + x;
        if (dy > maxCheck || Math.abs(x - localCx) > maxCheck) {
          absSds[i] = maxCheck;
          continue;
        }
        const absSd = bezierContourDist(
          x,
          y,
          localCx,
          localCy,
          radius,
          lutBx,
          lutBy,
        );
        absSds[i] = absSd;
        if (absSd <= edgeExpand) {
          inBand[i] = 1;
          if (x >= kRad && x < roiW - kRad && y >= kRad && y < roiH - kRad) {
            updX.push(x);
            updY.push(y);
          }
        }
      }
    }

    if (updX.length > 0) {
      const u = new Float32Array(cleanRgb);
      const nxt = new Float32Array(cleanRgb);
      const sigmaColor = 24.0;
      const inv2s2 = 1 / (2 * sigmaColor * sigmaColor);
      const sigmaSpatial = kRad * 0.75;
      const inv2sp2 = 1 / (2 * sigmaSpatial * sigmaSpatial);
      const kSize = kRad * 2 + 1;
      const spatialWeights = new Float32Array(kSize * kSize);
      for (let ky = -kRad; ky <= kRad; ky++) {
        for (let kx = -kRad; kx <= kRad; kx++) {
          spatialWeights[(ky + kRad) * kSize + (kx + kRad)] = Math.exp(
            -(kx * kx + ky * ky) * inv2sp2,
          );
        }
      }

      const iters = Math.min(8, Math.max(4, Math.round(edgeExpand * 3.5)));

      for (let it = 0; it < iters; it++) {
        const insideWeight = it > 0 ? 0.4 : 0.05;
        for (let idx = 0; idx < updX.length; idx++) {
          const x = updX[idx];
          const y = updY[idx];
          const pos = y * roiW + x;
          const cIdx = pos * 3;
          const r0 = u[cIdx];
          const g0 = u[cIdx + 1];
          const b0 = u[cIdx + 2];

          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          let sumW = 0;

          for (let ky = -kRad; ky <= kRad; ky++) {
            const nRow = (y + ky) * roiW;
            const kRow = (ky + kRad) * kSize;
            for (let kx = -kRad; kx <= kRad; kx++) {
              if (ky === 0 && kx === 0) continue;
              const nPos = nRow + x + kx;
              const nIdx = nPos * 3;
              const nr = u[nIdx];
              const ng = u[nIdx + 1];
              const nb = u[nIdx + 2];
              const dr = nr - r0;
              const dg = ng - g0;
              const db = nb - b0;
              const diff2 = (dr * dr + dg * dg + db * db) / 3;
              const wColor = Math.exp(-diff2 * inv2s2);
              const wSrc = inBand[nPos] === 0 ? 2.5 : insideWeight;
              const w =
                wColor * wSrc * spatialWeights[kRow + kx + kRad];
              sumR += nr * w;
              sumG += ng * w;
              sumB += nb * w;
              sumW += w;
            }
          }

          if (sumW > 1e-4) {
            nxt[cIdx] = sumR / sumW;
            nxt[cIdx + 1] = sumG / sumW;
            nxt[cIdx + 2] = sumB / sumW;
          } else {
            nxt[cIdx] = r0;
            nxt[cIdx + 1] = g0;
            nxt[cIdx + 2] = b0;
          }
        }

        for (let idx = 0; idx < updX.length; idx++) {
          const pos = updY[idx] * roiW + updX[idx];
          const cIdx = pos * 3;
          u[cIdx] = nxt[cIdx];
          u[cIdx + 1] = nxt[cIdx + 1];
          u[cIdx + 2] = nxt[cIdx + 2];
        }
      }

      const falloffDenom = Math.max(edgeExpand * 0.4, 0.5);
      for (let idx = 0; idx < updX.length; idx++) {
        const x = updX[idx];
        const y = updY[idx];
        const pos = y * roiW + x;
        const t = clamp((edgeExpand - absSds[pos]) / falloffDenom, 0, 1);
        const weight = t * t * (3 - 2 * t);
        const cIdx = pos * 3;
        const p = ((ry0 + y) * imgW + (rx0 + x)) * 4;

        out[p] = Math.round(
          clamp(cleanRgb[cIdx] * (1 - weight) + u[cIdx] * weight, 0, 255),
        );
        out[p + 1] = Math.round(
          clamp(
            cleanRgb[cIdx + 1] * (1 - weight) + u[cIdx + 1] * weight,
            0,
            255,
          ),
        );
        out[p + 2] = Math.round(
          clamp(
            cleanRgb[cIdx + 2] * (1 - weight) + u[cIdx + 2] * weight,
            0,
            255,
          ),
        );
      }
    }
  }

  return out;
}
