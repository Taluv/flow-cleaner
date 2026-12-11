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

interface CandidateSeed {
  presetUsed: ResolvedPresetId;
  presetLabel: string;
  cx: number;
  cy: number;
  radius: number;
  alpha: number;
  feather: number;
  curveA: number;
  curveB: number;
  tier0Score: number;
}

interface EvalScore {
  score: number;
  matchScore: number;
  overallMean: number;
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
  cache?: Map<string, BoundaryDescriptor>,
): BoundaryDescriptor {
  const qR = Math.round(radius * 4) / 4;
  const qF = Math.round(feather * 20) / 20;
  const qA = Math.round(curveA * 100) / 100;
  const qB = Math.round(curveB * 1000) / 1000;
  const cacheKey = `${qR}|${qF}|${qA}|${qB}|${supersample ? 1 : 0}`;
  if (cache) {
    const hit = cache.get(cacheKey);
    if (hit) return hit;
  }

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

  const desc: BoundaryDescriptor = {
    ox: new Float32Array(oxList),
    oy: new Float32Array(oyList),
    nx: new Float32Array(nxList),
    ny: new Float32Array(nyList),
    gmag: new Float32Array(gmagList),
    quad: new Uint8Array(quadList),
    count: oxList.length,
  };
  cache?.set(cacheKey, desc);
  return desc;
}

function bilinearSample(
  field: Float32Array,
  w: number,
  h: number,
  x: number,
  y: number,
): number {
  const cx = clamp(x, 0, w - 1.001);
  const cy = clamp(y, 0, h - 1.001);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const fx = cx - x0;
  const fy = cy - y0;
  const ifx = 1 - fx;
  const ify = 1 - fy;
  const i00 = y0 * w + x0;
  return (
    field[i00] * (ifx * ify) +
    field[i00 + 1] * (fx * ify) +
    field[i00 + w] * (ifx * fy) +
    field[i00 + w + 1] * (fx * fy)
  );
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
    const cj = clamp(jump, -0.05, 0.25);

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

  const sortedLobes = lobeScores.slice().sort((a, b) => a - b);
  const balanceBonus = clamp(
    sortedLobes[1] / Math.max(overallMean, 0.015),
    0,
    1,
  );
  const lobeFactor =
    0.4 + 0.35 * (positiveLobes / 4) + 0.25 * balanceBonus;
  const score = overallMean * lobeFactor;
  // Balanced template correlation: avoids both tiny-R overfit and oversized-R sqrt(L) bloat
  const matchScore =
    overallMean * lobeFactor * Math.pow(Math.max(1, sumW), 0.38);
  const brightBgFraction = totalCount > 0 ? brightCount / totalCount : 1;

  return {
    score,
    matchScore,
    overallMean,
    positiveLobes,
    lobeScores,
    brightBgFraction,
  };
}

function getMinWideRadius(imgW: number, imgH: number): number {
  return Math.max(13, Math.min(20, Math.round(Math.min(imgW, imgH) * 0.024)));
}

function getCompactCornerLimit(imgW: number, imgH: number): number {
  const avgDim = 0.5 * (imgW + imgH);
  return Math.max(95, Math.round(avgDim * 0.12));
}

function getMinPlausibleRadius(
  imgW: number,
  imgH: number,
  cx?: number,
  cy?: number,
): number {
  const wideMin = getMinWideRadius(imgW, imgH);
  if (cx === undefined || cy === undefined) {
    return wideMin;
  }
  const compactLimit = getCompactCornerLimit(imgW, imgH);
  if (imgW - cx <= compactLimit && imgH - cy <= compactLimit) {
    const avgDim = 0.5 * (imgW + imgH);
    return Math.max(9.5, Math.min(wideMin, Math.round(avgDim * 0.01)));
  }
  return wideMin;
}

/**
 * Tier 0: Fast multi-scale pyramid sweep across the bottom-right corner
 * using scale-invariant 36-point concave-Bezier inward/outward step pairs.
 */
function sweepCornerPyramid(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
): CandidateSeed[] {
  const cornerW = Math.min(imgW, Math.max(190, Math.round(imgW * 0.24)));
  const cornerH = Math.min(imgH, Math.max(170, Math.round(imgH * 0.26)));
  const rx0 = imgW - cornerW;
  const ry0 = imgH - cornerH;

  const ds = Math.max(1, Math.ceil(Math.max(cornerW, cornerH) / 300));
  const pW = Math.floor(cornerW / ds);
  const pH = Math.floor(cornerH / ds);
  if (pW < 24 || pH < 24) return [];

  const pLuma = new Float32Array(pW * pH);
  const invBlock = 1 / (ds * ds);
  for (let py = 0; py < pH; py++) {
    const sy0 = ry0 + py * ds;
    for (let px = 0; px < pW; px++) {
      const sx0 = rx0 + px * ds;
      let sum = 0;
      for (let dy = 0; dy < ds; dy++) {
        const row = (sy0 + dy) * imgW + sx0;
        for (let dx = 0; dx < ds; dx++) {
          const p = (row + dx) * 4;
          sum += 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
        }
      }
      pLuma[py * pW + px] = sum * invBlock;
    }
  }

  // Log-spaced radius ladder covering minPlausibleR .. 136px
  const maxAllowedR = Math.min(136, Math.min(imgW, imgH) * 0.16);
  const compactLimit = getCompactCornerLimit(imgW, imgH);
  const minWideR = getMinWideRadius(imgW, imgH);
  const minAllowedR = getMinPlausibleRadius(imgW, imgH, imgW - 1, imgH - 1);
  const radiiDs: number[] = [];
  for (let r = minAllowedR; r <= maxAllowedR + 1; r *= 1.22) {
    const rDs = r / ds;
    if (rDs >= 3.2) {
      radiiDs.push(rDs);
    }
  }
  if (radiiDs.length === 0) {
    radiiDs.push(Math.max(3.2, 19.75 / ds));
  }

  const curveA = 0.24;
  const curveB = 0.344;
  const ptsPerQuad = 9;

  interface Peak {
    cx: number;
    cy: number;
    radius: number;
    score: number;
  }
  const peaks: Peak[] = [];

  for (const rDs of radiiDs) {
    const step = Math.max(1.2, rDs * 0.18);
    const inOx = new Float32Array(ptsPerQuad * 4);
    const inOy = new Float32Array(ptsPerQuad * 4);
    const outOx = new Float32Array(ptsPerQuad * 4);
    const outOy = new Float32Array(ptsPerQuad * 4);
    const quadIdx = new Uint8Array(ptsPerQuad * 4);

    let idx = 0;
    for (let k = 0; k < ptsPerQuad; k++) {
      const t = 0.1 + (0.8 * k) / (ptsPerQuad - 1);
      const u = 1 - t;
      const u2 = u * u;
      const t2 = t * t;

      const bx = (3 * u2 * t * curveA + 3 * u * t2 * curveB + t2 * t) * rDs;
      const by = (u2 * u + 3 * u2 * t * curveB + 3 * u * t2 * curveA) * rDs;

      const dbx =
        (3 * u2 * curveA + 6 * u * t * (curveB - curveA) + 3 * t2 * (1 - curveB)) *
        rDs;
      const dby =
        (-3 * u2 * (1 - curveB) +
          6 * u * t * (curveA - curveB) -
          3 * t2 * curveA) *
        rDs;
      const len = Math.hypot(dbx, dby) + 1e-6;
      // In Quadrant 1 (x>0, y>0), (dby, -dbx) points inward toward center (0, 0)
      const inNx = dby / len;
      const inNy = -dbx / len;

      let q = 0;
      for (const [sx, sy] of [
        [1, 1],
        [-1, 1],
        [-1, -1],
        [1, -1],
      ] as const) {
        const px = sx * bx;
        const py = sy * by;
        const nx = sx * inNx;
        const ny = sy * inNy;
        inOx[idx] = px + nx * step;
        inOy[idx] = py + ny * step;
        outOx[idx] = px - nx * step;
        outOy[idx] = py - ny * step;
        quadIdx[idx] = q++;
        idx++;
      }
    }

    const margin = Math.ceil(rDs + step + 1);
    const stride = rDs < 8 ? 1 : Math.max(2, Math.round(rDs * 0.15));
    const isCompactOnly = rDs * ds < minWideR;
    const minCxDs = isCompactOnly
      ? Math.max(margin, Math.floor((cornerW - compactLimit) / ds))
      : margin;
    const minCyDs = isCompactOnly
      ? Math.max(margin, Math.floor((cornerH - compactLimit) / ds))
      : margin;
    const qSums = new Float32Array(4);

    for (let cyDs = minCyDs; cyDs < pH - margin; cyDs += stride) {
      for (let cxDs = minCxDs; cxDs < pW - margin; cxDs += stride) {
        qSums[0] = 0;
        qSums[1] = 0;
        qSums[2] = 0;
        qSums[3] = 0;

        for (let j = 0; j < idx; j++) {
          const lIn = bilinearSample(pLuma, pW, pH, cxDs + inOx[j], cyDs + inOy[j]);
          const lOut = bilinearSample(pLuma, pW, pH, cxDs + outOx[j], cyDs + outOy[j]);
          const denom = Math.max(255 - lOut, 20);
          const diff = clamp((lIn - lOut) / denom, -0.1, 0.55);
          qSums[quadIdx[j]] += diff;
        }

        const q0 = qSums[0] / ptsPerQuad;
        const q1 = qSums[1] / ptsPerQuad;
        const q2 = qSums[2] / ptsPerQuad;
        const q3 = qSums[3] / ptsPerQuad;

        // Sort 4 quadrant means ascending: s0 <= s1 <= s2 <= s3
        let s0 = q0;
        let s1 = q1;
        let s2 = q2;
        let s3 = q3;
        if (s0 > s1) { const t = s0; s0 = s1; s1 = t; }
        if (s2 > s3) { const t = s2; s2 = s3; s3 = t; }
        if (s0 > s2) { const t = s0; s0 = s2; s2 = t; }
        if (s1 > s3) { const t = s1; s1 = s3; s3 = t; }
        if (s1 > s2) { const t = s1; s1 = s2; s2 = t; }

        if (s1 <= 0.025) continue;

        const meanQ = 0.25 * (s0 + s1 + s2 + s3);
        const combined = 0.35 * meanQ + 0.45 * s1 + 0.2 * s0;
        if (combined <= 0.03) continue;

        peaks.push({
          cx: rx0 + (cxDs + 0.5 * (ds > 1 ? 1 : 0)) * ds,
          cy: ry0 + (cyDs + 0.5 * (ds > 1 ? 1 : 0)) * ds,
          radius: rDs * ds,
          score: combined,
        });
      }
    }
  }

  // 3D Non-Maximum Suppression
  peaks.sort((a, b) => b.score - a.score);
  const selected: CandidateSeed[] = [];

  for (const p of peaks) {
    const minSep = Math.max(14, p.radius * 0.65);
    let duplicate = false;
    for (const kept of selected) {
      if (Math.hypot(p.cx - kept.cx, p.cy - kept.cy) < minSep) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) continue;

    selected.push({
      presetUsed: p.radius >= 26 ? 'flow-scaled' : 'flow-1k',
      presetLabel: `Tự động (${Math.round(p.radius * 2)}px)`,
      cx: p.cx,
      cy: p.cy,
      radius: clamp(p.radius, 8, 138),
      alpha: 0.31,
      feather: 0.4,
      curveA: 0.28,
      curveB: curveBForA(0.28),
      tier0Score: p.score,
    });
    if (selected.length >= 8) break;
  }

  return selected;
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

  for (let step = 12; step <= 74; step++) {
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
  const d1 = clamp(radius * 0.11, 1.3, 5.5);
  const d2 = d1 + clamp(radius * 0.09, 1.2, 5.5);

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

function measureBoundaryCancellation(
  desc: BoundaryDescriptor,
  luma: Float32Array,
  gxBefore: Float32Array,
  gyBefore: Float32Array,
  roiW: number,
  roiH: number,
  localCx: number,
  localCy: number,
  radius: number,
  feather: number,
  curveA: number,
  curveB: number,
  alpha: number,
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
    true,
  );
  const cleanLuma = new Float32Array(luma.length);
  for (let i = 0; i < luma.length; i++) {
    const a = Math.min(mask[i] * alpha, 0.88);
    cleanLuma[i] = clamp((luma[i] - a * 255) / (1 - a), 0, 255);
  }
  const { gx: gxAfter, gy: gyAfter } = computeGradients(cleanLuma, roiW, roiH);

  let energyBefore = 0;
  let energyAfter = 0;
  let dirBefore = 0;
  let dirAfter = 0;
  let sumW = 0;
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

    const gxb =
      gxBefore[i00] * w00 +
      gxBefore[i10] * w10 +
      gxBefore[i01] * w01 +
      gxBefore[i11] * w11;
    const gyb =
      gyBefore[i00] * w00 +
      gyBefore[i10] * w10 +
      gyBefore[i01] * w01 +
      gyBefore[i11] * w11;
    const gxa =
      gxAfter[i00] * w00 +
      gxAfter[i10] * w10 +
      gxAfter[i01] * w01 +
      gxAfter[i11] * w11;
    const gya =
      gyAfter[i00] * w00 +
      gyAfter[i10] * w10 +
      gyAfter[i01] * w01 +
      gyAfter[i11] * w11;

    const jb = gxb * desc.nx[k] + gyb * desc.ny[k];
    const ja = gxa * desc.nx[k] + gya * desc.ny[k];
    const w = desc.gmag[k];

    energyBefore += Math.abs(jb) * w;
    energyAfter += Math.abs(ja) * w;
    dirBefore += jb * w;
    dirAfter += ja * w;
    sumW += w;
  }

  if (sumW <= 0 || energyBefore <= 1e-4 || Math.abs(dirBefore) <= 1e-4) return 0;
  // Reject if removing the candidate watermark significantly INCREASES edge energy (>10%)
  if (energyAfter > energyBefore * 1.1) return -0.2;
  const dirReduction = clamp(
    (Math.abs(dirBefore) - Math.abs(dirAfter)) / Math.abs(dirBefore),
    -1,
    1,
  );
  const energyReduction = clamp(
    (energyBefore - energyAfter) / energyBefore,
    -1,
    1,
  );
  return 0.7 * dirReduction + 0.3 * Math.max(0, energyReduction);
}

interface RefinedCandidate {
  cx: number;
  cy: number;
  radius: number;
  curveA: number;
  curveB: number;
  alpha: number;
  feather: number;
  evalScore: EvalScore;
  reduction: number;
  pairCount: number;
  finalRank: number;
}

function refineCandidateFull(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  seed: CandidateSeed,
  descCache: Map<string, BoundaryDescriptor>,
): RefinedCandidate | null {
  const minPlausibleR = getMinPlausibleRadius(imgW, imgH, seed.cx, seed.cy);
  let refinedCx = clamp(Math.round(seed.cx * 2) / 2, 8, imgW - 8);
  let refinedCy = clamp(Math.round(seed.cy * 2) / 2, 8, imgH - 8);
  let refinedR = clamp(seed.radius, minPlausibleR, 138);
  const sharpFeather = 0.4;
  let refinedCurveA = seed.curveA;
  let refinedCurveB = seed.curveB;

  const wideRadiusPad = Math.ceil(refinedR * 1.32);
  const coarseRange = Math.max(6, Math.min(28, Math.round(refinedR * 0.28)));
  const coarseStep = Math.max(1, Math.round(refinedR * 0.08));

  const pad = Math.ceil(wideRadiusPad + coarseRange + 10);
  const rx0 = Math.max(0, Math.floor(refinedCx - pad));
  const ry0 = Math.max(0, Math.floor(refinedCy - pad));
  const rx1 = Math.min(imgW, Math.ceil(refinedCx + pad));
  const ry1 = Math.min(imgH, Math.ceil(refinedCy + pad));
  const roiW = rx1 - rx0;
  const roiH = ry1 - ry0;
  if (roiW < 24 || roiH < 24) return null;

  const luma = extractLumaRoi(rgba, imgW, imgH, rx0, ry0, roiW, roiH);
  const { gx, gy } = computeGradients(luma, roiW, roiH);

  // Stage A1: Coarse center snap
  const stage1Feather = clamp(refinedR * 0.04, 0.65, 1.8);
  const s1Desc = buildBoundaryDescriptor(
    refinedR,
    stage1Feather,
    refinedCurveA,
    refinedCurveB,
    false,
    descCache,
  );
  let bestCenterScore = -Number.POSITIVE_INFINITY;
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
      if (ev.score > bestCenterScore) {
        bestCenterScore = ev.score;
        refinedCx = cCx;
        refinedCy = cCy;
      }
    }
  }

  // Stage A2: Wide geometric radius lock across ALL resolutions (7 geometric steps x 4 shapes)
  const stageAFeather = 0.5;
  const baseStageAR = refinedR;
  let bestMatch = -Number.POSITIVE_INFINITY;
  const minSweepR = Math.max(minPlausibleR, Math.round(baseStageAR * 0.78));
  const maxSweepR = Math.min(138, Math.round(baseStageAR * 1.24));

  for (let i = 0; i < 7; i++) {
    const frac = i / 6;
    const cR = clamp(
      Math.round((minSweepR * Math.pow(maxSweepR / Math.max(minPlausibleR, minSweepR), frac)) * 2) / 2,
      minPlausibleR,
      138,
    );
    for (const cA of [0.0, 0.18, 0.3, 0.36]) {
      const cB = curveBForA(cA);
      const desc = buildBoundaryDescriptor(
        cR,
        stageAFeather,
        cA,
        cB,
        false,
        descCache,
      );
      const ev = scoreDescriptor(
        desc,
        luma,
        gx,
        gy,
        roiW,
        roiH,
        refinedCx - rx0,
        refinedCy - ry0,
      );
      if (ev.matchScore > bestMatch) {
        bestMatch = ev.matchScore;
        refinedR = cR;
        refinedCurveA = cA;
        refinedCurveB = cB;
      }
    }
  }

  // Stage A3: Medium 1px center snap with locked coarse R
  const medRange = Math.max(2, Math.round(refinedR * 0.08));
  const medDesc = buildBoundaryDescriptor(
    refinedR,
    stageAFeather,
    refinedCurveA,
    refinedCurveB,
    false,
    descCache,
  );
  const medCx = refinedCx;
  const medCy = refinedCy;
  let bestMedScore = -Number.POSITIVE_INFINITY;

  for (let dy = -medRange; dy <= medRange; dy++) {
    for (let dx = -medRange; dx <= medRange; dx++) {
      const cCx = medCx + dx;
      const cCy = medCy + dy;
      const ev = scoreDescriptor(
        medDesc,
        luma,
        gx,
        gy,
        roiW,
        roiH,
        cCx - rx0,
        cCy - ry0,
      );
      if (ev.score > bestMedScore) {
        bestMedScore = ev.score;
        refinedCx = cCx;
        refinedCy = cCy;
      }
    }
  }

  // Stage A4: Joint 2D fine (radius x curveA) lock (5 radii x 5 curves)
  const fineRStep = Math.max(0.5, Math.round((refinedR * 0.025) * 2) / 2);
  const fineRSpan = fineRStep * 2;
  const fineBaseR = refinedR;
  const fineBaseA = refinedCurveA;
  const jointCurves = Array.from(
    new Set(
      [-0.1, -0.05, 0, 0.05, 0.1].map((da) =>
        clamp(Math.round((fineBaseA + da) * 100) / 100, 0, 0.4),
      ),
    ),
  );
  bestMatch = -Number.POSITIVE_INFINITY;

  for (const cA of jointCurves) {
    const cB = curveBForA(cA);
    for (let dr = -fineRSpan; dr <= fineRSpan + 1e-6; dr += fineRStep) {
      const cR = clamp(Math.round((fineBaseR + dr) * 2) / 2, minPlausibleR, 138);
      const desc = buildBoundaryDescriptor(
        cR,
        stageAFeather,
        cA,
        cB,
        false,
        descCache,
      );
      const ev = scoreDescriptor(
        desc,
        luma,
        gx,
        gy,
        roiW,
        roiH,
        refinedCx - rx0,
        refinedCy - ry0,
      );
      if (ev.matchScore > bestMatch) {
        bestMatch = ev.matchScore;
        refinedR = cR;
        refinedCurveA = cA;
        refinedCurveB = cB;
      }
    }
  }

  // Stage B: Sub-pixel precision lock in tight ROI (supersample = true, uniform sharpFeather = 0.4)
  const pad3 = Math.ceil(refinedR + 12);
  const rx0_3 = Math.max(0, Math.floor(refinedCx - pad3));
  const ry0_3 = Math.max(0, Math.floor(refinedCy - pad3));
  const rx1_3 = Math.min(imgW, Math.ceil(refinedCx + pad3));
  const ry1_3 = Math.min(imgH, Math.ceil(refinedCy + pad3));
  const roiW3 = rx1_3 - rx0_3;
  const roiH3 = ry1_3 - ry0_3;
  if (roiW3 < 16 || roiH3 < 16) return null;

  const luma3 = extractLumaRoi(rgba, imgW, imgH, rx0_3, ry0_3, roiW3, roiH3);
  const { gx: gx3, gy: gy3 } = computeGradients(luma3, roiW3, roiH3);

  let winDesc = buildBoundaryDescriptor(
    refinedR,
    sharpFeather,
    refinedCurveA,
    refinedCurveB,
    true,
    descCache,
  );
  let bestRefinedEval = scoreDescriptor(
    winDesc,
    luma3,
    gx3,
    gy3,
    roiW3,
    roiH3,
    refinedCx - rx0_3,
    refinedCy - ry0_3,
  );

  // B1: 0.5px center snap in +-1.5px
  const b1Cx = refinedCx;
  const b1Cy = refinedCy;
  for (let dy = -1.5; dy <= 1.5; dy += 0.5) {
    for (let dx = -1.5; dx <= 1.5; dx += 0.5) {
      const cCx = b1Cx + dx;
      const cCy = b1Cy + dy;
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

  // B2a: Constant-waist diagonal probe (R, curveA) at sharp supersampled resolution
  const diagBaseR = refinedR;
  const diagBaseA = refinedCurveA;
  for (const da of [-0.16, -0.08, 0.08, 0.16]) {
    const cA = clamp(Math.round((diagBaseA + da) * 100) / 100, 0, 0.4);
    if (cA === diagBaseA) continue;
    const actualDa = cA - diagBaseA;
    const cR = clamp(
      Math.round(diagBaseR * (1 - 0.65 * actualDa) * 2) / 2,
      minPlausibleR,
      138,
    );
    const cB = curveBForA(cA);
    const desc = buildBoundaryDescriptor(
      cR,
      sharpFeather,
      cA,
      cB,
      true,
      descCache,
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
    if (ev.matchScore > bestRefinedEval.matchScore) {
      bestRefinedEval = ev;
      refinedR = cR;
      refinedCurveA = cA;
      refinedCurveB = cB;
      winDesc = desc;
    }
  }

  // B2b: Joint (R, curveA) polish in +-1.5px x +-0.04, then +-0.25px R & +-0.02 curveA
  const b2BaseR = refinedR;
  const b2BaseA = refinedCurveA;
  const b2Curves = Array.from(
    new Set([-0.04, 0, 0.04].map((da) => clamp(Math.round((b2BaseA + da) * 100) / 100, 0, 0.4))),
  );
  for (const cA of b2Curves) {
    const cB = curveBForA(cA);
    for (let dr = -1.5; dr <= 1.5; dr += 0.5) {
      const cR = clamp(b2BaseR + dr, minPlausibleR, 138);
      const desc = buildBoundaryDescriptor(
        cR,
        sharpFeather,
        cA,
        cB,
        true,
        descCache,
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
      if (ev.matchScore > bestRefinedEval.matchScore) {
        bestRefinedEval = ev;
        refinedR = cR;
        refinedCurveA = cA;
        refinedCurveB = cB;
        winDesc = desc;
      }
    }
  }
  const b2QuarterR = refinedR;
  for (const dr of [-0.25, 0.25]) {
    const cR = clamp(b2QuarterR + dr, minPlausibleR, 138);
    const desc = buildBoundaryDescriptor(
      cR,
      sharpFeather,
      refinedCurveA,
      refinedCurveB,
      true,
      descCache,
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
    if (ev.matchScore > bestRefinedEval.matchScore) {
      bestRefinedEval = ev;
      refinedR = cR;
      winDesc = desc;
    }
  }

  // B3: Fine curveA polish (+-0.02 step)
  const b3BaseA = refinedCurveA;
  for (const da of [-0.02, 0.02]) {
    const cA = clamp(Math.round((b3BaseA + da) * 100) / 100, 0, 0.42);
    const cB = curveBForA(cA);
    const desc = buildBoundaryDescriptor(
      refinedR,
      sharpFeather,
      cA,
      cB,
      true,
      descCache,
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
    if (ev.matchScore > bestRefinedEval.matchScore) {
      bestRefinedEval = ev;
      refinedCurveA = cA;
      refinedCurveB = cB;
      winDesc = desc;
    }
  }

  // B4: Final 0.25px center polish in +-0.5px
  const b4Cx = refinedCx;
  const b4Cy = refinedCy;
  for (let dy = -0.5; dy <= 0.5; dy += 0.25) {
    for (let dx = -0.5; dx <= 0.5; dx += 0.25) {
      const cCx = b4Cx + dx;
      const cCy = b4Cy + dy;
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

  // Stage C: Dual alpha estimation + closed-loop boundary energy cancellation check
  const gradAlpha = estimateOptimalAlpha(
    luma3,
    roiW3,
    roiH3,
    refinedCx - rx0_3,
    refinedCy - ry0_3,
    refinedR,
    sharpFeather,
    refinedCurveA,
    refinedCurveB,
    seed.alpha,
    bestRefinedEval.brightBgFraction,
  );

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

  let finalAlpha = gradAlpha;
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
  }
  finalAlpha = clamp(finalAlpha, 0.12, 0.74);

  const reduction = measureBoundaryCancellation(
    winDesc,
    luma3,
    gx3,
    gy3,
    roiW3,
    roiH3,
    refinedCx - rx0_3,
    refinedCy - ry0_3,
    refinedR,
    sharpFeather,
    refinedCurveA,
    refinedCurveB,
    finalAlpha,
  );

  const pairFactor =
    pairCount >= 12
      ? 1.15 + Math.min(0.3, (pairCount - 12) * 0.004)
      : pairCount >= 6
        ? 1.0
        : pairCount >= 3
          ? 0.72
          : 0.42;
  const finalRank =
    bestRefinedEval.matchScore *
    (0.35 + 0.65 * clamp(reduction, 0, 1)) *
    pairFactor;

  return {
    cx: refinedCx,
    cy: refinedCy,
    radius: refinedR,
    curveA: refinedCurveA,
    curveB: refinedCurveB,
    alpha: finalAlpha,
    feather: sharpFeather,
    evalScore: bestRefinedEval,
    reduction,
    pairCount,
    finalRank,
  };
}

/**
 * Automatically detects the Flow or Gemini sparkle watermark in the bottom-right region
 * via multi-scale pyramid sweep + universal scale/shape lock + closed-loop verification.
 */
export function detectFlowWatermark(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
): DetectionResult {
  const fallbackPreset: ResolvedPresetId =
    Math.min(imgW, imgH) <= 600 ? 'flow-1k' : 'flow-scaled';

  const descCache = new Map<string, BoundaryDescriptor>();

  // Tier 0: Universal bottom-right corner multi-scale pyramid sweep
  const seeds: CandidateSeed[] = sweepCornerPyramid(rgba, imgW, imgH);

  // Add nominal preset priors so calibrated Flow/Gemini locations are always represented
  const addNominalPreset = (presetId: ResolvedPresetId) => {
    const p = getPresetParams(presetId, imgW, imgH);
    if (
      p.cx - p.radius < 0 ||
      p.cy - p.radius < 0 ||
      p.cx + p.radius >= imgW ||
      p.cy + p.radius >= imgH
    ) {
      return;
    }
    seeds.push({
      presetUsed: presetId,
      presetLabel: PRESET_LABELS[presetId],
      cx: p.cx,
      cy: p.cy,
      radius: p.radius,
      alpha: p.alpha,
      feather: p.feather,
      curveA: p.curveA,
      curveB: p.curveB,
      tier0Score: 0,
    });
  };

  addNominalPreset('flow-1k');
  addNominalPreset('flow-scaled');
  if (imgW >= 1600 && imgH >= 900) {
    seeds.push({
      presetUsed: 'flow-scaled',
      presetLabel: 'Flow 2K (Cố định)',
      cx: imgW - 192.5,
      cy: imgH - 192.5,
      radius: 39.0,
      alpha: 0.305,
      feather: 0.4,
      curveA: 0.34,
      curveB: 0.3,
      tier0Score: 0,
    });
  }
  const avgDim = 0.5 * (imgW + imgH);
  const gemScaledOffset = 0.0591 * avgDim;
  const gemScaledR = clamp(0.0118 * avgDim, 8.5, 96);
  if (
    imgW - gemScaledOffset - gemScaledR >= 0 &&
    imgH - gemScaledOffset - gemScaledR >= 0
  ) {
    seeds.push({
      presetUsed: gemScaledR >= 36 ? 'gemini-96' : 'gemini-48',
      presetLabel: `Gemini Tự động (${Math.round(gemScaledR * 2)}px)`,
      cx: imgW - gemScaledOffset,
      cy: imgH - gemScaledOffset,
      radius: gemScaledR,
      alpha: 0.3,
      feather: 0.4,
      curveA: 0.32,
      curveB: curveBForA(0.32),
      tier0Score: 0,
    });
  }
  addNominalPreset('gemini-48');
  if (imgW > 1024 && imgH > 1024) {
    addNominalPreset('gemini-96');
  }

  // Tier 1 Fast Full-Res Pre-Screen across all seeds using uniform sharp feather
  interface ScreenedSeed {
    seed: CandidateSeed;
    screenRank: number;
  }
  const screened: ScreenedSeed[] = [];

  for (const seed of seeds) {
    const quickSpan = Math.max(4, Math.min(12, Math.round(seed.radius * 0.2)));
    const quickPad = Math.ceil(seed.radius * 1.15 + quickSpan + 8);
    const rx0 = Math.max(0, Math.floor(seed.cx - quickPad));
    const ry0 = Math.max(0, Math.floor(seed.cy - quickPad));
    const rx1 = Math.min(imgW, Math.ceil(seed.cx + quickPad));
    const ry1 = Math.min(imgH, Math.ceil(seed.cy + quickPad));
    const roiW = rx1 - rx0;
    const roiH = ry1 - ry0;
    if (roiW < 20 || roiH < 20) continue;

    const luma = extractLumaRoi(rgba, imgW, imgH, rx0, ry0, roiW, roiH);
    const { gx, gy } = computeGradients(luma, roiW, roiH);

    // Quick center snap
    const snapFeather = clamp(seed.radius * 0.04, 0.7, 2.0);
    const snapDesc = buildBoundaryDescriptor(
      seed.radius,
      snapFeather,
      seed.curveA,
      seed.curveB,
      false,
      descCache,
    );
    let qCx = seed.cx;
    let qCy = seed.cy;
    let bestSnapScore = -Number.POSITIVE_INFINITY;
    const qStep = Math.max(1, Math.round(seed.radius * 0.1));

    for (let dy = -quickSpan; dy <= quickSpan; dy += qStep) {
      for (let dx = -quickSpan; dx <= quickSpan; dx += qStep) {
        const ev = scoreDescriptor(
          snapDesc,
          luma,
          gx,
          gy,
          roiW,
          roiH,
          seed.cx + dx - rx0,
          seed.cy + dy - ry0,
        );
        if (ev.score > bestSnapScore) {
          bestSnapScore = ev.score;
          qCx = seed.cx + dx;
          qCy = seed.cy + dy;
        }
      }
    }

    // Quick 3-scale x 2-shape check using uniform feather = 0.55
    let bestScreenRank = -Number.POSITIVE_INFINITY;
    let bestQuickR = seed.radius;
    let bestQuickA = seed.curveA;

    const seedMinR = getMinPlausibleRadius(imgW, imgH, qCx, qCy);

    for (const rMult of [0.88, 1.0, 1.12]) {
      const cR = clamp(Math.round(seed.radius * rMult * 2) / 2, seedMinR, 138);
      for (const cA of [0.0, 0.3]) {
        const desc = buildBoundaryDescriptor(
          cR,
          0.55,
          cA,
          curveBForA(cA),
          false,
          descCache,
        );
        const ev = scoreDescriptor(
          desc,
          luma,
          gx,
          gy,
          roiW,
          roiH,
          qCx - rx0,
          qCy - ry0,
        );
        if (ev.matchScore > bestScreenRank) {
          bestScreenRank = ev.matchScore;
          bestQuickR = cR;
          bestQuickA = cA;
        }
      }
    }

    const { pairCount: quickPairs } = estimateAlphaFromRgbPairs(
      rgba,
      imgW,
      imgH,
      qCx,
      qCy,
      bestQuickR,
      bestQuickA,
      curveBForA(bestQuickA),
    );
    const quickPairFactor =
      quickPairs >= 20
        ? 1.5
        : quickPairs >= 10
          ? 1.2
          : quickPairs >= 5
            ? 0.95
            : 0.55;

    screened.push({
      seed: {
        ...seed,
        cx: qCx,
        cy: qCy,
        radius: bestQuickR,
        curveA: bestQuickA,
        curveB: curveBForA(bestQuickA),
      },
      screenRank: bestScreenRank * quickPairFactor,
    });
  }

  screened.sort((a, b) => b.screenRank - a.screenRank);

  // Keep Top 2 distinct screened seeds plus up to 2 distinct nominal presets if not already covered
  const topSeeds: CandidateSeed[] = [];
  for (const s of screened) {
    const sep = Math.max(14, s.seed.radius * 0.55);
    const dup = topSeeds.some(
      (k) =>
        Math.hypot(k.cx - s.seed.cx, k.cy - s.seed.cy) < sep &&
        Math.abs(k.radius - s.seed.radius) < Math.max(4, s.seed.radius * 0.18),
    );
    if (!dup) {
      topSeeds.push(s.seed);
      if (topSeeds.length >= 2) break;
    }
  }
  let addedNominals = 0;
  for (const s of screened) {
    if (s.seed.tier0Score !== 0) continue;
    const dup = topSeeds.some(
      (k) =>
        Math.hypot(k.cx - s.seed.cx, k.cy - s.seed.cy) < 10 &&
        Math.abs(k.radius - s.seed.radius) < 4,
    );
    if (!dup) {
      topSeeds.push(s.seed);
      addedNominals++;
      if (addedNominals >= 2) break;
    }
  }

  // Full Sub-Pixel Refinement + Closed-Loop Verification on Top seeds (early-exit on crisp lock)
  let winner: RefinedCandidate | null = null;
  for (let i = 0; i < topSeeds.length; i++) {
    const seed = topSeeds[i];
    const refined = refineCandidateFull(rgba, imgW, imgH, seed, descCache);
    if (!refined) continue;
    if (!winner || refined.finalRank > winner.finalRank) {
      winner = refined;
    }
    if (
      i === 0 &&
      refined.pairCount >= 24 &&
      refined.reduction >= 0.65 &&
      refined.evalScore.score >= 0.1 &&
      refined.evalScore.positiveLobes >= 4
    ) {
      break;
    }
  }

  if (!winner) {
    return {
      detected: false,
      confidence: 0,
      presetUsed: fallbackPreset,
      presetLabel: PRESET_LABELS[fallbackPreset],
      params: getPresetParams(fallbackPreset, imgW, imgH),
      lobeScores: [0, 0, 0, 0],
    };
  }

  const detected =
    winner.evalScore.score > 0.011 &&
    (winner.evalScore.positiveLobes >= 3 ||
      (winner.evalScore.positiveLobes >= 2 &&
        winner.evalScore.brightBgFraction > 0.35)) &&
    (winner.reduction > 0.12 ||
      (winner.pairCount >= 12 &&
        winner.evalScore.positiveLobes === 4 &&
        winner.evalScore.score > 0.05 &&
        winner.reduction > 0.0));

  const confidence = detected
    ? clamp(
        Math.round(
          (winner.evalScore.score / 0.045) * 70 +
            clamp(winner.reduction, 0, 1) * 35,
        ),
        40,
        99,
      )
    : clamp(
        Math.round((Math.max(0, winner.evalScore.score) / 0.045) * 100),
        0,
        34,
      );

  if (!detected) {
    return {
      detected: false,
      confidence,
      presetUsed: fallbackPreset,
      presetLabel: PRESET_LABELS[fallbackPreset],
      params: getPresetParams(fallbackPreset, imgW, imgH),
      lobeScores: winner.evalScore.lobeScores,
    };
  }

  const roundedR = Math.round(winner.radius * 100) / 100;
  const edgeExpand = Number(
    clamp(1.25 + (roundedR - 19.75) * 0.04, 1.2, 2.8).toFixed(1),
  );
  const pxLabel = Math.round(roundedR * 2);

  let presetUsed: ResolvedPresetId;
  let presetLabel: string;
  const avgDimOut = 0.5 * (imgW + imgH);
  const isCompactGemini =
    roundedR / avgDimOut < 0.0165 &&
    imgW - winner.cx < avgDimOut * 0.12 &&
    imgH - winner.cy < avgDimOut * 0.12;
  if (winner.curveA <= 0.12 || isCompactGemini) {
    presetUsed = roundedR >= 36 ? 'gemini-96' : 'gemini-48';
    presetLabel = `Gemini (${pxLabel}px)`;
  } else if (Math.abs(roundedR - 19.75) <= 2.2) {
    presetUsed = 'flow-1k';
    presetLabel = `Flow Chuẩn (${pxLabel}px)`;
  } else {
    presetUsed = 'flow-scaled';
    presetLabel = `Flow Tự động (${pxLabel}px)`;
  }

  return {
    detected: true,
    confidence,
    presetUsed,
    presetLabel,
    params: {
      cx: Math.round(winner.cx * 10) / 10,
      cy: Math.round(winner.cy * 10) / 10,
      radius: roundedR,
      alpha: Math.round(winner.alpha * 1000) / 1000,
      feather: winner.feather,
      edgeExpand,
      curveA: winner.curveA,
      curveB: winner.curveB,
    },
    lobeScores: winner.evalScore.lobeScores,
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
