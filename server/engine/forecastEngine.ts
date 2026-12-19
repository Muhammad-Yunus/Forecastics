import type {
  AnomalyPoint,
  ForecastExecutionResult,
  PipelineEdge,
  PipelineNode,
} from '../../src/types/foresense.ts';
import {
  computeSavitzkyGolayWeights,
  predictWithRecurrentWeights,
  runRealDeepAr,
  runRealElm,
  runRealEpsilonSvr,
  runRealPatchTst,
  runRealQuantileGradientBoost,
  runRealTemporalCnn,
  runTrainedLstmOrGru,
  type TrainedRecurrentWeights,
} from './realModels.ts';

export type { TrainedRecurrentWeights };

export interface TrainedModelWeights {
  version: string;
  modelType: string;
  arch?: 'ridge_ar' | 'lstm' | 'gru';
  lagCount: number;
  weights: number[];
  seasonalPeriod: number;
  seasonalProfile: number[];
  mean: number;
  std: number;
  residualStd: number;
  horizonSteps: number;
  quantizedInt8: number[];
  quantScale: number;
  quantZeroPoint: number;
  recurrent?: TrainedRecurrentWeights;
}

type TransformStep =
  | { kind: 'dc'; mean: number }
  | { kind: 'linear_trend'; intercept: number; slope: number; baseLen: number }
  | { kind: 'seasonal'; profile: number[]; period: number; baseLen: number }
  | { kind: 'diff1'; lastLevel: number }
  | { kind: 'diff2'; lastLevel: number; prevDelta: number; damping: number }
  | { kind: 'log1p'; shift: number }
  | { kind: 'boxcox'; lambda: number; shift: number }
  | { kind: 'minmax'; min: number; span: number }
  | { kind: 'zscore'; mean: number; std: number }
  | { kind: 'robust_iqr'; median: number; iqr: number };

interface ForecastCandidate {
  modelType: string;
  forecast: number[];
  upper: number[];
  lower: number[];
  residuals: number[];
}

interface NodeExecutionPacket {
  connected: boolean;
  rawSeries: number[];
  series: number[];
  seasonalPeriod: number;
  transforms: TransformStep[];
  forecast: number[];
  upper: number[];
  lower: number[];
  residuals: number[];
  parentForecasts: ForecastCandidate[];
  anomalies: AnomalyPoint[];
  cusumMax: number;
  maxModifiedZ: number;
  ewmaAlerts: number;
  thresholdBreaches: number;
  detectorNotes: string[];
  modelType: string;
}

function splitCsvRow(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === delim && !inQuotes) {
      out.push(cur.trim().replace(/^"|"$/g, ''));
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim().replace(/^"|"$/g, ''));
  return out;
}

export function parseCsvNumericColumn(
  csvBuffer: Buffer | string,
  preferredColumn?: string,
): { columns: string[]; selectedColumn: string; values: number[] } {
  const rawText = typeof csvBuffer === 'string' ? csvBuffer : csvBuffer.toString('utf8');
  const text = rawText.replace(/^\uFEFF/, '');
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return { columns: [], selectedColumn: '', values: [] };
  }

  const head = lines[0];
  const commaCnt = (head.match(/,/g) || []).length;
  const semiCnt = (head.match(/;/g) || []).length;
  const tabCnt = (head.match(/\t/g) || []).length;
  const delim = tabCnt > commaCnt && tabCnt >= semiCnt ? '\t' : semiCnt > commaCnt ? ';' : ',';

  const firstRow = splitCsvRow(lines[0], delim);
  const hasHeader = firstRow.some((cell) => Number.isNaN(Number(cell)));
  const columns = hasHeader ? firstRow : firstRow.map((_, idx) => `col_${idx}`);
  const dataLines = hasHeader ? lines.slice(1) : lines;

  let colIdx = -1;
  if (preferredColumn) {
    const target = preferredColumn.trim().toLowerCase();
    colIdx = columns.findIndex((c) => c.toLowerCase() === target);
  }

  if (colIdx === -1 && dataLines.length > 0) {
    const sampleCells = splitCsvRow(dataLines[0], delim);
    const numericIndices = sampleCells
      .map((cell, idx) => ({ idx, val: Number(cell) }))
      .filter((item) => cellIsFinite(sampleCells[item.idx]) && Number.isFinite(item.val));

    if (numericIndices.length > 1 && columns[numericIndices[0].idx].toLowerCase().includes('time')) {
      colIdx = numericIndices[1].idx;
    } else if (numericIndices.length > 0) {
      colIdx = numericIndices[0].idx;
    } else {
      colIdx = 0;
    }
  }

  const values: number[] = [];
  for (const line of dataLines) {
    const cells = splitCsvRow(line, delim);
    const raw = cells[colIdx];
    if (raw === undefined || raw === '' || /^(na|n\/a|null|nan|-)$/i.test(raw)) continue;
    const num = Number(raw);
    if (Number.isFinite(num)) {
      values.push(num);
    }
  }

  return {
    columns,
    selectedColumn: columns[colIdx] || 'value',
    values,
  };
}

function cellIsFinite(str: string | undefined): boolean {
  if (!str) return false;
  const n = Number(str);
  return Number.isFinite(n);
}

function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = A.length;
  const aug = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(aug[row][col]) > Math.abs(aug[maxRow][col])) {
        maxRow = row;
      }
    }
    [aug[col], aug[maxRow]] = [aug[maxRow], aug[col]];
    if (Math.abs(aug[col][col]) < 1e-10) aug[col][col] = 1e-6;
    const pVal = aug[col][col];
    for (let j = col; j <= n; j++) aug[col][j] /= pVal;
    for (let row = 0; row < n; row++) {
      if (row !== col) {
        const factor = aug[row][col];
        for (let j = col; j <= n; j++) aug[row][j] -= factor * aug[col][j];
      }
    }
  }
  return aug.map((row) => row[n]);
}

function solveRidge(X: number[][], y: number[], lambda = 0.25): number[] {
  if (X.length === 0) return [];
  const dim = X[0].length;
  const XtX: number[][] = Array.from({ length: dim }, () => new Array<number>(dim).fill(0));
  const Xty: number[] = new Array<number>(dim).fill(0);
  for (let i = 0; i < X.length; i++) {
    const r = X[i];
    for (let a = 0; a < dim; a++) {
      Xty[a] += r[a] * y[i];
      for (let b = 0; b < dim; b++) {
        XtX[a][b] += r[a] * r[b];
      }
    }
  }
  for (let d = 0; d < dim; d++) XtX[d][d] += lambda;
  return solveLinearSystem(XtX, Xty);
}

function meanAndStd(arr: number[]): { mean: number; std: number } {
  if (arr.length === 0) return { mean: 0, std: 1 };
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const variance = arr.reduce((acc, v) => acc + (v - mean) ** 2, 0) / arr.length;
  return { mean, std: Math.max(Math.sqrt(variance), 1e-6) };
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function computeSeasonalProfile(series: number[], period: number): number[] {
  if (period <= 1 || series.length < period) return [];
  const sums = new Array<number>(period).fill(0);
  const counts = new Array<number>(period).fill(0);
  const globalMean = series.reduce((a, b) => a + b, 0) / series.length;
  for (let i = 0; i < series.length; i++) {
    const slot = i % period;
    sums[slot] += series[i] - globalMean;
    counts[slot] += 1;
  }
  return sums.map((sum, i) => (counts[i] > 0 ? sum / counts[i] : 0));
}

function sigmoid(x: number): number {
  if (x > 20) return 1;
  if (x < -20) return 0;
  return 1 / (1 + Math.exp(-x));
}

function relu(x: number): number {
  return x > 0 ? x : 0;
}

// =========================================================================
// 16 DISTINCT MATHEMATICAL FORECASTING MODELS
// =========================================================================

// 1. Auto-ARIMA(p, d, q): BIC order selection + configurable differencing & MA(1) feedback
function runAutoArima(
  series: number[],
  horizonSteps: number,
  maxP = 8,
  diffOrder = -1,
  maOrder = 1,
  ridgeLambda = 0.05,
): { forecast: number[]; upper: number[]; lower: number[]; residuals: number[] } {
  const { mean, std } = meanAndStd(series);
  let num = 0;
  let den = 0;
  for (let t = 1; t < series.length; t++) {
    num += (series[t] - mean) * (series[t - 1] - mean);
    den += (series[t - 1] - mean) ** 2;
  }
  const r1 = den > 1e-8 ? num / den : 0;
  const d = diffOrder === 0 || diffOrder === 1 ? diffOrder : r1 > 0.88 && series.length >= 16 ? 1 : 0;

  const work = d === 1 ? series.slice(1).map((v, i) => v - series[i]) : [...series];
  const wStats = meanAndStd(work);
  const norm = work.map((v) => (v - wStats.mean) / wStats.std);

  const maxOrder = Math.max(1, Math.min(maxP, Math.floor(norm.length / 4)));
  const lam = Math.max(0.001, Math.min(5.0, ridgeLambda));
  let bestP = 1;
  let bestBic = Infinity;
  let bestPhi: number[] = [0.6];
  let bestResiduals: number[] = [];

  for (let p = 1; p <= maxOrder; p++) {
    const X: number[][] = [];
    const y: number[] = [];
    for (let t = p; t < norm.length; t++) {
      const row = [1];
      for (let k = 1; k <= p; k++) row.push(norm[t - k]);
      X.push(row);
      y.push(norm[t]);
    }
    if (X.length === 0) continue;
    const coefs = solveRidge(X, y, lam);
    const res = y.map((yi, i) => yi - X[i].reduce((acc, x, j) => acc + x * coefs[j], 0));
    const rss = Math.max(1e-8, res.reduce((acc, e) => acc + e * e, 0));
    const bic = y.length * Math.log(rss / y.length) + (p + 1) * Math.log(y.length);
    if (bic < bestBic) {
      bestBic = bic;
      bestP = p;
      bestPhi = coefs;
      bestResiduals = res;
    }
  }

  let theta1 = 0;
  if (maOrder >= 1 && bestResiduals.length > 2) {
    let maNum = 0;
    let maDen = 1e-8;
    for (let i = 1; i < bestResiduals.length; i++) {
      maNum += bestResiduals[i] * bestResiduals[i - 1];
      maDen += bestResiduals[i - 1] ** 2;
    }
    theta1 = Math.max(-0.6, Math.min(0.6, maNum / maDen));
  }
  const lastErr = bestResiduals[bestResiduals.length - 1] || 0;
  const sigmaE = Math.max(meanAndStd(bestResiduals).std * wStats.std, std * 0.03);

  const buf = [...norm];
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  let lastLevel = series[series.length - 1] ?? 0;

  for (let h = 0; h < horizonSteps; h++) {
    let predNorm = bestPhi[0] || 0;
    for (let k = 1; k <= bestP; k++) {
      predNorm += (bestPhi[k] || 0) * (buf[buf.length - k] ?? 0);
    }
    if (h === 0 && maOrder >= 1) predNorm += theta1 * lastErr;
    predNorm = Math.max(-4.5, Math.min(4.5, predNorm));
    buf.push(predNorm);

    const predVal = predNorm * wStats.std + wStats.mean;
    const outVal = d === 1 ? lastLevel + predVal : predVal;
    lastLevel = outVal;

    const margin = 1.96 * sigmaE * Math.sqrt(1 + (d === 1 ? 0.35 * h : 0.1 * h));
    forecast.push(Number(outVal.toFixed(4)));
    upper.push(Number((outVal + margin).toFixed(4)));
    lower.push(Number((outVal - margin).toFixed(4)));
  }

  return {
    forecast,
    upper,
    lower,
    residuals: bestResiduals.map((e) => e * wStats.std),
  };
}

// 2. Prophet-style Additive Piecewise Changepoints + Fourier Harmonics (Ridge-regularized)
function runProphetFourier(
  series: number[],
  seasonalPeriod: number,
  horizonSteps: number,
  changepoints = 6,
  harmonics = 3,
  priorScale = 0.45,
): { forecast: number[]; upper: number[]; lower: number[]; residuals: number[] } {
  const n = series.length;
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);
  const period = Math.max(4, seasonalPeriod);
  const kHarm = Math.max(1, Math.min(8, Math.round(harmonics)));
  const lam = Math.max(0.01, Math.min(10.0, priorScale));

  const cpCount = Math.min(Math.max(1, Math.round(changepoints)), Math.max(1, Math.floor(n / 8)));
  const cpLocs = Array.from({ length: cpCount }, (_, i) =>
    Math.floor(((i + 1) / (cpCount + 1)) * (n * 0.85)),
  );

  const buildRow = (t: number): number[] => {
    const tNorm = t / Math.max(1, n);
    const row: number[] = [1, tNorm];
    for (const cp of cpLocs) {
      row.push(t >= cp ? (t - cp) / Math.max(1, n) : 0);
    }
    for (let k = 1; k <= kHarm; k++) {
      const ang = (2 * Math.PI * k * t) / period;
      row.push(Math.sin(ang), Math.cos(ang));
    }
    return row;
  };

  const X = norm.map((_, t) => buildRow(t));
  const w = solveRidge(X, norm, lam);
  const residuals = norm.map((y, i) => (y - X[i].reduce((a, x, j) => a + x * w[j], 0)) * std);
  const sigmaE = Math.max(meanAndStd(residuals).std, std * 0.03);

  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  for (let h = 0; h < horizonSteps; h++) {
    const row = buildRow(n + h);
    const predNorm = row.reduce((a, x, j) => a + x * w[j], 0);
    const val = predNorm * std + mean;
    const margin = 1.96 * sigmaE * Math.sqrt(1 + 0.07 * h);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }

  return { forecast, upper, lower, residuals };
}

// 8. Additive Damped Holt-Winters Triple Exponential Smoothing (Level + Trend + Seasonality + phi)
function runHoltWintersEts(
  series: number[],
  seasonalPeriod: number,
  horizonSteps: number,
  alpha = 0.35,
  beta = 0.12,
  gamma = 0.25,
  phi = 0.96,
): { forecast: number[]; upper: number[]; lower: number[]; residuals: number[] } {
  const m = Math.max(2, Math.min(seasonalPeriod, Math.floor(series.length / 2)));
  const a = Math.min(0.95, Math.max(0.02, alpha));
  const b = Math.min(0.95, Math.max(0.0, beta));
  const g = Math.min(0.95, Math.max(0.02, gamma));
  const dPhi = Math.min(1.0, Math.max(0.5, phi));

  let level = series.slice(0, m).reduce((acc, v) => acc + v, 0) / m;
  let trend =
    series.length >= 2 * m
      ? (series.slice(m, 2 * m).reduce((acc, v) => acc + v, 0) / m - level) / m
      : ((series[series.length - 1] ?? level) - (series[0] ?? level)) / Math.max(1, series.length - 1);
  const seasonals = series.slice(0, m).map((v) => v - level);

  const residuals: number[] = [];
  for (let t = m; t < series.length; t++) {
    const sPrev = seasonals[t % m];
    const fitted = level + dPhi * trend + sPrev;
    residuals.push(series[t] - fitted);
    const nextLevel = a * (series[t] - sPrev) + (1 - a) * (level + dPhi * trend);
    const nextTrend = b * (nextLevel - level) + (1 - b) * dPhi * trend;
    const nextSeas = g * (series[t] - nextLevel) + (1 - g) * sPrev;
    level = nextLevel;
    trend = nextTrend;
    seasonals[t % m] = nextSeas;
  }

  const sigmaE = Math.max(meanAndStd(residuals).std, meanAndStd(series).std * 0.03);
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];

  let phiSum = 0;
  for (let h = 1; h <= horizonSteps; h++) {
    phiSum += Math.pow(dPhi, h);
    const sTerm = seasonals[(series.length + h - 1) % m] ?? 0;
    const val = level + phiSum * trend + sTerm;
    const margin = 1.96 * sigmaE * Math.sqrt(1 + 0.09 * (h - 1));
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }
  return { forecast, upper, lower, residuals };
}

// 9. Assimakopoulos Theta Decomposition Model (Theta=0 OLS drift + configurable Theta SES)
function runThetaForecaster(
  series: number[],
  horizonSteps: number,
  alpha = 0.3,
  theta = 2.0,
): { forecast: number[]; upper: number[]; lower: number[]; residuals: number[] } {
  const n = series.length;
  const meanT = (n - 1) / 2;
  const { mean: meanY, std } = meanAndStd(series);
  let num = 0;
  let den = 1e-8;
  for (let t = 0; t < n; t++) {
    num += (t - meanT) * (series[t] - meanY);
    den += (t - meanT) ** 2;
  }
  const slope0 = num / den;
  const intercept0 = meanY - slope0 * meanT;
  const th = Math.max(0.5, Math.min(4.0, theta));

  const thetaLine = series.map((y, t) => th * y + (1 - th) * (intercept0 + slope0 * t));
  const a = Math.min(0.95, Math.max(0.05, alpha));
  let sesLevel = thetaLine[0] ?? 0;
  const residuals: number[] = [];
  for (let t = 1; t < n; t++) {
    const fitted = (1 - 1 / th) * (intercept0 + slope0 * t) + (1 / th) * sesLevel;
    residuals.push(series[t] - fitted);
    sesLevel = a * thetaLine[t] + (1 - a) * sesLevel;
  }

  const sigmaE = Math.max(meanAndStd(residuals).std, std * 0.03);
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  for (let h = 0; h < horizonSteps; h++) {
    const drift = intercept0 + slope0 * (n + h);
    const val = (1 - 1 / th) * drift + (1 / th) * sesLevel;
    const margin = 1.96 * sigmaE * Math.sqrt(1 + 0.08 * h);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }
  return { forecast, upper, lower, residuals };
}

// 10. SARIMA-Fourier Ridge (Seasonal Lag + AR(p) + MA(1) residual feedback + Fourier Harmonics)
function runSarimaxRidge(
  series: number[],
  seasonalPeriod: number,
  horizonSteps: number,
  arOrder = 3,
  maOrder = 1,
  harmonics = 2,
  ridgeLambda = 0.25,
): { forecast: number[]; upper: number[]; lower: number[]; residuals: number[] } {
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);
  const sLag = Math.max(2, Math.min(seasonalPeriod, Math.floor(norm.length / 2)));
  const maxAr = Math.max(1, Math.min(12, Math.round(arOrder)));
  const arLags = Array.from({ length: maxAr }, (_, i) => i + 1).filter((k) => k < norm.length);
  const kHarm = Math.max(1, Math.min(6, Math.round(harmonics)));
  const lam = Math.max(0.01, Math.min(5.0, ridgeLambda));

  const buildRow = (buf: number[], t: number): number[] => {
    const row = [1];
    for (const k of arLags) row.push(buf[buf.length - k] ?? 0);
    row.push(buf[buf.length - sLag] ?? 0);
    for (let h = 1; h <= kHarm; h++) {
      const phase = (2 * Math.PI * h * t) / Math.max(2, seasonalPeriod);
      row.push(Math.sin(phase), Math.cos(phase));
    }
    return row;
  };

  const start = Math.min(norm.length - 2, Math.max(sLag, arLags.length + 1));
  const X: number[][] = [];
  const y: number[] = [];
  for (let t = start; t < norm.length; t++) {
    X.push(buildRow(norm.slice(0, t), t));
    y.push(norm[t]);
  }
  const w = X.length >= 3 ? solveRidge(X, y, lam) : new Array(arLags.length + 2 + kHarm * 2).fill(0.1);
  const resNorm = X.map((r, i) => y[i] - r.reduce((acc, x, j) => acc + x * (w[j] || 0), 0));
  const residuals = resNorm.map((e) => e * std);
  let theta1 = 0;
  if (maOrder >= 1 && resNorm.length > 2) {
    let mn = 0;
    let md = 1e-8;
    for (let i = 1; i < resNorm.length; i++) {
      mn += resNorm[i] * resNorm[i - 1];
      md += resNorm[i - 1] * resNorm[i - 1];
    }
    theta1 = Math.max(-0.55, Math.min(0.55, mn / md));
  }
  const lastErr = resNorm[resNorm.length - 1] || 0;
  const sigmaE = Math.max(meanAndStd(residuals).std, std * 0.03);

  const buf = [...norm];
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  for (let h = 0; h < horizonSteps; h++) {
    const feat = buildRow(buf, norm.length + h);
    let predNorm = feat.reduce((acc, x, j) => acc + x * (w[j] || 0), 0);
    if (h === 0 && maOrder >= 1) predNorm += theta1 * lastErr;
    predNorm = Math.max(-4.5, Math.min(4.5, predNorm));
    buf.push(predNorm);
    const val = predNorm * std + mean;
    const margin = 1.96 * sigmaE * Math.sqrt(1 + 0.08 * h);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }
  return { forecast, upper, lower, residuals };
}

// 11. KNN Delay-Embedding Analog Trajectory Forecaster (zero modulo wrap + real LOO residuals)
function runKnnPatternForecast(
  series: number[],
  horizonSteps: number,
  neighborsK = 4,
  embedLenParam = 6,
  metric = 'euclidean',
  horizonMode = 'clamped',
): { forecast: number[]; upper: number[]; lower: number[]; residuals: number[] } {
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);
  const embedLen = Math.max(2, Math.min(embedLenParam, Math.floor(norm.length / 3)));
  const kNum = Math.max(1, Math.min(20, Math.round(neighborsK)));

  const distFn = (a: number[], bStart: number): number => {
    let acc = 0;
    for (let j = 0; j < embedLen; j++) {
      const diff = a[j] - norm[bStart + j];
      acc += metric === 'manhattan' ? Math.abs(diff) : diff * diff;
    }
    return metric === 'manhattan' ? acc : Math.sqrt(acc);
  };

  // True historical leave-one-out 1-step residuals for honest uncertainty calibration
  const residuals: number[] = [];
  for (let t = embedLen + 2; t < norm.length - 1; t++) {
    const qHist = norm.slice(t - embedLen, t);
    const cands: Array<{ dist: number; nextVal: number }> = [];
    for (let i = embedLen; i < t - 1; i++) {
      cands.push({ dist: distFn(qHist, i - embedLen), nextVal: norm[i] });
    }
    cands.sort((a, b) => a.dist - b.dist);
    const tk = cands.slice(0, Math.min(kNum, cands.length));
    if (tk.length > 0) {
      const ws = tk.map((c) => 1 / Math.max(0.05, c.dist));
      const wSum = ws.reduce((a, b) => a + b, 0) || 1;
      const pred = tk.reduce((acc, c, idx) => acc + (ws[idx] / wSum) * c.nextVal, 0);
      residuals.push((norm[t] - pred) * std);
    }
  }
  const sigmaE = Math.max(meanAndStd(residuals).std, std * 0.05);

  const query = norm.slice(-embedLen);
  const candidates: Array<{ dist: number; idx: number }> = [];
  for (let i = embedLen; i < norm.length - 1; i++) {
    candidates.push({ dist: distFn(query, i - embedLen), idx: i });
  }
  candidates.sort((a, b) => a.dist - b.dist);
  const topK = candidates.slice(0, Math.min(kNum, candidates.length));

  const weights = topK.map((c) => 1 / Math.max(0.05, c.dist));
  const wSum = weights.reduce((a, b) => a + b, 0) || 1;

  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  const anchor = norm[norm.length - 1] ?? 0;
  for (let h = 0; h < horizonSteps; h++) {
    let predNorm = 0;
    let activeWeight = 0;
    if (topK.length > 0) {
      for (let k = 0; k < topK.length; k++) {
        const targetIdx = topK[k].idx + h;
        if (targetIdx < norm.length) {
          predNorm += (weights[k] / wSum) * norm[targetIdx];
          activeWeight += weights[k] / wSum;
        } else if (horizonMode === 'clamped') {
          predNorm += (weights[k] / wSum) * norm[norm.length - 1];
          activeWeight += weights[k] / wSum;
        }
      }
      if (activeWeight > 1e-6 && activeWeight < 0.999) {
        predNorm /= activeWeight;
      } else if (activeWeight <= 1e-6) {
        predNorm = anchor;
      }
    } else {
      predNorm = anchor;
    }
    const val = predNorm * std + mean;
    const margin = 1.96 * sigmaE * Math.sqrt(1 + 0.09 * h);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }
  return { forecast, upper, lower, residuals };
}

// Real ELM, Epsilon-SVR, and Pinball Quantile GBDT are imported from ./realModels.ts


export function fitRidgeAutoregressive(
  series: number[],
  seasonalPeriod: number,
  horizonSteps: number,
  modelType: string,
): TrainedModelWeights {
  const n = series.length;
  const { mean, std } = meanAndStd(series);
  const seasonalProfile = computeSeasonalProfile(series, seasonalPeriod);
  const deseasonalized = series.map((v, i) =>
    seasonalProfile.length ? v - seasonalProfile[i % seasonalProfile.length] : v,
  );

  const lagCount = Math.max(2, Math.min(12, Math.floor(n / 4)));
  const rows: number[][] = [];
  const targets: number[] = [];

  for (let t = lagCount; t < deseasonalized.length; t++) {
    const feat: number[] = [1];
    for (let k = 1; k <= lagCount; k++) {
      feat.push((deseasonalized[t - k] - mean) / std);
    }
    const phase = (2 * Math.PI * t) / Math.max(2, seasonalPeriod);
    feat.push(Math.sin(phase), Math.cos(phase));
    rows.push(feat);
    targets.push((deseasonalized[t] - mean) / std);
  }

  const weights =
    rows.length >= lagCount + 3
      ? solveRidge(rows, targets, 0.35)
      : [0, 0.72, 0.18, ...new Array(Math.max(0, lagCount - 2)).fill(0), 0.05, 0.05];

  const residuals = rows.map((r, i) => {
    const predNorm = r.reduce((acc, x, j) => acc + x * (weights[j] || 0), 0);
    return (targets[i] - predNorm) * std;
  });
  const residualStd = Math.max(meanAndStd(residuals).std, std * 0.02);

  const maxAbsW = Math.max(1e-6, ...weights.map((w) => Math.abs(w)));
  const quantScale = maxAbsW / 127;
  const quantizedInt8 = weights.map((w) =>
    Math.max(-127, Math.min(127, Math.round(w / quantScale))),
  );

  return {
    version: '1.0',
    modelType,
    lagCount,
    weights,
    seasonalPeriod,
    seasonalProfile,
    mean,
    std,
    residualStd,
    horizonSteps,
    quantizedInt8,
    quantScale,
    quantZeroPoint: 0,
  };
}

export function predictWithWeights(
  series: number[],
  model: TrainedModelWeights,
  horizonSteps: number,
): { forecast: number[]; upper: number[]; lower: number[] } {
  const { lagCount, weights, seasonalProfile, mean, std, residualStd } = model;
  const buf = series.map((v, i) => {
    const s = seasonalProfile.length ? seasonalProfile[i % seasonalProfile.length] : 0;
    return (v - s - mean) / std;
  });

  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  const baseIndex = series.length;

  for (let h = 0; h < horizonSteps; h++) {
    const t = baseIndex + h;
    const feat: number[] = [1];
    for (let k = 1; k <= lagCount; k++) {
      const idx = buf.length - k;
      feat.push(idx >= 0 ? buf[idx] : 0);
    }
    const phase = (2 * Math.PI * t) / Math.max(2, model.seasonalPeriod);
    feat.push(Math.sin(phase), Math.cos(phase));

    let nextNorm = feat.reduce((acc, x, j) => acc + x * (weights[j] || 0), 0);
    nextNorm = Math.max(-4.5, Math.min(4.5, nextNorm));
    buf.push(nextNorm);

    const seasonalTerm = seasonalProfile.length
      ? seasonalProfile[t % seasonalProfile.length]
      : 0;
    const value = Number((nextNorm * std + mean + seasonalTerm).toFixed(4));
    const margin = 1.96 * residualStd * Math.sqrt(1 + 0.08 * h);

    forecast.push(value);
    upper.push(Number((value + margin).toFixed(4)));
    lower.push(Number((value - margin).toFixed(4)));
  }

  return { forecast, upper, lower };
}

// =========================================================================
// ANOMALY & DRIFT DETECTION MATHEMATICS (6 REAL STATISTICAL DETECTORS)
// =========================================================================

function computeModifiedZAndCusum(
  series: number[],
  zThreshold = 3.5,
  cusumK = 0.5,
  cusumH = 4.5,
): { anomalies: AnomalyPoint[]; cusumMax: number; maxModifiedZ: number } {
  if (series.length < 4) return { anomalies: [], cusumMax: 0, maxModifiedZ: 0 };
  const sorted = [...series].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const absDevs = series.map((x) => Math.abs(x - median)).sort((a, b) => a - b);
  const mad = Math.max(absDevs[Math.floor(absDevs.length / 2)], 1e-6);

  const { mean, std } = meanAndStd(series);
  let sPos = 0;
  let sNeg = 0;
  let cusumMax = 0;
  let maxModifiedZ = 0;
  const anomalies: AnomalyPoint[] = [];

  for (let i = 0; i < series.length; i++) {
    const modZ = Math.abs((0.6745 * (series[i] - median)) / mad);
    if (modZ > maxModifiedZ) maxModifiedZ = modZ;

    const z = (series[i] - mean) / std;
    sPos = Math.max(0, sPos + z - cusumK);
    sNeg = Math.max(0, sNeg - z - cusumK);
    const curCusum = Math.max(sPos, sNeg);
    if (curCusum > cusumMax) cusumMax = curCusum;

    const isMad = modZ > zThreshold;
    const isCusum = curCusum > cusumH;
    if (isMad || isCusum) {
      anomalies.push({
        index: i,
        value: series[i],
        score: Number(Math.max(modZ, curCusum).toFixed(2)),
        detector: isMad ? 'Modified Z-Score (MAD)' : 'Two-Sided CUSUM',
        reason: isMad
          ? `|M_i| = ${modZ.toFixed(2)} > ${zThreshold} (MAD=${mad.toFixed(3)})`
          : `CUSUM S = ${curCusum.toFixed(2)} > h=${cusumH}`,
      });
      // Reset Two-Sided CUSUM accumulators after signaling a level shift (Page's FIR reset)
      if (isCusum) {
        sPos = 0;
        sNeg = 0;
      }
    }
  }
  return {
    anomalies,
    cusumMax: Number(cusumMax.toFixed(2)),
    maxModifiedZ: Number(maxModifiedZ.toFixed(2)),
  };
}

function computeEwmaControlChart(
  series: number[],
  lambda = 0.25,
  L = 2.8,
): { anomalies: AnomalyPoint[]; ewmaAlerts: number } {
  if (series.length < 4) return { anomalies: [], ewmaAlerts: 0 };
  const { mean, std } = meanAndStd(series);
  let zPrev = mean;
  const anomalies: AnomalyPoint[] = [];

  for (let t = 0; t < series.length; t++) {
    const zt = lambda * series[t] + (1 - lambda) * zPrev;
    zPrev = zt;
    const factor = Math.sqrt((lambda / (2 - lambda)) * (1 - Math.pow(1 - lambda, 2 * (t + 1))));
    const ucl = mean + L * std * factor;
    const lcl = mean - L * std * factor;

    if (zt > ucl || zt < lcl) {
      const dev = Math.abs(zt - mean) / Math.max(std * factor, 1e-6);
      anomalies.push({
        index: t,
        value: series[t],
        score: Number(dev.toFixed(2)),
        detector: 'EWMA Control Chart',
        reason: `EWMA Z=${zt.toFixed(2)} outside [${lcl.toFixed(2)}, ${ucl.toFixed(2)}]`,
      });
    }
  }
  return { anomalies, ewmaAlerts: anomalies.length };
}

function computePageHinkley(
  series: number[],
  delta = 0.05,
  thresholdLambda = 4.0,
): { anomalies: AnomalyPoint[]; maxStatistic: number } {
  if (series.length < 4) return { anomalies: [], maxStatistic: 0 };
  const { std } = meanAndStd(series);
  const deltaScaled = delta * std;
  const lambdaScaled = thresholdLambda * std;

  let runMean = 0;
  let mPos = 0;
  let mMin = 0;
  let mNeg = 0;
  let mMax = 0;
  let maxStat = 0;
  const anomalies: AnomalyPoint[] = [];

  for (let t = 0; t < series.length; t++) {
    runMean = (runMean * t + series[t]) / (t + 1);
    mPos += series[t] - runMean - deltaScaled;
    if (mPos < mMin) mMin = mPos;
    mNeg += runMean - series[t] - deltaScaled;
    if (mNeg < mMax) mMax = mNeg;
    const phStat = Math.max(mPos - mMin, mNeg - mMax);
    const normStat = phStat / Math.max(std, 1e-6);
    if (normStat > maxStat) maxStat = normStat;

    if (phStat > lambdaScaled && t >= 3) {
      anomalies.push({
        index: t,
        value: series[t],
        score: Number(normStat.toFixed(2)),
        detector: 'Page-Hinkley Drift',
        reason: `PH stat ${(phStat / std).toFixed(2)}σ > λ=${thresholdLambda}`,
      });
      mPos = 0;
      mMin = 0;
      mNeg = 0;
      mMax = 0;
    }
  }
  return { anomalies, maxStatistic: Number(maxStat.toFixed(2)) };
}

function computeRollingZScore(
  series: number[],
  window = 12,
  zLimit = 2.8,
): { anomalies: AnomalyPoint[]; maxZ: number } {
  if (series.length < 4) return { anomalies: [], maxZ: 0 };
  const w = Math.max(4, window);
  let maxZ = 0;
  const anomalies: AnomalyPoint[] = [];

  for (let i = 3; i < series.length; i++) {
    const slice = series.slice(Math.max(0, i - w), i);
    const { mean, std } = meanAndStd(slice);
    const z = Math.abs((series[i] - mean) / std);
    if (z > maxZ) maxZ = z;
    if (z > zLimit) {
      anomalies.push({
        index: i,
        value: series[i],
        score: Number(z.toFixed(2)),
        detector: 'Rolling Z-Score',
        reason: `Local |Z| = ${z.toFixed(2)} > ${zLimit} (w=${slice.length})`,
      });
    }
  }
  return { anomalies, maxZ: Number(maxZ.toFixed(2)) };
}

function computeTukeyIqrFence(
  series: number[],
  kFactor = 1.5,
): { anomalies: AnomalyPoint[]; iqr: number } {
  if (series.length < 4) return { anomalies: [], iqr: 0 };
  const sorted = [...series].sort((a, b) => a - b);
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = Math.max(q3 - q1, 1e-6);
  const lo = q1 - kFactor * iqr;
  const hi = q3 + kFactor * iqr;

  const anomalies: AnomalyPoint[] = [];
  for (let i = 0; i < series.length; i++) {
    const v = series[i];
    if (v < lo || v > hi) {
      const dist = v > hi ? (v - hi) / iqr : (lo - v) / iqr;
      anomalies.push({
        index: i,
        value: v,
        score: Number(dist.toFixed(2)),
        detector: 'Tukey IQR Fence',
        reason: `Value ${v.toFixed(2)} outside [${lo.toFixed(2)}, ${hi.toFixed(2)}]`,
      });
    }
  }
  return { anomalies, iqr: Number(iqr.toFixed(3)) };
}

function computeThresholdBreaches(
  series: number[],
  minVal: number,
  maxVal: number,
  maxDelta: number,
): { anomalies: AnomalyPoint[]; breaches: number } {
  const anomalies: AnomalyPoint[] = [];
  for (let i = 0; i < series.length; i++) {
    const v = series[i];
    const delta = i > 0 ? Math.abs(v - series[i - 1]) : 0;
    if (v < minVal || v > maxVal) {
      anomalies.push({
        index: i,
        value: v,
        score: Number(Math.abs(v > maxVal ? v - maxVal : minVal - v).toFixed(2)),
        detector: 'Physical Range Guard',
        reason: `Value ${v.toFixed(2)} outside [${minVal}, ${maxVal}]`,
      });
    } else if (i > 0 && delta > maxDelta) {
      anomalies.push({
        index: i,
        value: v,
        score: Number(delta.toFixed(2)),
        detector: 'Slew-Rate Spike',
        reason: `|Δy| = ${delta.toFixed(2)} > ${maxDelta}`,
      });
    }
  }
  return { anomalies, breaches: anomalies.length };
}

// =========================================================================
// REVERSIBLE PREPROCESSING INVERSION
// =========================================================================

function invertTransforms(
  values: number[],
  packet: NodeExecutionPacket,
): number[] {
  let out = [...values];
  for (let k = packet.transforms.length - 1; k >= 0; k--) {
    const tr = packet.transforms[k];
    switch (tr.kind) {
      case 'minmax':
        out = out.map((v) => v * tr.span + tr.min);
        break;
      case 'zscore':
        out = out.map((v) => v * tr.std + tr.mean);
        break;
      case 'robust_iqr':
        out = out.map((v) => v * tr.iqr + tr.median);
        break;
      case 'seasonal':
        if (tr.profile.length > 0) {
          out = out.map((v, h) => v + tr.profile[(tr.baseLen + h) % tr.profile.length]);
        }
        break;
      case 'linear_trend':
        out = out.map((v, h) => v + tr.intercept + tr.slope * (tr.baseLen + h));
        break;
      case 'dc':
        out = out.map((v) => v + tr.mean);
        break;
      case 'diff1': {
        let lvl = tr.lastLevel;
        out = out.map((v) => {
          lvl += v;
          return lvl;
        });
        break;
      }
      case 'diff2': {
        let delta = tr.prevDelta;
        let lvl = tr.lastLevel;
        const damp = Number.isFinite(tr.damping) ? tr.damping : 0.9;
        out = out.map((v) => {
          delta = damp * delta + v;
          lvl += delta;
          return lvl;
        });
        break;
      }
      case 'log1p':
        out = out.map((v) => Math.expm1(Math.max(-10, Math.min(18, v))) + tr.shift);
        break;
      case 'boxcox':
        out = out.map((v) =>
          Math.abs(tr.lambda) < 1e-6
            ? Math.exp(Math.max(-10, Math.min(18, v))) + tr.shift
            : Math.pow(Math.max(1e-4, tr.lambda * v + 1), 1 / tr.lambda) + tr.shift,
        );
        break;
    }
  }
  return out.map((v) => Number(v.toFixed(4)));
}

function invertBoundsDelta(
  forecastPhysical: number[],
  forecastTransformed: number[],
  boundTransformed: number[],
  packet: NodeExecutionPacket,
): number[] {
  // Use exact inverse transformation pipeline so log1p/boxcox/minmax/zscore/robust_iqr bounds stay physically consistent
  const hasNonLinear = packet.transforms.some((t) => t.kind === 'log1p' || t.kind === 'boxcox');
  if (hasNonLinear) {
    return invertTransforms(boundTransformed, packet);
  }
  let linearScale = 1;
  let diffBoost = false;
  for (const tr of packet.transforms) {
    if (tr.kind === 'minmax') linearScale *= tr.span;
    if (tr.kind === 'zscore') linearScale *= tr.std;
    if (tr.kind === 'robust_iqr') linearScale *= tr.iqr;
    if (tr.kind === 'diff1' || tr.kind === 'diff2') diffBoost = true;
  }
  return forecastPhysical.map((fp, i) => {
    const delta = (boundTransformed[i] ?? forecastTransformed[i]) - forecastTransformed[i];
    const mult = diffBoost ? linearScale * Math.sqrt(i + 1) : linearScale;
    return Number((fp + delta * mult).toFixed(4));
  });
}

// =========================================================================
// ALL 28 REAL DSP & FEATURE PREPROCESSING BLOCKS
// =========================================================================

function applyDspBlock(
  blockType: string,
  packet: NodeExecutionPacket,
  params: Record<string, unknown>,
): NodeExecutionPacket {
  const series = packet.series;
  if (series.length === 0) return { ...packet };

  switch (blockType) {
    case 'sliding_window': {
      const size = Math.max(8, Number(params['windowSize'] || 168));
      const hop = Math.max(1, Math.min(size, Math.round(Number(params['hopSize'] || 1))));
      // Align trailing window end to the hop boundary when hop > 1 and series exceeds window
      const excess = series.length > size ? (series.length - size) % hop : 0;
      const endIdx = series.length - excess;
      const startIdx = Math.max(0, endIdx - size);
      return {
        ...packet,
        series: series.slice(startIdx, endIdx),
        rawSeries: packet.rawSeries.slice(startIdx, endIdx),
      };
    }
    case 'dc_offset_removal': {
      const mean = series.reduce((a, b) => a + b, 0) / series.length;
      return {
        ...packet,
        series: series.map((v) => Number((v - mean).toFixed(4))),
        transforms: [...packet.transforms, { kind: 'dc', mean }],
      };
    }
    case 'linear_detrend': {
      const n = series.length;
      const meanT = (n - 1) / 2;
      const meanY = series.reduce((a, b) => a + b, 0) / n;
      let num = 0;
      let den = 1e-8;
      for (let t = 0; t < n; t++) {
        num += (t - meanT) * (series[t] - meanY);
        den += (t - meanT) ** 2;
      }
      const slope = num / den;
      const intercept = meanY - slope * meanT;
      return {
        ...packet,
        series: series.map((v, t) => Number((v - (intercept + slope * t)).toFixed(4))),
        transforms: [...packet.transforms, { kind: 'linear_trend', intercept, slope, baseLen: n }],
      };
    }
    case 'seasonal_detrend': {
      const period = Math.max(2, Number(params['period'] || 24));
      const profile = computeSeasonalProfile(series, period);
      if (profile.length === 0) return { ...packet, seasonalPeriod: period };
      return {
        ...packet,
        series: series.map((v, i) => Number((v - profile[i % profile.length]).toFixed(4))),
        seasonalPeriod: period,
        transforms: [
          ...packet.transforms,
          { kind: 'seasonal', profile, period, baseLen: series.length },
        ],
      };
    }
    case 'first_difference': {
      const order = Math.max(1, Math.min(2, Math.round(Number(params['order'] ?? 1))));
      if (order === 2 && series.length >= 3) {
        const lastLevel = series[series.length - 1];
        const prevDelta = series[series.length - 1] - series[series.length - 2];
        const out: number[] = [];
        for (let i = 2; i < series.length; i++) {
          out.push(Number((series[i] - 2 * series[i - 1] + series[i - 2]).toFixed(4)));
        }
        return {
          ...packet,
          series: out,
          transforms: [...packet.transforms, { kind: 'diff2', lastLevel, prevDelta, damping: 0.9 }],
        };
      }
      if (series.length < 2) return { ...packet };
      const lastLevel = series[series.length - 1];
      const out = series.slice(1).map((v, i) => Number((v - series[i]).toFixed(4)));
      return {
        ...packet,
        series: out,
        transforms: [...packet.transforms, { kind: 'diff1', lastLevel }],
      };
    }
    case 'second_difference': {
      if (series.length < 3) return { ...packet };
      const damping = Math.max(0.5, Math.min(1.0, Number(params['damping'] ?? 0.9)));
      const lastLevel = series[series.length - 1];
      const prevDelta = series[series.length - 1] - series[series.length - 2];
      const out: number[] = [];
      for (let i = 2; i < series.length; i++) {
        out.push(Number((series[i] - 2 * series[i - 1] + series[i - 2]).toFixed(4)));
      }
      return {
        ...packet,
        series: out,
        transforms: [...packet.transforms, { kind: 'diff2', lastLevel, prevDelta, damping }],
      };
    }
    case 'moving_average_fir': {
      const taps = Math.max(2, Math.min(31, Number(params['taps'] || 5)));
      const out = series.map((_, i) => {
        const slice = series.slice(Math.max(0, i - taps + 1), i + 1);
        return Number((slice.reduce((a, b) => a + b, 0) / slice.length).toFixed(4));
      });
      return { ...packet, series: out };
    }
    case 'ema_lowpass': {
      const alpha = Math.min(0.99, Math.max(0.02, Number(params['alpha'] || 0.3)));
      let y = series[0];
      const out = series.map((x) => {
        y = alpha * x + (1 - alpha) * y;
        return Number(y.toFixed(4));
      });
      return { ...packet, series: out };
    }
    case 'butterworth_lowpass': {
      const fc = Math.min(0.45, Math.max(0.02, Number(params['cutoffNorm'] || 0.22)));
      const K = Math.tan(Math.PI * fc);
      const norm = 1 / (1 + Math.SQRT2 * K + K * K);
      const b0 = K * K * norm;
      const b1 = 2 * b0;
      const b2 = b0;
      const a1 = 2 * (K * K - 1) * norm;
      const a2 = (1 - Math.SQRT2 * K + K * K) * norm;
      let x1 = series[0];
      let x2 = series[0];
      let y1 = series[0];
      let y2 = series[0];
      const out = series.map((x0) => {
        const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = x0;
        y2 = y1;
        y1 = y0;
        return Number(y0.toFixed(4));
      });
      return { ...packet, series: out };
    }
    case 'highpass_diff_filter': {
      const alpha = Math.min(0.99, Math.max(0.05, Number(params['alpha'] || 0.85)));
      const dcLevel = series.reduce((a, b) => a + b, 0) / series.length;
      const out = [0];
      for (let i = 1; i < series.length; i++) {
        out.push(Number((alpha * (out[i - 1] + series[i] - series[i - 1])).toFixed(4)));
      }
      return {
        ...packet,
        series: out,
        transforms: [...packet.transforms, { kind: 'dc', mean: dcLevel }],
      };
    }
    case 'bandpass_biquad': {
      const f0 = Math.min(0.45, Math.max(0.02, Number(params['centerNorm'] || 0.15)));
      const Q = Math.max(0.3, Number(params['qFactor'] || 2.0));
      const dcLevel = series.reduce((a, b) => a + b, 0) / series.length;
      const w0 = 2 * Math.PI * f0;
      const alpha = Math.sin(w0) / (2 * Q);
      const a0 = 1 + alpha;
      const b0 = alpha / a0;
      const b2 = -alpha / a0;
      const a1 = (-2 * Math.cos(w0)) / a0;
      const a2 = (1 - alpha) / a0;
      let x1 = series[0];
      let x2 = series[0];
      let y1 = 0;
      let y2 = 0;
      const out = series.map((x0) => {
        const y0 = b0 * x0 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = x0;
        y2 = y1;
        y1 = y0;
        return Number(y0.toFixed(4));
      });
      return {
        ...packet,
        series: out,
        transforms: [...packet.transforms, { kind: 'dc', mean: dcLevel }],
      };
    }
    case 'notch_biquad': {
      const f0 = Math.min(0.45, Math.max(0.02, Number(params['freqNorm'] || 0.25)));
      const Q = Math.max(0.5, Number(params['qFactor'] || 4.0));
      const w0 = 2 * Math.PI * f0;
      const alpha = Math.sin(w0) / (2 * Q);
      const a0 = 1 + alpha;
      const b0 = 1 / a0;
      const b1 = (-2 * Math.cos(w0)) / a0;
      const b2 = 1 / a0;
      const a1 = b1;
      const a2 = (1 - alpha) / a0;
      let x1 = series[0];
      let x2 = series[0];
      let y1 = series[0];
      let y2 = series[0];
      const out = series.map((x0) => {
        const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = x0;
        y2 = y1;
        y1 = y0;
        return Number(y0.toFixed(4));
      });
      return { ...packet, series: out };
    }
    case 'savitzky_golay': {
      const frameLen = Number(params['frameLen'] ?? 5);
      const polyOrder = Number(params['polyOrder'] ?? 2);
      const coeffs = computeSavitzkyGolayWeights(frameLen, polyOrder);
      const half = Math.floor(coeffs.length / 2);
      if (series.length < coeffs.length) return { ...packet };
      const out = series.map((v, i) => {
        if (i < half || i >= series.length - half) return v;
        let sum = 0;
        for (let k = -half; k <= half; k++) sum += coeffs[k + half] * series[i + k];
        return Number(sum.toFixed(4));
      });
      return { ...packet, series: out };
    }
    case 'gaussian_filter': {
      const sigma = Math.max(0.4, Number(params['sigma'] || 1.2));
      const radius = Math.min(6, Math.ceil(sigma * 2));
      const kernel: number[] = [];
      let kSum = 0;
      for (let x = -radius; x <= radius; x++) {
        const g = Math.exp(-(x * x) / (2 * sigma * sigma));
        kernel.push(g);
        kSum += g;
      }
      const normK = kernel.map((k) => k / kSum);
      const out = series.map((_, i) => {
        let acc = 0;
        for (let k = -radius; k <= radius; k++) {
          const idx = Math.max(0, Math.min(series.length - 1, i + k));
          acc += series[idx] * normK[k + radius];
        }
        return Number(acc.toFixed(4));
      });
      return { ...packet, series: out };
    }
    case 'median_filter': {
      const win = Math.max(3, Number(params['kernelSize'] || 5));
      const half = Math.floor(win / 2);
      const out = series.map((_, i) => {
        const slice = series
          .slice(Math.max(0, i - half), Math.min(series.length, i + half + 1))
          .sort((a, b) => a - b);
        return slice[Math.floor(slice.length / 2)];
      });
      return { ...packet, series: out };
    }
    case 'hampel_despiker': {
      const halfW = Math.max(1, Math.min(10, Number(params['halfWindow'] || 3)));
      const nSigma = Math.max(1.0, Number(params['nSigma'] || 3.0));
      const out = series.map((v, i) => {
        const slice = series.slice(Math.max(0, i - halfW), Math.min(series.length, i + halfW + 1));
        const sorted = [...slice].sort((a, b) => a - b);
        const med = sorted[Math.floor(sorted.length / 2)];
        const absDevs = slice.map((x) => Math.abs(x - med)).sort((a, b) => a - b);
        const sigma = Math.max(1.4826 * absDevs[Math.floor(absDevs.length / 2)], 1e-6);
        return Math.abs(v - med) > nSigma * sigma ? med : v;
      });
      return { ...packet, series: out };
    }
    case 'kalman_1d': {
      const Q = Math.max(1e-5, Number(params['processNoiseQ'] || 0.05));
      const R = Math.max(1e-5, Number(params['measurementNoiseR'] || 0.25));
      let xEst = series[0];
      let P = 1.0;
      const out = series.map((z) => {
        const Ppred = P + Q;
        const K = Ppred / (Ppred + R);
        xEst = xEst + K * (z - xEst);
        P = (1 - K) * Ppred;
        return Number(xEst.toFixed(4));
      });
      return { ...packet, series: out };
    }
    case 'anti_alias_decimator': {
      const factor = Math.max(2, Number(params['factor'] || 2));
      const smoothed = applyDspBlock('moving_average_fir', packet, { taps: factor * 2 });
      return {
        ...smoothed,
        series: smoothed.series.filter((_, i) => i % factor === 0),
        rawSeries: smoothed.rawSeries.filter((_, i) => i % factor === 0),
      };
    }
    case 'signal_resampler': {
      const factor = Math.max(2, Math.min(4, Number(params['factor'] || 2)));
      const maxSamples = Math.max(64, Math.min(1024, Math.round(Number(params['maxSamples'] || 512))));
      if (series.length < 2) return { ...packet };
      const out: number[] = [];
      for (let i = 0; i < series.length - 1; i++) {
        out.push(series[i]);
        for (let f = 1; f < factor; f++) {
          const interp = series[i] + ((series[i + 1] - series[i]) * f) / factor;
          out.push(Number(interp.toFixed(4)));
        }
      }
      out.push(series[series.length - 1]);
      return { ...packet, series: out.slice(-maxSamples) };
    }
    case 'minmax_scaler': {
      const min = Math.min(...series);
      const max = Math.max(...series);
      const span = Math.max(max - min, 1e-6);
      return {
        ...packet,
        series: series.map((v) => Number(((v - min) / span).toFixed(4))),
        transforms: [...packet.transforms, { kind: 'minmax', min, span }],
      };
    }
    case 'zscore_scaler': {
      const { mean, std } = meanAndStd(series);
      return {
        ...packet,
        series: series.map((v) => Number(((v - mean) / std).toFixed(4))),
        transforms: [...packet.transforms, { kind: 'zscore', mean, std }],
      };
    }
    case 'robust_iqr_scaler': {
      const sorted = [...series].sort((a, b) => a - b);
      const qLow = Number(params['quantileLow'] ?? 0.25);
      const qHigh = Number(params['quantileHigh'] ?? 0.75);
      const median = quantileSorted(sorted, 0.5);
      const rawIqr = quantileSorted(sorted, qHigh) - quantileSorted(sorted, qLow);
      const fallbackScale = meanAndStd(series).std;
      const iqr = rawIqr > 1e-4 ? rawIqr : fallbackScale > 1e-4 ? fallbackScale : 1;
      return {
        ...packet,
        series: series.map((v) => Number(((v - median) / iqr).toFixed(4))),
        transforms: [...packet.transforms, { kind: 'robust_iqr', median, iqr }],
      };
    }
    case 'log1p_transform': {
      const floor = Math.max(0.1, Number(params['offsetFloor'] || 1.0));
      const minVal = Math.min(...series);
      const shift = minVal < floor ? minVal - floor : 0;
      return {
        ...packet,
        series: series.map((v) => Number(Math.log1p(Math.max(0, v - shift)).toFixed(4))),
        transforms: [...packet.transforms, { kind: 'log1p', shift }],
      };
    }
    case 'boxcox_transform': {
      const lam = Number(params['lambda'] ?? 0.5);
      const minVal = Math.min(...series);
      const shift = minVal <= 0.1 ? minVal - 1.0 : 0;
      const out = series.map((v) => {
        const x = Math.max(1e-4, v - shift);
        const y = Math.abs(lam) < 1e-6 ? Math.log(x) : (Math.pow(x, lam) - 1) / lam;
        return Number(y.toFixed(4));
      });
      return {
        ...packet,
        series: out,
        transforms: [...packet.transforms, { kind: 'boxcox', lambda: lam, shift }],
      };
    }
    case 'winsorize_clipper': {
      const loP = Math.max(0, Math.min(0.4, Number(params['lowerPct'] ?? 0.05)));
      const hiP = Math.max(0.6, Math.min(1.0, Number(params['upperPct'] ?? 0.95)));
      const sorted = [...series].sort((a, b) => a - b);
      const lo = quantileSorted(sorted, loP);
      const hi = quantileSorted(sorted, hiP);
      return {
        ...packet,
        series: series.map((v) => Number(Math.max(lo, Math.min(hi, v)).toFixed(4))),
      };
    }
    case 'ewma_volatility': {
      const lam = Math.min(0.9, Math.max(0.05, Number(params['lambda'] || 0.2)));
      const { mean, std } = meanAndStd(series);
      let varPrev = std * std;
      const out = series.map((x) => {
        varPrev = lam * (x - mean) ** 2 + (1 - lam) * varPrev;
        return Number(Math.sqrt(Math.max(0, varPrev)).toFixed(4));
      });
      return { ...packet, series: out };
    }
    case 'fft_band_energy': {
      const W = Math.max(8, Math.min(32, Number(params['fftWindow'] || 16)));
      const minB = Math.max(1, Number(params['minBin'] || 1));
      const maxB = Math.min(Math.floor(W / 2), Number(params['maxBin'] || 5));
      const out = series.map((_, idx) => {
        const start = Math.max(0, idx - W + 1);
        const seg = series.slice(start, idx + 1);
        const nSeg = seg.length;
        const mSeg = seg.reduce((a, b) => a + b, 0) / nSeg;
        let energy = 0;
        for (let k = minB; k <= Math.min(maxB, Math.floor(nSeg / 2)); k++) {
          let re = 0;
          let im = 0;
          for (let n = 0; n < nSeg; n++) {
            const ang = (2 * Math.PI * k * n) / nSeg;
            const centered = seg[n] - mSeg;
            re += centered * Math.cos(ang);
            im -= centered * Math.sin(ang);
          }
          energy += (re * re + im * im) / nSeg;
        }
        return Number(Math.sqrt(energy).toFixed(4));
      });
      return { ...packet, series: out };
    }
    case 'autocorrelation_lag': {
      const maxLag = Math.max(2, Math.min(10, Number(params['maxLag'] || 6)));
      const { mean } = meanAndStd(series);
      let den = 1e-8;
      for (const v of series) den += (v - mean) ** 2;
      const weights: number[] = [];
      for (let lag = 1; lag <= maxLag; lag++) {
        let num = 0;
        for (let t = lag; t < series.length; t++) {
          num += (series[t] - mean) * (series[t - lag] - mean);
        }
        weights.push(Math.max(0, num / den));
      }
      const wSum = weights.reduce((a, b) => a + b, 0) || 1;
      const normW = weights.map((w) => w / wSum);
      const out = series.map((v, t) => {
        if (t < maxLag) return v;
        let acc = 0;
        for (let lag = 1; lag <= maxLag; lag++) acc += normW[lag - 1] * series[t - lag];
        return Number(acc.toFixed(4));
      });
      return { ...packet, series: out };
    }
    default:
      return { ...packet };
  }
}

function mergeParentPackets(packets: NodeExecutionPacket[]): NodeExecutionPacket {
  const connected = packets.filter((p) => p.connected);
  if (connected.length === 0) {
    return {
      connected: false,
      rawSeries: [],
      series: [],
      seasonalPeriod: 24,
      transforms: [],
      forecast: [],
      upper: [],
      lower: [],
      residuals: [],
      parentForecasts: [],
      anomalies: [],
      cusumMax: 0,
      maxModifiedZ: 0,
      ewmaAlerts: 0,
      thresholdBreaches: 0,
      detectorNotes: [],
      modelType: 'lstm_forecast',
    };
  }

  const primary = connected[connected.length - 1];
  const richestTransform =
    connected.find((p) => p.transforms.length > 0) || primary;
  const withForecast = connected.find((p) => p.forecast.length > 0) || primary;
  const withBounds =
    connected.find((p) => p.upper.length > 0 && p.lower.length > 0) || primary;

  // Respect the narrowest window length across connected upstream preprocessing branches
  const nonEmptyLengths = connected.map((p) => p.series.length).filter((len) => len > 0);
  const minEffectiveLen = nonEmptyLengths.length > 0 ? Math.min(...nonEmptyLengths) : 0;
  const baseSeries =
    richestTransform.series.length > 0 ? richestTransform.series : primary.series;
  const mergedSeries =
    minEffectiveLen > 0 && baseSeries.length > minEffectiveLen
      ? baseSeries.slice(-minEffectiveLen)
      : baseSeries;
  const mergedRaw =
    minEffectiveLen > 0 && primary.rawSeries.length > minEffectiveLen
      ? primary.rawSeries.slice(-minEffectiveLen)
      : primary.rawSeries;

  const mergedAnomalies = connected.flatMap((p) => p.anomalies);
  const dedupAnomalies = Array.from(
    new Map(mergedAnomalies.map((a) => [`${a.index}:${a.detector}`, a])).values(),
  ).sort((a, b) => a.index - b.index);

  const parentForecasts: ForecastCandidate[] = [];
  for (const p of connected) {
    if (p.parentForecasts.length > 0) {
      parentForecasts.push(...p.parentForecasts);
    } else if (p.forecast.length > 0) {
      parentForecasts.push({
        modelType: p.modelType,
        forecast: p.forecast,
        upper: p.upper,
        lower: p.lower,
        residuals: p.residuals,
      });
    }
  }

  return {
    connected: true,
    rawSeries: mergedRaw,
    series: mergedSeries,
    seasonalPeriod: richestTransform.seasonalPeriod,
    transforms: richestTransform.transforms,
    forecast: withForecast.forecast,
    upper: withBounds.upper,
    lower: withBounds.lower,
    residuals: withForecast.residuals.length ? withForecast.residuals : primary.residuals,
    parentForecasts,
    anomalies: dedupAnomalies,
    cusumMax: Math.max(...connected.map((p) => p.cusumMax)),
    maxModifiedZ: Math.max(...connected.map((p) => p.maxModifiedZ)),
    ewmaAlerts: connected.reduce((a, p) => a + p.ewmaAlerts, 0),
    thresholdBreaches: connected.reduce((a, p) => a + p.thresholdBreaches, 0),
    detectorNotes: Array.from(new Set(connected.flatMap((p) => p.detectorNotes))),
    modelType: withForecast.modelType,
  };
}

function topologicalSort(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
): { sorted: PipelineNode[]; hasCycle: boolean } {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (nodeMap.has(e.source) && nodeMap.has(e.target)) {
      adj.get(e.source)!.push(e.target);
      inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const sorted: PipelineNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const node = nodeMap.get(id);
    if (node) sorted.push(node);
    for (const nextId of adj.get(id) || []) {
      const nextDeg = (inDegree.get(nextId) || 0) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) queue.push(nextId);
    }
  }
  let hasCycle = false;
  if (sorted.length < nodes.length) {
    hasCycle = true;
    const seen = new Set(sorted.map((n) => n.id));
    for (const n of nodes) if (!seen.has(n.id)) sorted.push(n);
  }
  return { sorted, hasCycle };
}

function dispatchForecastModel(
  blockType: string,
  series: number[],
  seasonalPeriod: number,
  horizonSteps: number,
  params: Record<string, unknown>,
  trainedWeights?: TrainedModelWeights | null,
): {
  forecast: number[];
  upper: number[];
  lower: number[];
  residuals: number[];
  trainedRecurrent?: TrainedRecurrentWeights;
} {
  switch (blockType) {
    case 'auto_arima':
      return runAutoArima(
        series,
        horizonSteps,
        Number(params['maxP'] ?? 8),
        Number(params['diffOrder'] ?? -1),
        Number(params['maOrder'] ?? 1),
        Number(params['ridgeLambda'] ?? 0.05),
      );
    case 'prophet_forecast':
      return runProphetFourier(
        series,
        seasonalPeriod,
        horizonSteps,
        Number(params['changepoints'] ?? 6),
        Number(params['harmonics'] ?? 3),
        Number(params['changepointPriorScale'] ?? 0.45),
      );
    case 'lstm_forecast': {
      if (trainedWeights?.arch === 'lstm' && trainedWeights.recurrent && params['useCachedWeights'] === true) {
        const pred = predictWithRecurrentWeights(series, trainedWeights.recurrent, horizonSteps);
        return { ...pred, residuals: [], trainedRecurrent: trainedWeights.recurrent };
      }
      return runTrainedLstmOrGru(series, horizonSteps, 'lstm', seasonalPeriod, {
        hiddenSize: Number(params['hiddenSize'] ?? 6),
        seqLen: Number(params['seqLen'] ?? 10),
        learningRate: Number(params['learningRate'] ?? 0.015),
        epochs: Number(params['epochs'] ?? 24),
        clipGrad: Number(params['clipGrad'] ?? 3.0),
        weightDecay: Number(params['weightDecay'] ?? 0.0005),
        damping: Number(params['damping'] ?? 0.03),
        seed: Number(params['seed'] ?? 42),
      });
    }
    case 'gru_forecast': {
      if (trainedWeights?.arch === 'gru' && trainedWeights.recurrent && params['useCachedWeights'] === true) {
        const pred = predictWithRecurrentWeights(series, trainedWeights.recurrent, horizonSteps);
        return { ...pred, residuals: [], trainedRecurrent: trainedWeights.recurrent };
      }
      return runTrainedLstmOrGru(series, horizonSteps, 'gru', seasonalPeriod, {
        hiddenSize: Number(params['hiddenSize'] ?? 6),
        seqLen: Number(params['seqLen'] ?? 10),
        learningRate: Number(params['learningRate'] ?? 0.015),
        epochs: Number(params['epochs'] ?? 24),
        clipGrad: Number(params['clipGrad'] ?? 3.0),
        weightDecay: Number(params['weightDecay'] ?? 0.0005),
        damping: Number(params['damping'] ?? 0.03),
        seed: Number(params['seed'] ?? 52),
      });
    }
    case 'patchtst_transformer':
      return runRealPatchTst(series, horizonSteps, {
        patchLen: Number(params['patchLen'] ?? 6),
        stride: Number(params['stride'] ?? 3),
        dModel: Number(params['dModel'] ?? 4),
        learningRate: Number(params['learningRate'] ?? 0.015),
        epochs: Number(params['epochs'] ?? 22),
        seed: Number(params['seed'] ?? 77),
      });
    case 'temporal_cnn':
      return runRealTemporalCnn(series, horizonSteps, {
        dilation: Number(params['dilation'] ?? 2),
        kernelSize: Number(params['kernelSize'] ?? 3),
        filters: Number(params['filters'] ?? 4),
        learningRate: Number(params['learningRate'] ?? 0.02),
        epochs: Number(params['epochs'] ?? 28),
        seed: Number(params['seed'] ?? 31),
      });
    case 'deepar_predictor':
      return runRealDeepAr(series, horizonSteps, seasonalPeriod, {
        hiddenSize: Number(params['hiddenSize'] ?? 4),
        seqLen: Number(params['seqLen'] ?? 8),
        learningRate: Number(params['learningRate'] ?? 0.015),
        epochs: Number(params['epochs'] ?? 20),
        seed: Number(params['seed'] ?? 108),
      });
    case 'holt_winters_ets':
      return runHoltWintersEts(
        series,
        seasonalPeriod,
        horizonSteps,
        Number(params['alpha'] ?? 0.35),
        Number(params['beta'] ?? 0.12),
        Number(params['gamma'] ?? 0.25),
        Number(params['phi'] ?? 0.96),
      );
    case 'theta_forecaster':
      return runThetaForecaster(
        series,
        horizonSteps,
        Number(params['alpha'] ?? 0.3),
        Number(params['theta'] ?? 2.0),
      );
    case 'sarimax_ridge':
      return runSarimaxRidge(
        series,
        Number(params['seasonalLag'] ?? seasonalPeriod),
        horizonSteps,
        Number(params['arOrder'] ?? 3),
        Number(params['maOrder'] ?? 1),
        Number(params['harmonics'] ?? 2),
        Number(params['ridgeLambda'] ?? 0.25),
      );
    case 'knn_pattern_forecast':
      return runKnnPatternForecast(
        series,
        horizonSteps,
        Number(params['neighborsK'] ?? 4),
        Number(params['embedLen'] ?? 6),
        String(params['metric'] ?? 'euclidean'),
        String(params['horizonMode'] ?? 'clamped'),
      );
    case 'elm_neural_net':
      return runRealElm(series, horizonSteps, {
        hiddenUnits: Number(params['hiddenUnits'] ?? 12),
        lagOrder: Number(params['lagOrder'] ?? 6),
        ridgeLambda: Number(params['ridgeLambda'] ?? 0.5),
        seed: Number(params['seed'] ?? 1337),
        activation: String(params['activation'] ?? 'tanh'),
      });
    case 'svr_rbf_kernel':
      return runRealEpsilonSvr(series, horizonSteps, {
        gamma: Number(params['gamma'] ?? 0.25),
        cPenalty: Number(params['cPenalty'] ?? 2.0),
        epsilon: Number(params['epsilon'] ?? 0.05),
        maxSupportVectors: Number(params['maxSupportVectors'] ?? 48),
        lagOrder: Number(params['lagOrder'] ?? 5),
      });
    case 'quantile_gradient_boost':
      return runRealQuantileGradientBoost(series, horizonSteps, {
        nEstimators: Number(params['nEstimators'] ?? 12),
        learningRate: Number(params['learningRate'] ?? 0.25),
        maxDepth: Number(params['maxDepth'] ?? 2),
        quantile: Number(params['quantile'] ?? 0.5),
        lagOrder: Number(params['lagOrder'] ?? 6),
      });
    default: {
      const weights =
        trainedWeights || fitRidgeAutoregressive(series, seasonalPeriod, horizonSteps, blockType);
      const pred = predictWithWeights(series, weights, horizonSteps);
      return { ...pred, residuals: [] };
    }
  }
}

export function executePipelineGraph(params: {
  projectId: number;
  projectName: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  inputSeries: number[];
  perSourceSeries?: Record<number, number[]>;
  trainedWeights?: TrainedModelWeights | null;
  horizonSteps?: number;
  skipBacktest?: boolean;
}): ForecastExecutionResult {
  const t0 = performance.now();
  const diagnostics: string[] = [];
  const cleanInput = params.inputSeries.filter((v) => Number.isFinite(v));
  if (cleanInput.length < params.inputSeries.length) {
    diagnostics.push(
      `Sanitized ${params.inputSeries.length - cleanInput.length} non-finite sample(s) from input stream`,
    );
  }
  const { sorted, hasCycle } = topologicalSort(params.nodes, params.edges);
  if (hasCycle) {
    diagnostics.push('Cycle detected in pipeline graph — broke feedback loop automatically');
  }
  const horizonSteps = Math.max(
    4,
    Math.min(
      168,
      params.horizonSteps ||
        Number(
          sorted.find((n) => n.data?.category === 'forecasting')?.data?.params?.horizonSteps || 24,
        ),
    ),
  );

  const nodePackets = new Map<string, NodeExecutionPacket>();
  const nodeWaveforms: ForecastExecutionResult['nodeWaveforms'] = {};
  const incomingMap = new Map<string, string[]>();
  for (const e of params.edges) {
    const arr = incomingMap.get(e.target) || [];
    arr.push(e.source);
    incomingMap.set(e.target, arr);
  }

  let finalRaw = [...cleanInput];
  let finalProcessed = [...cleanInput];
  let finalForecast: number[] = [];
  let finalUpper: number[] = [];
  let finalLower: number[] = [];
  let finalModelType = 'lstm_forecast';
  let finalSeasonalPeriod = 24;
  let allAnomalies: AnomalyPoint[] = [];
  let cusumMax = 0;
  let maxModifiedZ = 0;
  let ewmaAlerts = 0;
  let thresholdBreaches = 0;
  const detectorNotes: string[] = [];

  for (const node of sorted) {
    const cat = node.data?.category;
    const blockType = node.data?.blockType || '';
    const blockParams = node.data?.params || {};

    if (cat === 'sources') {
      const dsId = node.data?.dataSourceId;
      const srcSeries =
        !params.skipBacktest && dsId && params.perSourceSeries?.[dsId]?.length
          ? params.perSourceSeries[dsId].filter((v) => Number.isFinite(v))
          : cleanInput;

      const pkt: NodeExecutionPacket = {
        connected: srcSeries.length > 0,
        rawSeries: [...srcSeries],
        series: [...srcSeries],
        seasonalPeriod: 24,
        transforms: [],
        forecast: [],
        upper: [],
        lower: [],
        residuals: [],
        parentForecasts: [],
        anomalies: [],
        cusumMax: 0,
        maxModifiedZ: 0,
        ewmaAlerts: 0,
        thresholdBreaches: 0,
        detectorNotes: [],
        modelType: finalModelType,
      };
      nodePackets.set(node.id, pkt);
      nodeWaveforms[node.id] = {
        waveform: srcSeries.slice(-36),
        statusText: srcSeries.length ? `${srcSeries.length} samples` : 'Awaiting source data',
      };
      if (srcSeries.length > 0) finalRaw = [...srcSeries];
      continue;
    }

    const parentIds = incomingMap.get(node.id) || [];
    const parentPackets = parentIds
      .map((pid) => nodePackets.get(pid))
      .filter((p): p is NodeExecutionPacket => Boolean(p));
    const merged = mergeParentPackets(parentPackets);

    if (!merged.connected || merged.series.length === 0) {
      nodePackets.set(node.id, merged);
      nodeWaveforms[node.id] = {
        waveform: [],
        statusText: parentIds.length === 0 ? 'Unconnected input' : 'Awaiting upstream data',
      };
      continue;
    }

    if (cat === 'preprocessing') {
      const outPkt = applyDspBlock(blockType, merged, blockParams);
      nodePackets.set(node.id, outPkt);
      nodeWaveforms[node.id] = {
        waveform: outPkt.series.slice(-36),
        statusText: `${outPkt.series.length} pts (${blockType.replace(/_/g, ' ')})`,
      };
      finalProcessed = outPkt.series;
      finalSeasonalPeriod = outPkt.seasonalPeriod;
    } else if (cat === 'forecasting') {
      if (blockType === 'confidence_estimator') {
        const base = merged.series.length >= 6 ? merged.series : merged.rawSeries;
        const predTransformed =
          merged.forecast.length > 0
            ? { forecast: merged.forecast, upper: merged.upper, lower: merged.lower, residuals: merged.residuals }
            : dispatchForecastModel(
                merged.modelType,
                base,
                merged.seasonalPeriod,
                horizonSteps,
                blockParams,
                params.trainedWeights,
              );

        const confLevel = Math.min(0.99, Math.max(0.8, Number(blockParams['confidenceLevel'] || 0.95)));
        const method = String(blockParams['method'] || 'gaussian');
        const zCrit = confLevel >= 0.99 ? 2.576 : confLevel >= 0.95 ? 1.96 : 1.645;
        const absResSorted = predTransformed.residuals.map((r) => Math.abs(r)).sort((a, b) => a - b);
        const resStd = Math.max(meanAndStd(predTransformed.residuals).std, meanAndStd(base).std * 0.14);
        const halfWidthBase =
          method === 'conformal' && absResSorted.length >= 4
            ? quantileSorted(absResSorted, confLevel)
            : zCrit * resStd;
        const fcPhys =
          merged.forecast.length > 0
            ? merged.forecast
            : invertTransforms(predTransformed.forecast, merged);

        let scaleFactor = 1;
        for (const tr of merged.transforms) {
          if (tr.kind === 'minmax') scaleFactor *= tr.span;
          if (tr.kind === 'zscore') scaleFactor *= tr.std;
          if (tr.kind === 'robust_iqr') scaleFactor *= tr.iqr;
        }
        const upperPhys = fcPhys.map((v, h) =>
          Number((v + halfWidthBase * scaleFactor * Math.sqrt(1 + 0.18 * h)).toFixed(4)),
        );
        const lowerPhys = fcPhys.map((v, h) =>
          Number((v - halfWidthBase * scaleFactor * Math.sqrt(1 + 0.18 * h)).toFixed(4)),
        );

        const outPkt: NodeExecutionPacket = {
          ...merged,
          forecast: fcPhys,
          upper: upperPhys,
          lower: lowerPhys,
        };
        nodePackets.set(node.id, outPkt);
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-20),
          forecastOverlay: fcPhys.slice(0, 14),
          upperBound: upperPhys.slice(0, 14),
          lowerBound: lowerPhys.slice(0, 14),
          statusText: `${Math.round(confLevel * 100)}% ${method === 'conformal' ? 'Conformal' : 'Gaussian'} CI`,
        };
        finalForecast = fcPhys;
        finalUpper = upperPhys;
        finalLower = lowerPhys;
      } else if (blockType === 'ensemble_blender') {
        const cands = merged.parentForecasts;
        if (cands.length === 0) {
          const fallback = dispatchForecastModel(
            merged.modelType,
            merged.series,
            merged.seasonalPeriod,
            horizonSteps,
            blockParams,
          );
          const fcPhys = invertTransforms(fallback.forecast, merged);
          const upPhys = invertBoundsDelta(fcPhys, fallback.forecast, fallback.upper, merged);
          const loPhys = invertBoundsDelta(fcPhys, fallback.forecast, fallback.lower, merged);
          nodePackets.set(node.id, {
            ...merged,
            forecast: fcPhys,
            upper: upPhys,
            lower: loPhys,
            residuals: fallback.residuals,
          });
          nodeWaveforms[node.id] = {
            waveform: merged.rawSeries.slice(-20),
            forecastOverlay: fcPhys.slice(0, 14),
            upperBound: upPhys.slice(0, 14),
            lowerBound: loPhys.slice(0, 14),
            statusText: 'Ensemble (1 model)',
          };
          finalForecast = fcPhys;
          finalUpper = upPhys;
          finalLower = loPhys;
        } else {
          const blendMode = String(blockParams['mode'] || 'inverse_rmse');
          const minWeight = Math.max(0, Math.min(0.5, Number(blockParams['minWeight'] ?? 0.05)));
          const rawWeights = cands.map((c) => {
            if (blendMode === 'equal') return 1;
            const rmse = c.residuals.length
              ? Math.sqrt(c.residuals.reduce((a, r) => a + r * r, 0) / c.residuals.length)
              : 1;
            return 1 / Math.max(0.01, rmse);
          });
          const rawSum = rawWeights.reduce((a, b) => a + b, 0) || 1;
          const clampedW = rawWeights.map((w) => Math.max(minWeight, w / rawSum));
          const wSum = clampedW.reduce((a, b) => a + b, 0) || 1;
          const stepCount = Math.min(...cands.map((c) => c.forecast.length));
          const fcBlend: number[] = [];
          const upBlend: number[] = [];
          const loBlend: number[] = [];
          for (let h = 0; h < stepCount; h++) {
            let fAcc = 0;
            let uAcc = 0;
            let lAcc = 0;
            for (let c = 0; c < cands.length; c++) {
              const wt = clampedW[c] / wSum;
              fAcc += wt * cands[c].forecast[h];
              uAcc += wt * (cands[c].upper[h] ?? cands[c].forecast[h]);
              lAcc += wt * (cands[c].lower[h] ?? cands[c].forecast[h]);
            }
            fcBlend.push(Number(fAcc.toFixed(4)));
            upBlend.push(Number(uAcc.toFixed(4)));
            loBlend.push(Number(lAcc.toFixed(4)));
          }
          // Align overlapping residual tails instead of zero-padding mismatched lengths
          const minResLen = Math.min(...cands.map((c) => c.residuals.length).filter((l) => l > 0), 0);
          const validResLen =
            cands.every((c) => c.residuals.length > 0) && Number.isFinite(minResLen)
              ? Math.min(...cands.map((c) => c.residuals.length))
              : 0;
          const blendedRes: number[] = [];
          for (let i = 0; i < validResLen; i++) {
            let rAcc = 0;
            for (let c = 0; c < cands.length; c++) {
              const src = cands[c].residuals;
              rAcc += (clampedW[c] / wSum) * src[src.length - validResLen + i];
            }
            blendedRes.push(rAcc);
          }
          nodePackets.set(node.id, {
            ...merged,
            modelType: cands[0].modelType,
            forecast: fcBlend,
            upper: upBlend,
            lower: loBlend,
            residuals: blendedRes,
          });
          nodeWaveforms[node.id] = {
            waveform: merged.rawSeries.slice(-20),
            forecastOverlay: fcBlend.slice(0, 14),
            upperBound: upBlend.slice(0, 14),
            lowerBound: loBlend.slice(0, 14),
            statusText: `Ensemble (${cands.length} models)`,
          };
          finalForecast = fcBlend;
          finalUpper = upBlend;
          finalLower = loBlend;
        }
      } else {
        finalModelType = blockType;
        const predTransformed = dispatchForecastModel(
          blockType,
          merged.series,
          merged.seasonalPeriod,
          horizonSteps,
          blockParams,
          params.trainedWeights,
        );
        const fcPhys = invertTransforms(predTransformed.forecast, merged);
        const upPhys = invertBoundsDelta(fcPhys, predTransformed.forecast, predTransformed.upper, merged);
        const loPhys = invertBoundsDelta(fcPhys, predTransformed.forecast, predTransformed.lower, merged);

        const outPkt: NodeExecutionPacket = {
          ...merged,
          modelType: blockType,
          forecast: fcPhys,
          upper: upPhys,
          lower: loPhys,
          residuals: predTransformed.residuals,
          parentForecasts: [
            ...merged.parentForecasts,
            {
              modelType: blockType,
              forecast: fcPhys,
              upper: upPhys,
              lower: loPhys,
              residuals: predTransformed.residuals,
            },
          ],
        };
        nodePackets.set(node.id, outPkt);
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-20),
          forecastOverlay: fcPhys.slice(0, 14),
          upperBound: upPhys.slice(0, 14),
          lowerBound: loPhys.slice(0, 14),
          statusText: `${blockType.replace(/_/g, ' ')} (+${horizonSteps})`,
        };
        finalForecast = fcPhys;
        finalUpper = upPhys;
        finalLower = loPhys;
      }
    } else {
      // POST-PROCESSING, ANOMALY & EVALUATION BLOCKS
      if (blockType === 'residual_drift_monitor') {
        const targetSeries = merged.residuals.length >= 6 ? merged.residuals : merged.series;
        const zThresh = Number(blockParams['zThreshold'] || 3.5);
        const cusumK = Number(blockParams['cusumK'] || 0.75);
        const cusumH = Number(blockParams['cusumH'] || 5.0);
        const det = computeModifiedZAndCusum(targetSeries, zThresh, cusumK, cusumH);

        const localOffset = Math.max(0, merged.rawSeries.length - targetSeries.length);
        const globalOffset = Math.max(0, finalRaw.length - targetSeries.length);
        const localAnomalies = det.anomalies.map((a) => ({
          ...a,
          index: a.index + localOffset,
          value: merged.rawSeries[a.index + localOffset] ?? a.value,
        }));
        const mappedAnomalies = det.anomalies.map((a) => ({
          ...a,
          index: a.index + globalOffset,
          value: finalRaw[a.index + globalOffset] ?? a.value,
        }));
        cusumMax = Math.max(cusumMax, det.cusumMax);
        maxModifiedZ = Math.max(maxModifiedZ, det.maxModifiedZ);
        allAnomalies = [...allAnomalies, ...mappedAnomalies];
        detectorNotes.push(`MAD Z-Score (max ${det.maxModifiedZ}) + CUSUM (max ${det.cusumMax})`);

        nodePackets.set(node.id, {
          ...merged,
          anomalies: [...merged.anomalies, ...mappedAnomalies],
          cusumMax: det.cusumMax,
          maxModifiedZ: det.maxModifiedZ,
          detectorNotes: [...merged.detectorNotes, 'MAD+CUSUM'],
        });
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-36),
          anomalyIndices: localAnomalies
            .map((a) => a.index - Math.max(0, merged.rawSeries.length - 36))
            .filter((idx) => idx >= 0),
          statusText:
            mappedAnomalies.length > 0
              ? `${mappedAnomalies.length} Drift/Outlier(s)`
              : `Nominal (CUSUM ${det.cusumMax})`,
        };
      } else if (blockType === 'ewma_anomaly_detector') {
        const lambda = Math.min(0.9, Math.max(0.05, Number(blockParams['lambda'] || 0.25)));
        const L = Number(blockParams['sigmaLimit'] || 2.8);
        const det = computeEwmaControlChart(merged.rawSeries, lambda, L);
        const globalOffset = Math.max(0, finalRaw.length - merged.rawSeries.length);
        const mappedAnomalies = det.anomalies.map((a) => ({
          ...a,
          index: a.index + globalOffset,
          value: finalRaw[a.index + globalOffset] ?? a.value,
        }));
        ewmaAlerts += det.ewmaAlerts;
        allAnomalies = [...allAnomalies, ...mappedAnomalies];
        detectorNotes.push(`EWMA (λ=${lambda}, L=${L})`);

        nodePackets.set(node.id, {
          ...merged,
          anomalies: [...merged.anomalies, ...mappedAnomalies],
          ewmaAlerts: det.ewmaAlerts,
          detectorNotes: [...merged.detectorNotes, 'EWMA'],
        });
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-36),
          anomalyIndices: det.anomalies
            .map((a) => a.index - Math.max(0, merged.rawSeries.length - 36))
            .filter((idx) => idx >= 0),
          statusText: det.ewmaAlerts > 0 ? `${det.ewmaAlerts} EWMA Alert(s)` : 'In Control Limits',
        };
      } else if (blockType === 'page_hinkley_drift') {
        const delta = Number(blockParams['delta'] ?? 0.05);
        const lambda = Number(blockParams['thresholdLambda'] ?? 4.0);
        const det = computePageHinkley(merged.rawSeries, delta, lambda);
        const globalOffset = Math.max(0, finalRaw.length - merged.rawSeries.length);
        const mappedAnomalies = det.anomalies.map((a) => ({
          ...a,
          index: a.index + globalOffset,
          value: finalRaw[a.index + globalOffset] ?? a.value,
        }));
        allAnomalies = [...allAnomalies, ...mappedAnomalies];
        detectorNotes.push(`Page-Hinkley (max ${det.maxStatistic}σ)`);
        nodePackets.set(node.id, {
          ...merged,
          anomalies: [...merged.anomalies, ...mappedAnomalies],
        });
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-36),
          anomalyIndices: det.anomalies
            .map((a) => a.index - Math.max(0, merged.rawSeries.length - 36))
            .filter((idx) => idx >= 0),
          statusText:
            det.anomalies.length > 0
              ? `${det.anomalies.length} Change Point(s)`
              : `No Shift (${det.maxStatistic}σ)`,
        };
      } else if (blockType === 'zscore_spike_detector') {
        const win = Number(blockParams['window'] || 12);
        const zLim = Number(blockParams['zLimit'] || 2.8);
        const det = computeRollingZScore(merged.rawSeries, win, zLim);
        const globalOffset = Math.max(0, finalRaw.length - merged.rawSeries.length);
        const mappedAnomalies = det.anomalies.map((a) => ({
          ...a,
          index: a.index + globalOffset,
          value: finalRaw[a.index + globalOffset] ?? a.value,
        }));
        maxModifiedZ = Math.max(maxModifiedZ, det.maxZ);
        allAnomalies = [...allAnomalies, ...mappedAnomalies];
        detectorNotes.push(`Rolling Z-Score (w=${win}, max ${det.maxZ})`);
        nodePackets.set(node.id, {
          ...merged,
          anomalies: [...merged.anomalies, ...mappedAnomalies],
        });
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-36),
          anomalyIndices: det.anomalies
            .map((a) => a.index - Math.max(0, merged.rawSeries.length - 36))
            .filter((idx) => idx >= 0),
          statusText:
            det.anomalies.length > 0 ? `${det.anomalies.length} Z-Spike(s)` : `Z max ${det.maxZ}`,
        };
      } else if (blockType === 'iqr_tukey_fence') {
        const k = Number(blockParams['kFactor'] || 1.5);
        const det = computeTukeyIqrFence(merged.rawSeries, k);
        const globalOffset = Math.max(0, finalRaw.length - merged.rawSeries.length);
        const mappedAnomalies = det.anomalies.map((a) => ({
          ...a,
          index: a.index + globalOffset,
          value: finalRaw[a.index + globalOffset] ?? a.value,
        }));
        allAnomalies = [...allAnomalies, ...mappedAnomalies];
        detectorNotes.push(`Tukey IQR (${k}x, IQR=${det.iqr})`);
        nodePackets.set(node.id, {
          ...merged,
          anomalies: [...merged.anomalies, ...mappedAnomalies],
        });
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-36),
          anomalyIndices: det.anomalies
            .map((a) => a.index - Math.max(0, merged.rawSeries.length - 36))
            .filter((idx) => idx >= 0),
          statusText:
            det.anomalies.length > 0 ? `${det.anomalies.length} IQR Outlier(s)` : `IQR ${det.iqr}`,
        };
      } else if (blockType === 'threshold_alert') {
        const minVal = Number(blockParams['minValue'] ?? -100);
        const maxVal = Number(blockParams['maxValue'] ?? 100);
        const maxDelta = Number(blockParams['maxSlewRate'] ?? 15);
        const det = computeThresholdBreaches(merged.rawSeries, minVal, maxVal, maxDelta);
        const globalOffset = Math.max(0, finalRaw.length - merged.rawSeries.length);
        const mappedAnomalies = det.anomalies.map((a) => ({
          ...a,
          index: a.index + globalOffset,
          value: finalRaw[a.index + globalOffset] ?? a.value,
        }));
        thresholdBreaches += det.breaches;
        allAnomalies = [...allAnomalies, ...mappedAnomalies];
        detectorNotes.push(`Bounds [${minVal}, ${maxVal}] & |Δy|≤${maxDelta}`);

        nodePackets.set(node.id, {
          ...merged,
          anomalies: [...merged.anomalies, ...mappedAnomalies],
          thresholdBreaches: det.breaches,
        });
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-36),
          anomalyIndices: det.anomalies
            .map((a) => a.index - Math.max(0, merged.rawSeries.length - 36))
            .filter((idx) => idx >= 0),
          statusText: det.breaches > 0 ? `${det.breaches} Breach(es)` : 'Within Bounds',
        };
      } else if (blockType === 'conformal_interval_calibrator') {
        const alpha = Math.max(0.01, Math.min(0.2, Number(blockParams['alpha'] || 0.05)));
        const absRes = merged.residuals.map((r) => Math.abs(r)).sort((a, b) => a - b);
        const qWidth =
          absRes.length > 0
            ? quantileSorted(absRes, 1 - alpha)
            : meanAndStd(merged.rawSeries).std * 1.96;
        const fc = merged.forecast;
        const up = fc.map((v, h) => Number((v + qWidth * Math.sqrt(1 + 0.05 * h)).toFixed(4)));
        const lo = fc.map((v, h) => Number((v - qWidth * Math.sqrt(1 + 0.05 * h)).toFixed(4)));
        if (fc.length) {
          finalUpper = up;
          finalLower = lo;
        }
        detectorNotes.push(`Conformal q_${Math.round((1 - alpha) * 100)}=${qWidth.toFixed(2)}`);
        nodePackets.set(node.id, { ...merged, forecast: fc, upper: up, lower: lo });
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-20),
          forecastOverlay: fc.slice(0, 14),
          upperBound: up.slice(0, 14),
          lowerBound: lo.slice(0, 14),
          statusText: fc.length ? `±${qWidth.toFixed(2)} (${Math.round((1 - alpha) * 100)}% CI)` : 'Awaiting forecast',
        };
      } else if (blockType === 'horizon_clipper') {
        const minOut = Number(blockParams['minOutput'] ?? -50);
        const maxOut = Number(blockParams['maxOutput'] ?? 500);
        const clamp = (v: number) => Number(Math.max(minOut, Math.min(maxOut, v)).toFixed(4));
        const fc = merged.forecast.map(clamp);
        const up = merged.upper.map(clamp);
        const lo = merged.lower.map(clamp);
        if (fc.length) {
          finalForecast = fc;
          finalUpper = up;
          finalLower = lo;
        }
        nodePackets.set(node.id, { ...merged, forecast: fc, upper: up, lower: lo });
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-20),
          forecastOverlay: fc.slice(0, 14),
          upperBound: up.slice(0, 14),
          lowerBound: lo.slice(0, 14),
          statusText: fc.length ? `Clamped [${minOut}, ${maxOut}]` : 'Awaiting forecast',
        };
      } else if (blockType === 'forecast_smoother') {
        const alpha = Math.min(0.99, Math.max(0.1, Number(blockParams['alpha'] || 0.65)));
        const rawFc = merged.forecast;
        let prev = merged.rawSeries[merged.rawSeries.length - 1] ?? rawFc[0] ?? 0;
        const fc = rawFc.map((v) => {
          prev = alpha * v + (1 - alpha) * prev;
          return Number(prev.toFixed(4));
        });
        // Keep CI band centered smoothly on the EMA-smoothed trajectory
        const up = merged.upper.map((u, i) => {
          const half = Math.max(0, u - (rawFc[i] ?? fc[i]));
          return Number((fc[i] + half).toFixed(4));
        });
        const lo = merged.lower.map((l, i) => {
          const half = Math.max(0, (rawFc[i] ?? fc[i]) - l);
          return Number((fc[i] - half).toFixed(4));
        });
        if (fc.length) {
          finalForecast = fc;
          finalUpper = up;
          finalLower = lo;
        }
        nodePackets.set(node.id, { ...merged, forecast: fc, upper: up, lower: lo });
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-20),
          forecastOverlay: fc.slice(0, 14),
          upperBound: up.slice(0, 14),
          lowerBound: lo.slice(0, 14),
          statusText: fc.length ? `Smoothed EMA (α=${alpha})` : 'Awaiting forecast',
        };
      } else if (blockType === 'peak_trough_analyzer') {
        const fc = merged.forecast;
        const prominence = Math.max(0, Number(blockParams['prominence'] ?? 0.1));
        const maxFc = fc.length ? Math.max(...fc) : 0;
        const minFc = fc.length ? Math.min(...fc) : 0;
        const swing = maxFc - minFc;
        let peaks = 0;
        let troughs = 0;
        for (let i = 1; i < fc.length - 1; i++) {
          if (fc[i] >= fc[i - 1] && fc[i] >= fc[i + 1]) {
            const leftMin = Math.min(...fc.slice(0, i));
            const rightMin = Math.min(...fc.slice(i + 1));
            if (fc[i] - Math.max(leftMin, rightMin) >= prominence) peaks += 1;
          }
          if (fc[i] <= fc[i - 1] && fc[i] <= fc[i + 1]) {
            const leftMax = Math.max(...fc.slice(0, i));
            const rightMax = Math.max(...fc.slice(i + 1));
            if (Math.min(leftMax, rightMax) - fc[i] >= prominence) troughs += 1;
          }
        }
        if (fc.length) {
          detectorNotes.push(
            `Swing ${swing.toFixed(2)} | ${peaks}P/${troughs}T (prom≥${prominence})`,
          );
        }
        nodePackets.set(node.id, merged);
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-20),
          forecastOverlay: fc.slice(0, 14),
          statusText: fc.length ? `${peaks}P/${troughs}T | Δ ${swing.toFixed(1)}` : 'Awaiting forecast',
        };
      } else if (blockType === 'prediction_metrics_evaluator') {
        const raw = merged.rawSeries;
        const testRatio = Math.max(0.1, Math.min(0.5, Number(blockParams['testRatio'] ?? 0.25)));
        let r2 = 0;
        let bias = 0;
        let hitRate = 0;
        if (!params.skipBacktest && raw.length >= 16) {
          const holdLen = Math.max(4, Math.min(horizonSteps, Math.floor(raw.length * testRatio)));
          const splitIdx = Math.max(8, raw.length - holdLen);
          const trSlice = raw.slice(0, splitIdx);
          const teSlice = raw.slice(splitIdx);
          const predEval = dispatchForecastModel(
            merged.modelType,
            trSlice,
            merged.seasonalPeriod,
            teSlice.length,
            {},
          );
          const { mean: teMean } = meanAndStd(teSlice);
          let sse = 0;
          let sst = 1e-6;
          let biasSum = 0;
          let dirHits = 0;
          for (let i = 0; i < teSlice.length; i++) {
            const act = teSlice[i];
            const pr = predEval.forecast[i] ?? act;
            sse += (act - pr) ** 2;
            sst += (act - teMean) ** 2;
            biasSum += pr - act;
            const prev = i === 0 ? trSlice[trSlice.length - 1] : teSlice[i - 1];
            if ((act - prev) * (pr - prev) >= 0) dirHits += 1;
          }
          r2 = Math.max(-1, Math.min(1, 1 - sse / sst));
          bias = biasSum / teSlice.length;
          hitRate = Math.round((dirHits / teSlice.length) * 100);
          detectorNotes.push(`OOS (${Math.round(testRatio * 100)}%) R²=${r2.toFixed(2)} Bias=${bias.toFixed(2)} Hit=${hitRate}%`);
        } else {
          const res = merged.residuals;
          const { std } = meanAndStd(raw);
          const mseRes = res.length ? res.reduce((a, r) => a + r * r, 0) / res.length : 0;
          r2 = res.length ? Math.max(-1, Math.min(1, 1 - mseRes / Math.max(std * std, 1e-6))) : 0;
          bias = res.length ? res.reduce((a, b) => a + b, 0) / res.length : 0;
        }
        nodePackets.set(node.id, merged);
        nodeWaveforms[node.id] = {
          waveform: raw.slice(-20),
          forecastOverlay: merged.forecast.slice(0, 14),
          statusText: merged.forecast.length ? `R²=${r2.toFixed(2)} | Hit ${hitRate}%` : 'Awaiting forecast',
        };
      } else {
        // Live Forecast Scope: strictly visualize upstream DAG edges (never bypass disconnected edges)
        nodePackets.set(node.id, merged);
        const fc = merged.forecast;
        const up = merged.upper;
        const lo = merged.lower;
        if (fc.length > 0) {
          finalForecast = fc;
          finalUpper = up;
          finalLower = lo;
        }
        nodeWaveforms[node.id] = {
          waveform: merged.rawSeries.slice(-20),
          forecastOverlay: fc.slice(0, 14),
          upperBound: up.slice(0, 14),
          lowerBound: lo.slice(0, 14),
          statusText: fc.length
            ? allAnomalies.length > 0
              ? `Forecast + ${allAnomalies.length} Alert(s)`
              : 'Normal Forecast'
            : 'Connect Forecast model upstream',
        };
      }
    }
  }

  const evalSeries = finalRaw;
  let mae = 0;
  let rmse = 0;
  let mape = 0;
  let withinCiPct = 100;
  const residualErrors: number[] = [];

  if (!params.skipBacktest && evalSeries.length >= 12) {
    const holdoutLen = Math.min(horizonSteps, Math.max(4, Math.floor(evalSeries.length * 0.25)));
    const split = Math.max(8, evalSeries.length - holdoutLen);
    const trainSlice = evalSeries.slice(0, split);
    const testSlice = evalSeries.slice(split);

    const slicedPerSource = params.perSourceSeries
      ? Object.fromEntries(
          Object.entries(params.perSourceSeries).map(([k, arr]) => [
            Number(k),
            arr.slice(0, Math.max(8, Math.floor((arr.length * split) / evalSeries.length))),
          ]),
        )
      : undefined;
    const primaryForecastNode = sorted.find(
      (n) =>
        n.data?.category === 'forecasting' &&
        n.data?.blockType !== 'confidence_estimator' &&
        n.data?.blockType !== 'ensemble_blender',
    );
    const primaryParams = primaryForecastNode?.data?.params || {};

    const pipelineBacktest =
      trainSlice.length >= 8
        ? executePipelineGraph({
            projectId: params.projectId,
            projectName: params.projectName,
            nodes: params.nodes,
            edges: params.edges,
            inputSeries: trainSlice,
            perSourceSeries: slicedPerSource,
            trainedWeights: params.trainedWeights,
            horizonSteps: testSlice.length,
            skipBacktest: true,
          })
        : null;

    const backtestPred =
      pipelineBacktest && pipelineBacktest.forecast.length >= testSlice.length
        ? {
            forecast: pipelineBacktest.forecast,
            upper: pipelineBacktest.confidenceUpper,
            lower: pipelineBacktest.confidenceLower,
          }
        : dispatchForecastModel(
            finalModelType === 'ensemble_blender' ? 'auto_arima' : finalModelType,
            trainSlice,
            finalSeasonalPeriod,
            testSlice.length,
            primaryParams,
            params.trainedWeights,
          );

    let absSum = 0;
    let sqSum = 0;
    let pctSum = 0;
    let inCiCount = 0;
    const evalRange =
      evalSeries.length > 1
        ? Math.max(Math.max(...evalSeries) - Math.min(...evalSeries), 1e-3)
        : 1;
    for (let i = 0; i < testSlice.length; i++) {
      const actual = testSlice[i];
      const pred = backtestPred.forecast[i] ?? actual;
      const err = Math.abs(actual - pred);
      residualErrors.push(actual - pred);
      absSum += err;
      sqSum += err * err;
      const denom = Math.max((Math.abs(actual) + Math.abs(pred)) * 0.5, evalRange * 0.35, 1e-3);
      pctSum += (err / denom) * 100;
      if (
        actual <= (backtestPred.upper[i] ?? Infinity) &&
        actual >= (backtestPred.lower[i] ?? -Infinity)
      ) {
        inCiCount++;
      }
    }
    const m = Math.max(1, testSlice.length);
    mae = Number((absSum / m).toFixed(3));
    rmse = Number(Math.sqrt(sqSum / m).toFixed(3));
    mape = Number((pctSum / m).toFixed(2));
    withinCiPct = Number(((inCiCount / m) * 100).toFixed(1));
  }

  const windowStart = Math.max(0, evalSeries.length - 48);
  const windowAnomalies = Array.from(
    new Map(
      allAnomalies
        .filter((a) => a.index >= windowStart)
        .map((a) => [`${a.index}:${a.detector}`, { ...a, index: a.index - windowStart }]),
    ).values(),
  ).sort((a, b) => a.index - b.index);

  const errorHistogram = buildResidualHistogram(residualErrors);
  const signalRange =
    evalSeries.length > 1
      ? Math.max(Math.max(...evalSeries) - Math.min(...evalSeries), 1e-3)
      : 1;
  const normalizedErr = Math.min(0.45, mae / signalRange);
  const shortTerm = Math.max(50, Math.min(99, Math.round((1 - normalizedErr * 0.4) * 100)));
  const midTerm = Math.max(45, Math.min(97, Math.round((1 - normalizedErr * 0.85) * 100)));
  const longTerm = Math.max(40, Math.min(95, Math.round((1 - normalizedErr * 1.45) * 100)));
  const latencyMs = Number((performance.now() - t0).toFixed(2));

  return {
    projectId: params.projectId,
    projectName: params.projectName,
    timestamp: new Date().toISOString(),
    horizonSteps,
    historical: evalSeries.slice(-48),
    processed: finalProcessed.slice(-48),
    forecast: finalForecast,
    confidenceUpper: finalUpper,
    confidenceLower: finalLower,
    mae,
    rmse,
    mape,
    withinCiPct,
    latencyMs,
    anomalies: windowAnomalies,
    driftSummary: {
      detected: windowAnomalies.length > 0 || cusumMax > 4.5,
      cusumMax,
      maxModifiedZ,
      ewmaAlerts,
      thresholdBreaches,
      methodSummary:
        detectorNotes.length > 0 ? detectorNotes.join(' · ') : 'No anomaly block connected',
    },
    errorHistogram,
    horizonConfidence: { shortTerm, midTerm, longTerm },
    nodeWaveforms,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
  };
}

function buildResidualHistogram(residuals: number[]): Array<{ bin: string; count: number }> {
  if (residuals.length === 0) return [];
  const absMax = Math.max(0.05, ...residuals.map((r) => Math.abs(r)));
  const binCount = 9;
  const step = (2 * absMax) / binCount;
  const bins = Array.from({ length: binCount }, (_, idx) => {
    const center = -absMax + (idx + 0.5) * step;
    return { bin: center.toFixed(2), count: 0 };
  });

  for (const r of residuals) {
    const rawIdx = Math.floor((r + absMax) / step);
    const idx = Math.max(0, Math.min(binCount - 1, rawIdx));
    bins[idx].count += 1;
  }
  return bins;
}

export function trainPipelineModel(params: {
  series: number[];
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  version: string;
  horizonSteps?: number;
}): {
  weights: TrainedModelWeights;
  mae: number;
  rmse: number;
  mape: number;
  accuracyPct: number;
} {
  if (params.series.length < 12) {
    throw new Error(
      'Training requires at least 12 real numeric samples from an uploaded CSV dataset, MQTT stream, Web Serial port, or HTTP ingest endpoint.',
    );
  }

  const seasonalNode = params.nodes.find((n) => n.data?.blockType === 'seasonal_detrend');
  const seasonalPeriod = Math.max(2, Number(seasonalNode?.data?.params?.['period'] || 24));
  const forecastNode = params.nodes.find(
    (n) =>
      n.data?.category === 'forecasting' &&
      n.data?.blockType !== 'confidence_estimator' &&
      n.data?.blockType !== 'ensemble_blender',
  );
  const modelType = forecastNode?.data?.blockType || 'lstm_forecast';
  const horizonSteps = Math.max(
    4,
    Math.min(168, params.horizonSteps || Number(forecastNode?.data?.params?.['horizonSteps'] || 24)),
  );

  const execPreview = executePipelineGraph({
    projectId: 0,
    projectName: 'training',
    nodes: params.nodes,
    edges: params.edges,
    inputSeries: params.series,
    horizonSteps,
  });

  const mae = execPreview.mae;
  const rmse = execPreview.rmse;
  const mape = execPreview.mape;
  const accuracyPct = Number(Math.max(0, Math.min(99.9, 100 - mape)).toFixed(1));

  const finalWeights = fitRidgeAutoregressive(
    params.series,
    seasonalPeriod,
    horizonSteps,
    modelType,
  );
  finalWeights.version = params.version;
  finalWeights.arch = 'ridge_ar';

  // Persist real BPTT-trained LSTM/GRU weights when pipeline selects recurrent architecture
  if (modelType === 'lstm_forecast' || modelType === 'gru_forecast') {
    const fParams = forecastNode?.data?.params || {};
    const recOut = runTrainedLstmOrGru(
      params.series,
      horizonSteps,
      modelType === 'lstm_forecast' ? 'lstm' : 'gru',
      seasonalPeriod,
      {
        hiddenSize: Number(fParams['hiddenSize'] ?? 6),
        seqLen: Number(fParams['seqLen'] ?? 10),
        learningRate: Number(fParams['learningRate'] ?? 0.015),
        epochs: Number(fParams['epochs'] ?? 32),
        clipGrad: Number(fParams['clipGrad'] ?? 3.0),
        weightDecay: Number(fParams['weightDecay'] ?? 0.0005),
        damping: Number(fParams['damping'] ?? 0.03),
        seed: Number(fParams['seed'] ?? 42),
      },
    );
    if (recOut.trainedRecurrent) {
      finalWeights.arch = modelType === 'lstm_forecast' ? 'lstm' : 'gru';
      finalWeights.recurrent = recOut.trainedRecurrent;
      finalWeights.residualStd = recOut.trainedRecurrent.residualStd;
    }
  }

  return { weights: finalWeights, mae, rmse, mape, accuracyPct };
}
