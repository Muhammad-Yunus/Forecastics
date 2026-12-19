// Real, trainable mathematical forecasting engines and DSP solvers.
// Zero hardcoded dummy weights — recurrent gates, attention projections,
// convolution kernels, dual SVR alphas, and quantile trees all train from data.

export interface ForecastOutput {
  forecast: number[];
  upper: number[];
  lower: number[];
  residuals: number[];
  trainedRecurrent?: TrainedRecurrentWeights;
}

export interface TrainedRecurrentWeights {
  arch: 'lstm' | 'gru';
  seqLen: number;
  inputDim: number;
  hiddenSize: number;
  // Row-major: gates * hiddenSize * inputDim
  // LSTM gate order: [i, f, g, o]; GRU gate order: [z, r, n]
  Wx: number[];
  // Row-major: gates * hiddenSize * hiddenSize
  Wh: number[];
  // Length: gates * hiddenSize
  b: number[];
  // Output readout: hiddenSize + 2 (delta1, delta2) -> 1
  Wout: number[];
  bout: number;
  mean: number;
  std: number;
  residualStd: number;
  seasonalPeriod: number;
  damping: number;
  epochsTrained: number;
  finalLoss: number;
}

export function meanAndStd(arr: number[]): { mean: number; std: number } {
  if (arr.length === 0) return { mean: 0, std: 1 };
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const variance = arr.reduce((acc, v) => acc + (v - mean) ** 2, 0) / arr.length;
  return { mean, std: Math.max(Math.sqrt(variance), 1e-6) };
}

export function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function sigmoid(x: number): number {
  if (x > 20) return 1;
  if (x < -20) return 0;
  return 1 / (1 + Math.exp(-x));
}

export function relu(x: number): number {
  return x > 0 ? x : 0;
}

// Deterministic Mulberry32 PRNG for reproducible weight initialization & ELM projections
export function createSeededRng(seed: number): () => number {
  let state = (seed | 0) >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randNormal(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = A.length;
  if (n === 0) return [];
  const aug = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(aug[row][col]) > Math.abs(aug[maxRow][col])) maxRow = row;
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

export function solveRidge(X: number[][], y: number[], lambda = 0.25): number[] {
  if (X.length === 0) return [];
  const dim = X[0].length;
  const XtX: number[][] = Array.from({ length: dim }, () => new Array<number>(dim).fill(0));
  const Xty: number[] = new Array<number>(dim).fill(0);
  for (let i = 0; i < X.length; i++) {
    const r = X[i];
    for (let a = 0; a < dim; a++) {
      Xty[a] += r[a] * y[i];
      for (let b = 0; b < dim; b++) XtX[a][b] += r[a] * r[b];
    }
  }
  for (let d = 0; d < dim; d++) XtX[d][d] += lambda;
  return solveLinearSystem(XtX, Xty);
}

// Exact Savitzky-Golay filter weights for arbitrary odd frame length & polynomial order
export function computeSavitzkyGolayWeights(frameLenRaw: number, polyOrderRaw: number): number[] {
  let frameLen = Math.max(5, Math.min(15, Math.round(frameLenRaw)));
  if (frameLen % 2 === 0) frameLen += 1;
  const polyOrder = Math.max(1, Math.min(Math.min(4, frameLen - 2), Math.round(polyOrderRaw)));
  const half = Math.floor(frameLen / 2);
  const cols = polyOrder + 1;

  // Build Vandermonde matrix V (frameLen x cols)
  const V: number[][] = [];
  for (let i = -half; i <= half; i++) {
    const row: number[] = [];
    for (let p = 0; p < cols; p++) row.push(Math.pow(i, p));
    V.push(row);
  }

  // Compute (V^T V) and solve (V^T V) c = e_0 (for 0th derivative / smoothing at center)
  const VtV: number[][] = Array.from({ length: cols }, () => new Array<number>(cols).fill(0));
  for (let r = 0; r < cols; r++) {
    for (let c = 0; c < cols; c++) {
      let s = 0;
      for (let k = 0; k < frameLen; k++) s += V[k][r] * V[k][c];
      VtV[r][c] = s;
    }
  }
  const e0 = new Array<number>(cols).fill(0);
  e0[0] = 1;
  const alpha = solveLinearSystem(VtV, e0);

  // w_k = sum_p alpha_p * k^p
  const weights: number[] = [];
  for (let k = 0; k < frameLen; k++) {
    let w = 0;
    for (let p = 0; p < cols; p++) w += alpha[p] * V[k][p];
    weights.push(w);
  }
  return weights;
}

class AdamOptimizer {
  private m: number[];
  private v: number[];
  private t = 0;
  private beta1 = 0.9;
  private beta2 = 0.999;
  private eps = 1e-8;

  constructor(size: number) {
    this.m = new Array<number>(size).fill(0);
    this.v = new Array<number>(size).fill(0);
  }

  step(params: number[], grads: number[], lr: number, weightDecay = 0, clipGrad = 5.0): void {
    this.t += 1;
    let normSq = 0;
    for (let i = 0; i < grads.length; i++) normSq += grads[i] * grads[i];
    const norm = Math.sqrt(normSq);
    const scale = norm > clipGrad && norm > 1e-12 ? clipGrad / norm : 1.0;

    const bc1 = 1 - Math.pow(this.beta1, this.t);
    const bc2 = 1 - Math.pow(this.beta2, this.t);
    for (let i = 0; i < params.length; i++) {
      const g = (Number.isFinite(grads[i]) ? grads[i] : 0) * scale + weightDecay * params[i];
      this.m[i] = this.beta1 * this.m[i] + (1 - this.beta1) * g;
      this.v[i] = this.beta2 * this.v[i] + (1 - this.beta2) * g * g;
      const mHat = this.m[i] / bc1;
      const vHat = this.v[i] / bc2;
      params[i] -= (lr * mHat) / (Math.sqrt(vHat) + this.eps);
      if (!Number.isFinite(params[i])) params[i] = 0;
    }
  }
}

// =========================================================================
// 1 & 2. REAL BPTT + ADAM LSTM & GRU FORECASTERS
// =========================================================================
export interface RecurrentHyperparams {
  hiddenSize?: number;
  seqLen?: number;
  learningRate?: number;
  epochs?: number;
  clipGrad?: number;
  weightDecay?: number;
  damping?: number;
  seed?: number;
}

export function runTrainedLstmOrGru(
  series: number[],
  horizonSteps: number,
  arch: 'lstm' | 'gru',
  seasonalPeriod: number,
  hp: RecurrentHyperparams = {},
): ForecastOutput {
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);

  const H = Math.max(2, Math.min(16, Math.round(hp.hiddenSize ?? 6)));
  const maxSeq = Math.max(3, Math.floor(norm.length / 3));
  const seqLen = Math.max(3, Math.min(maxSeq, Math.round(hp.seqLen ?? Math.min(10, maxSeq))));
  const lr = Math.max(0.0005, Math.min(0.08, Number(hp.learningRate ?? 0.015)));
  const epochs = Math.max(2, Math.min(120, Math.round(hp.epochs ?? 28)));
  const clipGrad = Math.max(0.5, Math.min(20, Number(hp.clipGrad ?? 3.0)));
  const weightDecay = Math.max(0, Math.min(0.05, Number(hp.weightDecay ?? 0.0005)));
  const damping = Math.max(0, Math.min(0.25, Number(hp.damping ?? 0.03)));
  const seed = Math.round(hp.seed ?? 42);
  const inputDim = 3; // [y_t, sin(phase), cos(phase)]
  const numGates = arch === 'lstm' ? 4 : 3;
  const periodSafe = Math.max(2, seasonalPeriod);

  const rng = createSeededRng(seed);
  const scaleX = Math.sqrt(1 / (inputDim + H));
  const scaleH = Math.sqrt(1 / H) * 0.5;

  const wxSize = numGates * H * inputDim;
  const whSize = numGates * H * H;
  const bSize = numGates * H;
  const outSize = H + 2; // [h_T..., delta1, delta2]

  // Pack all trainable params in a single vector for global-norm clipping + Adam
  const pCount = wxSize + whSize + bSize + outSize + 1;
  const params = new Array<number>(pCount).fill(0);
  const offWx = 0;
  const offWh = offWx + wxSize;
  const offB = offWh + whSize;
  const offWout = offB + bSize;
  const offBout = offWout + outSize;

  for (let i = 0; i < wxSize; i++) params[offWx + i] = randNormal(rng) * scaleX;
  for (let g = 0; g < numGates; g++) {
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < H; c++) {
        params[offWh + (g * H + r) * H + c] =
          (r === c ? 0.25 : 0) + randNormal(rng) * scaleH;
      }
    }
  }
  // Standard forget-gate bias initialization (+1.0) for LSTM helps gradient flow
  if (arch === 'lstm') {
    for (let i = 0; i < H; i++) params[offB + H + i] = 1.0;
  }
  for (let i = 0; i < outSize; i++) params[offWout + i] = randNormal(rng) * 0.08;
  params[offWout + H] = 0.2; // slight initial skip weight on delta1

  const samples: Array<{ xs: number[][]; d1: number; d2: number; target: number }> = [];
  for (let t = seqLen; t < norm.length; t++) {
    const xs: number[][] = [];
    for (let s = 0; s < seqLen; s++) {
      const idx = t - seqLen + s;
      const phase = (2 * Math.PI * idx) / periodSafe;
      xs.push([norm[idx], Math.sin(phase), Math.cos(phase)]);
    }
    const last = norm[t - 1];
    const prev = norm[t - 2] ?? last;
    const prev2 = norm[t - 3] ?? prev;
    samples.push({ xs, d1: last - prev, d2: prev - prev2, target: norm[t] - last });
  }

  const forwardCell = (
    xs: number[][],
    d1: number,
    d2: number,
  ): {
    pred: number;
    hs: number[][];
    cs: number[][];
    caches: Array<{ a: number[]; z: number[]; r: number[]; n: number[]; iG: number[]; fG: number[]; gG: number[]; oG: number[]; tanhC: number[] }>;
  } => {
    const hs: number[][] = [new Array<number>(H).fill(0)];
    const cs: number[][] = [new Array<number>(H).fill(0)];
    const caches: Array<{ a: number[]; z: number[]; r: number[]; n: number[]; iG: number[]; fG: number[]; gG: number[]; oG: number[]; tanhC: number[] }> = [];

    for (let t = 0; t < xs.length; t++) {
      const x = xs[t];
      const hPrev = hs[t];
      const cPrev = cs[t];
      const hNext = new Array<number>(H).fill(0);
      const cNext = new Array<number>(H).fill(0);

      if (arch === 'lstm') {
        const iG = new Array<number>(H).fill(0);
        const fG = new Array<number>(H).fill(0);
        const gG = new Array<number>(H).fill(0);
        const oG = new Array<number>(H).fill(0);
        const tanhC = new Array<number>(H).fill(0);
        for (let u = 0; u < H; u++) {
          const pre = [0, 0, 0, 0];
          for (let gate = 0; gate < 4; gate++) {
            const rowB = offB + gate * H + u;
            let sum = params[rowB];
            const wxBase = offWx + (gate * H + u) * inputDim;
            for (let k = 0; k < inputDim; k++) sum += params[wxBase + k] * x[k];
            const whBase = offWh + (gate * H + u) * H;
            for (let j = 0; j < H; j++) sum += params[whBase + j] * hPrev[j];
            pre[gate] = sum;
          }
          iG[u] = sigmoid(pre[0]);
          fG[u] = sigmoid(pre[1]);
          gG[u] = Math.tanh(pre[2]);
          oG[u] = sigmoid(pre[3]);
          cNext[u] = fG[u] * cPrev[u] + iG[u] * gG[u];
          tanhC[u] = Math.tanh(cNext[u]);
          hNext[u] = oG[u] * tanhC[u];
        }
        hs.push(hNext);
        cs.push(cNext);
        caches.push({ a: [], z: [], r: [], n: [], iG, fG, gG, oG, tanhC });
      } else {
        const z = new Array<number>(H).fill(0);
        const r = new Array<number>(H).fill(0);
        const n = new Array<number>(H).fill(0);
        const a = new Array<number>(H).fill(0); // reset-gated h_prev
        for (let u = 0; u < H; u++) {
          let sumZ = params[offB + u];
          let sumR = params[offB + H + u];
          const wxZ = offWx + u * inputDim;
          const wxR = offWx + (H + u) * inputDim;
          for (let k = 0; k < inputDim; k++) {
            sumZ += params[wxZ + k] * x[k];
            sumR += params[wxR + k] * x[k];
          }
          const whZ = offWh + u * H;
          const whR = offWh + (H + u) * H;
          for (let j = 0; j < H; j++) {
            sumZ += params[whZ + j] * hPrev[j];
            sumR += params[whR + j] * hPrev[j];
          }
          z[u] = sigmoid(sumZ);
          r[u] = sigmoid(sumR);
          a[u] = r[u] * hPrev[u];
        }
        for (let u = 0; u < H; u++) {
          let sumN = params[offB + 2 * H + u];
          const wxN = offWx + (2 * H + u) * inputDim;
          for (let k = 0; k < inputDim; k++) sumN += params[wxN + k] * x[k];
          const whN = offWh + (2 * H + u) * H;
          for (let j = 0; j < H; j++) sumN += params[whN + j] * a[j];
          n[u] = Math.tanh(sumN);
          hNext[u] = (1 - z[u]) * hPrev[u] + z[u] * n[u];
        }
        hs.push(hNext);
        cs.push(cNext);
        caches.push({ a, z, r, n, iG: [], fG: [], gG: [], oG: [], tanhC: [] });
      }
    }

    const hLast = hs[hs.length - 1];
    let pred = params[offBout];
    for (let u = 0; u < H; u++) pred += params[offWout + u] * hLast[u];
    pred += params[offWout + H] * d1 + params[offWout + H + 1] * d2;
    return { pred, hs, cs, caches };
  };

  let finalLoss = 0;
  if (samples.length >= 4) {
    const opt = new AdamOptimizer(pCount);
    for (let ep = 0; ep < epochs; ep++) {
      const grads = new Array<number>(pCount).fill(0);
      let epochLoss = 0;
      const invN = 1 / samples.length;

      for (const sm of samples) {
        const { pred, hs, cs, caches } = forwardCell(sm.xs, sm.d1, sm.d2);
        const err = pred - sm.target;
        epochLoss += 0.5 * err * err;
        const dPred = err * invN;

        const hLast = hs[hs.length - 1];
        grads[offBout] += dPred;
        grads[offWout + H] += dPred * sm.d1;
        grads[offWout + H + 1] += dPred * sm.d2;

        const dhNext = new Array<number>(H).fill(0);
        const dcNext = new Array<number>(H).fill(0);
        for (let u = 0; u < H; u++) {
          grads[offWout + u] += dPred * hLast[u];
          dhNext[u] = dPred * params[offWout + u];
        }

        // Exact Backpropagation Through Time (BPTT)
        for (let t = sm.xs.length - 1; t >= 0; t--) {
          const x = sm.xs[t];
          const hPrev = hs[t];
          const cPrev = cs[t];
          const cache = caches[t];
          const dhPrev = new Array<number>(H).fill(0);

          if (arch === 'lstm') {
            const dcPrev = new Array<number>(H).fill(0);
            for (let u = 0; u < H; u++) {
              const iG = cache.iG[u];
              const fG = cache.fG[u];
              const gG = cache.gG[u];
              const oG = cache.oG[u];
              const thC = cache.tanhC[u];
              const dh = dhNext[u];
              const dc = dcNext[u] + dh * oG * (1 - thC * thC);

              const dPreI = dc * gG * iG * (1 - iG);
              const dPreF = dc * cPrev[u] * fG * (1 - fG);
              const dPreG = dc * iG * (1 - gG * gG);
              const dPreO = dh * thC * oG * (1 - oG);
              dcPrev[u] = dc * fG;

              const dPres = [dPreI, dPreF, dPreG, dPreO];
              for (let gate = 0; gate < 4; gate++) {
                const dg = dPres[gate];
                grads[offB + gate * H + u] += dg;
                const wxBase = offWx + (gate * H + u) * inputDim;
                for (let k = 0; k < inputDim; k++) grads[wxBase + k] += dg * x[k];
                const whBase = offWh + (gate * H + u) * H;
                for (let j = 0; j < H; j++) {
                  grads[whBase + j] += dg * hPrev[j];
                  dhPrev[j] += dg * params[whBase + j];
                }
              }
            }
            for (let u = 0; u < H; u++) {
              dhNext[u] = dhPrev[u];
              dcNext[u] = dcPrev[u];
            }
          } else {
            const da = new Array<number>(H).fill(0);
            const dPreZ = new Array<number>(H).fill(0);
            const dPreN = new Array<number>(H).fill(0);
            for (let u = 0; u < H; u++) {
              const z = cache.z[u];
              const n = cache.n[u];
              const dh = dhNext[u];
              dhPrev[u] += dh * (1 - z);
              dPreZ[u] = dh * (n - hPrev[u]) * z * (1 - z);
              dPreN[u] = dh * z * (1 - n * n);

              grads[offB + 2 * H + u] += dPreN[u];
              const wxN = offWx + (2 * H + u) * inputDim;
              for (let k = 0; k < inputDim; k++) grads[wxN + k] += dPreN[u] * x[k];
              const whN = offWh + (2 * H + u) * H;
              for (let j = 0; j < H; j++) {
                grads[whN + j] += dPreN[u] * cache.a[j];
                da[j] += dPreN[u] * params[whN + j];
              }
            }
            for (let u = 0; u < H; u++) {
              const r = cache.r[u];
              dhPrev[u] += da[u] * r;
              const dPreR = da[u] * hPrev[u] * r * (1 - r);

              grads[offB + u] += dPreZ[u];
              grads[offB + H + u] += dPreR;
              const wxZ = offWx + u * inputDim;
              const wxR = offWx + (H + u) * inputDim;
              for (let k = 0; k < inputDim; k++) {
                grads[wxZ + k] += dPreZ[u] * x[k];
                grads[wxR + k] += dPreR * x[k];
              }
              const whZ = offWh + u * H;
              const whR = offWh + (H + u) * H;
              for (let j = 0; j < H; j++) {
                grads[whZ + j] += dPreZ[u] * hPrev[j];
                grads[whR + j] += dPreR * hPrev[j];
                dhPrev[j] += dPreZ[u] * params[whZ + j] + dPreR * params[whR + j];
              }
            }
            for (let u = 0; u < H; u++) dhNext[u] = dhPrev[u];
          }
        }
      }

      finalLoss = epochLoss * invN;
      opt.step(params, grads, lr, weightDecay, clipGrad);
    }
  }

  const residuals = samples.map((sm) => {
    const { pred } = forwardCell(sm.xs, sm.d1, sm.d2);
    const clamped = Math.max(-1.2, Math.min(1.2, pred));
    return (sm.target - clamped) * std;
  });
  const residualStd = Math.max(meanAndStd(residuals).std, std * 0.08);

  const trainedRecurrent: TrainedRecurrentWeights = {
    arch,
    seqLen,
    inputDim,
    hiddenSize: H,
    Wx: params.slice(offWx, offWx + wxSize),
    Wh: params.slice(offWh, offWh + whSize),
    b: params.slice(offB, offB + bSize),
    Wout: params.slice(offWout, offWout + outSize),
    bout: params[offBout],
    mean,
    std,
    residualStd,
    seasonalPeriod: periodSafe,
    damping,
    epochsTrained: epochs,
    finalLoss: Number(finalLoss.toFixed(6)),
  };

  const predOut = predictWithRecurrentWeights(series, trainedRecurrent, horizonSteps);
  return { ...predOut, residuals, trainedRecurrent };
}

export function predictWithRecurrentWeights(
  series: number[],
  model: TrainedRecurrentWeights,
  horizonSteps: number,
): { forecast: number[]; upper: number[]; lower: number[] } {
  const { arch, seqLen, inputDim, hiddenSize: H, Wx, Wh, b, Wout, bout, mean, std, residualStd, seasonalPeriod, damping } = model;
  const buf = series.map((v) => (v - mean) / Math.max(std, 1e-6));
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];

  for (let hIdx = 0; hIdx < horizonSteps; hIdx++) {
    const startT = series.length + hIdx - seqLen;
    let h = new Array<number>(H).fill(0);
    let c = new Array<number>(H).fill(0);

    for (let s = 0; s < seqLen; s++) {
      const idx = buf.length - seqLen + s;
      const val = idx >= 0 ? buf[idx] : 0;
      const phase = (2 * Math.PI * (startT + s)) / Math.max(2, seasonalPeriod);
      const x = [val, Math.sin(phase), Math.cos(phase)];
      const hNext = new Array<number>(H).fill(0);
      const cNext = new Array<number>(H).fill(0);

      if (arch === 'lstm') {
        for (let u = 0; u < H; u++) {
          const pre = [0, 0, 0, 0];
          for (let gate = 0; gate < 4; gate++) {
            let sum = b[gate * H + u];
            const wxBase = (gate * H + u) * inputDim;
            for (let k = 0; k < inputDim; k++) sum += Wx[wxBase + k] * x[k];
            const whBase = (gate * H + u) * H;
            for (let j = 0; j < H; j++) sum += Wh[whBase + j] * h[j];
            pre[gate] = sum;
          }
          const iG = sigmoid(pre[0]);
          const fG = sigmoid(pre[1]);
          const gG = Math.tanh(pre[2]);
          const oG = sigmoid(pre[3]);
          cNext[u] = fG * c[u] + iG * gG;
          hNext[u] = oG * Math.tanh(cNext[u]);
        }
      } else {
        const z = new Array<number>(H).fill(0);
        const r = new Array<number>(H).fill(0);
        const a = new Array<number>(H).fill(0);
        for (let u = 0; u < H; u++) {
          let sumZ = b[u];
          let sumR = b[H + u];
          const wxZ = u * inputDim;
          const wxR = (H + u) * inputDim;
          for (let k = 0; k < inputDim; k++) {
            sumZ += Wx[wxZ + k] * x[k];
            sumR += Wx[wxR + k] * x[k];
          }
          const whZ = u * H;
          const whR = (H + u) * H;
          for (let j = 0; j < H; j++) {
            sumZ += Wh[whZ + j] * h[j];
            sumR += Wh[whR + j] * h[j];
          }
          z[u] = sigmoid(sumZ);
          r[u] = sigmoid(sumR);
          a[u] = r[u] * h[jSafe(u, H)];
        }
        for (let u = 0; u < H; u++) {
          let sumN = b[2 * H + u];
          const wxN = (2 * H + u) * inputDim;
          for (let k = 0; k < inputDim; k++) sumN += Wx[wxN + k] * x[k];
          const whN = (2 * H + u) * H;
          for (let j = 0; j < H; j++) sumN += Wh[whN + j] * a[j];
          const n = Math.tanh(sumN);
          hNext[u] = (1 - z[u]) * h[u] + z[u] * n;
        }
      }
      h = hNext;
      c = cNext;
    }

    const last = buf[buf.length - 1] ?? 0;
    const prev = buf[buf.length - 2] ?? last;
    const prev2 = buf[buf.length - 3] ?? prev;
    let deltaPred = bout;
    for (let u = 0; u < H; u++) deltaPred += Wout[u] * h[u];
    deltaPred += (Wout[H] ?? 0) * (last - prev) + (Wout[H + 1] ?? 0) * (prev - prev2);
    deltaPred = Math.max(-1.0, Math.min(1.0, deltaPred));

    const damp = Math.exp(-damping * hIdx);
    const predNorm = Math.max(-4.5, Math.min(4.5, last + damp * deltaPred));
    buf.push(predNorm);

    const val = predNorm * std + mean;
    const margin = 1.96 * residualStd * Math.sqrt(1 + 0.35 * hIdx);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }

  return { forecast, upper, lower };
}

function jSafe(u: number, H: number): number {
  return Math.max(0, Math.min(H - 1, u));
}

// =========================================================================
// 3. REAL DEEPAR (GRU + Gaussian NLL Dual Heads: mu_t & log_sigma_t)
// =========================================================================
export function runRealDeepAr(
  series: number[],
  horizonSteps: number,
  seasonalPeriod: number,
  hp: { hiddenSize?: number; seqLen?: number; learningRate?: number; epochs?: number; seed?: number } = {},
): ForecastOutput {
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);
  const H = Math.max(2, Math.min(10, Math.round(hp.hiddenSize ?? 4)));
  const maxSeq = Math.max(3, Math.floor(norm.length / 4));
  const seqLen = Math.max(3, Math.min(maxSeq, Math.round(hp.seqLen ?? Math.min(8, maxSeq))));
  const lr = Math.max(0.001, Math.min(0.05, Number(hp.learningRate ?? 0.015)));
  const epochs = Math.max(2, Math.min(80, Math.round(hp.epochs ?? 24)));
  const periodSafe = Math.max(2, seasonalPeriod);
  const rng = createSeededRng(Math.round(hp.seed ?? 108));

  // Trainable GRU base + dual linear heads: mu = wMu.h + bMu, logSig = clamp(wSig.h + bSig, -2.5, 1.5)
  const inDim = 3;
  const wxS = 3 * H * inDim;
  const whS = 3 * H * H;
  const bS = 3 * H;
  const offWx = 0;
  const offWh = wxS;
  const offB = wxS + whS;
  const offMuW = offB + bS;
  const offMuB = offMuW + H;
  const offSigW = offMuB + 1;
  const offSigB = offSigW + H;
  const pCount = offSigB + 1;

  const p = new Array<number>(pCount).fill(0);
  const sX = Math.sqrt(1 / (inDim + H));
  for (let i = 0; i < wxS; i++) p[offWx + i] = randNormal(rng) * sX;
  for (let i = 0; i < whS; i++) p[offWh + i] = randNormal(rng) * (0.3 / Math.sqrt(H));
  for (let i = 0; i < H; i++) {
    p[offMuW + i] = randNormal(rng) * 0.1;
    p[offSigW + i] = randNormal(rng) * 0.05;
  }
  p[offSigB] = -0.8;

  const samples: Array<{ xs: number[][]; y: number }> = [];
  for (let t = seqLen; t < norm.length; t++) {
    const xs: number[][] = [];
    for (let s = 0; s < seqLen; s++) {
      const idx = t - seqLen + s;
      const ph = (2 * Math.PI * idx) / periodSafe;
      xs.push([norm[idx], Math.sin(ph), Math.cos(ph)]);
    }
    samples.push({ xs, y: norm[t] });
  }

  const forward = (xs: number[][]) => {
    const hs: number[][] = [new Array<number>(H).fill(0)];
    const zs: number[][] = [];
    const rs: number[][] = [];
    const ns: number[][] = [];
    const as: number[][] = [];
    for (let t = 0; t < xs.length; t++) {
      const x = xs[t];
      const hPrev = hs[t];
      const z = new Array<number>(H).fill(0);
      const r = new Array<number>(H).fill(0);
      const a = new Array<number>(H).fill(0);
      const n = new Array<number>(H).fill(0);
      const hNext = new Array<number>(H).fill(0);
      for (let u = 0; u < H; u++) {
        let sZ = p[offB + u];
        let sR = p[offB + H + u];
        for (let k = 0; k < inDim; k++) {
          sZ += p[offWx + u * inDim + k] * x[k];
          sR += p[offWx + (H + u) * inDim + k] * x[k];
        }
        for (let j = 0; j < H; j++) {
          sZ += p[offWh + u * H + j] * hPrev[j];
          sR += p[offWh + (H + u) * H + j] * hPrev[j];
        }
        z[u] = sigmoid(sZ);
        r[u] = sigmoid(sR);
        a[u] = r[u] * hPrev[u];
      }
      for (let u = 0; u < H; u++) {
        let sN = p[offB + 2 * H + u];
        for (let k = 0; k < inDim; k++) sN += p[offWx + (2 * H + u) * inDim + k] * x[k];
        for (let j = 0; j < H; j++) sN += p[offWh + (2 * H + u) * H + j] * a[j];
        n[u] = Math.tanh(sN);
        hNext[u] = (1 - z[u]) * hPrev[u] + z[u] * n[u];
      }
      hs.push(hNext);
      zs.push(z);
      rs.push(r);
      ns.push(n);
      as.push(a);
    }
    const hLast = hs[hs.length - 1];
    let mu = p[offMuB];
    let logSig = p[offSigB];
    for (let u = 0; u < H; u++) {
      mu += p[offMuW + u] * hLast[u];
      logSig += p[offSigW + u] * hLast[u];
    }
    const rawLogSig = logSig;
    logSig = Math.max(-2.5, Math.min(1.5, logSig));
    const sigma = Math.exp(logSig);
    return { mu, sigma, logSig, rawLogSig, hs, zs, rs, ns, as };
  };

  if (samples.length >= 4) {
    const opt = new AdamOptimizer(pCount);
    for (let ep = 0; ep < epochs; ep++) {
      const g = new Array<number>(pCount).fill(0);
      const invN = 1 / samples.length;
      for (const sm of samples) {
        const fw = forward(sm.xs);
        const hLast = fw.hs[fw.hs.length - 1];
        const invVar = 1 / Math.max(fw.sigma * fw.sigma, 1e-4);
        const diff = fw.mu - sm.y;
        // Gaussian NLL: log(sigma) + 0.5 * ((y - mu)/sigma)^2
        const dMu = diff * invVar * invN;
        const dLogSig =
          fw.rawLogSig > -2.5 && fw.rawLogSig < 1.5 ? (1 - diff * diff * invVar) * invN : 0;

        g[offMuB] += dMu;
        g[offSigB] += dLogSig;
        const dhNext = new Array<number>(H).fill(0);
        for (let u = 0; u < H; u++) {
          g[offMuW + u] += dMu * hLast[u];
          g[offSigW + u] += dLogSig * hLast[u];
          dhNext[u] = dMu * p[offMuW + u] + dLogSig * p[offSigW + u];
        }

        for (let t = sm.xs.length - 1; t >= 0; t--) {
          const x = sm.xs[t];
          const hPrev = fw.hs[t];
          const z = fw.zs[t];
          const r = fw.rs[t];
          const n = fw.ns[t];
          const a = fw.as[t];
          const dhPrev = new Array<number>(H).fill(0);
          const da = new Array<number>(H).fill(0);
          const dPreZ = new Array<number>(H).fill(0);
          for (let u = 0; u < H; u++) {
            const dh = dhNext[u];
            dhPrev[u] += dh * (1 - z[u]);
            dPreZ[u] = dh * (n[u] - hPrev[u]) * z[u] * (1 - z[u]);
            const dPreN = dh * z[u] * (1 - n[u] * n[u]);
            g[offB + 2 * H + u] += dPreN;
            for (let k = 0; k < inDim; k++) g[offWx + (2 * H + u) * inDim + k] += dPreN * x[k];
            for (let j = 0; j < H; j++) {
              g[offWh + (2 * H + u) * H + j] += dPreN * a[j];
              da[j] += dPreN * p[offWh + (2 * H + u) * H + j];
            }
          }
          for (let u = 0; u < H; u++) {
            dhPrev[u] += da[u] * r[u];
            const dPreR = da[u] * hPrev[u] * r[u] * (1 - r[u]);
            g[offB + u] += dPreZ[u];
            g[offB + H + u] += dPreR;
            for (let k = 0; k < inDim; k++) {
              g[offWx + u * inDim + k] += dPreZ[u] * x[k];
              g[offWx + (H + u) * inDim + k] += dPreR * x[k];
            }
            for (let j = 0; j < H; j++) {
              g[offWh + u * H + j] += dPreZ[u] * hPrev[j];
              g[offWh + (H + u) * H + j] += dPreR * hPrev[j];
              dhPrev[j] += dPreZ[u] * p[offWh + u * H + j] + dPreR * p[offWh + (H + u) * H + j];
            }
          }
          for (let u = 0; u < H; u++) dhNext[u] = dhPrev[u];
        }
      }
      opt.step(p, g, lr, 0.0005, 4.0);
    }
  }

  const residuals = samples.map((sm) => (sm.y - forward(sm.xs).mu) * std);
  const baseSigma = Math.max(meanAndStd(residuals).std, std * 0.05);

  const buf = [...norm];
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  for (let h = 0; h < horizonSteps; h++) {
    const xs: number[][] = [];
    for (let s = 0; s < seqLen; s++) {
      const idx = buf.length - seqLen + s;
      const ph = (2 * Math.PI * (norm.length + h - seqLen + s)) / periodSafe;
      xs.push([idx >= 0 ? buf[idx] : 0, Math.sin(ph), Math.cos(ph)]);
    }
    const fw = forward(xs);
    const predNorm = Math.max(-4.5, Math.min(4.5, fw.mu));
    buf.push(predNorm);
    const val = predNorm * std + mean;
    const stepSigma = Math.max(baseSigma * 0.5, fw.sigma * std);
    const margin = 1.96 * stepSigma * Math.sqrt(1 + 0.14 * h);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }

  return { forecast, upper, lower, residuals };
}

// =========================================================================
// 4. REAL PATCHTST (Trainable Q/K/V Projections + Scaled Dot-Product Attention)
// =========================================================================
export function runRealPatchTst(
  series: number[],
  horizonSteps: number,
  hp: { patchLen?: number; stride?: number; dModel?: number; learningRate?: number; epochs?: number; seed?: number } = {},
): ForecastOutput {
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);
  const patchLen = Math.max(2, Math.min(Math.floor(norm.length / 4), Math.round(hp.patchLen ?? 6)));
  const stride = Math.max(1, Math.min(patchLen, Math.round(hp.stride ?? Math.max(1, Math.floor(patchLen / 2)))));
  const dModel = Math.max(2, Math.min(8, Math.round(hp.dModel ?? 4)));
  const lr = Math.max(0.001, Math.min(0.05, Number(hp.learningRate ?? 0.015)));
  const epochs = Math.max(2, Math.min(80, Math.round(hp.epochs ?? 25)));
  const rng = createSeededRng(Math.round(hp.seed ?? 77));

  const mSize = dModel * patchLen;
  const offWq = 0;
  const offWk = mSize;
  const offWv = 2 * mSize;
  const offHead = 3 * mSize; // length: 2 * dModel (qProj + context)
  const offBias = offHead + 2 * dModel;
  const pCount = offBias + 1;
  const params = new Array<number>(pCount).fill(0);
  const s = Math.sqrt(1 / patchLen);
  for (let i = 0; i < 3 * mSize; i++) params[i] = randNormal(rng) * s;
  for (let i = 0; i < 2 * dModel; i++) params[offHead + i] = randNormal(rng) * 0.1;

  const lookback = Math.max(patchLen * 3, Math.min(24, Math.floor(norm.length / 2)));
  const samples: Array<{ patches: number[][]; y: number }> = [];
  for (let t = lookback; t < norm.length; t++) {
    const win = norm.slice(t - lookback, t);
    const patches: number[][] = [];
    for (let i = 0; i + patchLen <= win.length; i += stride) patches.push(win.slice(i, i + patchLen));
    if (patches.length >= 2) samples.push({ patches, y: norm[t] });
  }

  const matVec = (offset: number, vec: number[]): number[] => {
    const out = new Array<number>(dModel).fill(0);
    for (let r = 0; r < dModel; r++) {
      let acc = 0;
      const base = offset + r * patchLen;
      for (let c = 0; c < patchLen; c++) acc += params[base + c] * vec[c];
      out[r] = acc;
    }
    return out;
  };

  const forwardAttn = (patches: number[][]) => {
    const invSqrtD = 1 / Math.sqrt(dModel);
    const q = matVec(offWq, patches[patches.length - 1]);
    const ks = patches.map((pt) => matVec(offWk, pt));
    const vs = patches.map((pt) => matVec(offWv, pt));
    const logits = ks.map((k) => {
      let dot = 0;
      for (let d = 0; d < dModel; d++) dot += q[d] * k[d];
      return dot * invSqrtD;
    });
    const maxL = Math.max(...logits);
    const exps = logits.map((l) => Math.exp(l - maxL));
    const sumE = exps.reduce((a, b) => a + b, 0) || 1;
    const attn = exps.map((e) => e / sumE);
    const ctx = new Array<number>(dModel).fill(0);
    for (let p = 0; p < patches.length; p++) {
      for (let d = 0; d < dModel; d++) ctx[d] += attn[p] * vs[p][d];
    }
    let pred = params[offBias];
    for (let d = 0; d < dModel; d++) {
      pred += params[offHead + d] * q[d] + params[offHead + dModel + d] * ctx[d];
    }
    return { pred, q, ks, vs, attn, ctx };
  };

  if (samples.length >= 4) {
    const opt = new AdamOptimizer(pCount);
    const invSqrtD = 1 / Math.sqrt(dModel);
    for (let ep = 0; ep < epochs; ep++) {
      const g = new Array<number>(pCount).fill(0);
      const invN = 1 / samples.length;
      for (const sm of samples) {
        const fw = forwardAttn(sm.patches);
        const err = (fw.pred - sm.y) * invN;
        g[offBias] += err;
        const dq = new Array<number>(dModel).fill(0);
        const dCtx = new Array<number>(dModel).fill(0);
        for (let d = 0; d < dModel; d++) {
          g[offHead + d] += err * fw.q[d];
          g[offHead + dModel + d] += err * fw.ctx[d];
          dq[d] += err * params[offHead + d];
          dCtx[d] += err * params[offHead + dModel + d];
        }
        const dAttn = sm.patches.map(() => 0);
        for (let pIdx = 0; pIdx < sm.patches.length; pIdx++) {
          const dv = dCtx.map((dc) => dc * fw.attn[pIdx]);
          for (let d = 0; d < dModel; d++) {
            dAttn[pIdx] += dCtx[d] * fw.vs[pIdx][d];
            const base = offWv + d * patchLen;
            for (let c = 0; c < patchLen; c++) g[base + c] += dv[d] * sm.patches[pIdx][c];
          }
        }
        const dotAA = fw.attn.reduce((acc, a, i) => acc + a * dAttn[i], 0);
        for (let pIdx = 0; pIdx < sm.patches.length; pIdx++) {
          const dLogit = fw.attn[pIdx] * (dAttn[pIdx] - dotAA) * invSqrtD;
          for (let d = 0; d < dModel; d++) {
            dq[d] += dLogit * fw.ks[pIdx][d];
            const dk = dLogit * fw.q[d];
            const base = offWk + d * patchLen;
            for (let c = 0; c < patchLen; c++) g[base + c] += dk * sm.patches[pIdx][c];
          }
        }
        const qPatch = sm.patches[sm.patches.length - 1];
        for (let d = 0; d < dModel; d++) {
          const base = offWq + d * patchLen;
          for (let c = 0; c < patchLen; c++) g[base + c] += dq[d] * qPatch[c];
        }
      }
      opt.step(params, g, lr, 0.0005, 4.0);
    }
  }

  const residuals = samples.map((sm) => (sm.y - forwardAttn(sm.patches).pred) * std);
  const sigmaE = Math.max(meanAndStd(residuals).std, std * 0.04);

  const buf = [...norm];
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  for (let h = 0; h < horizonSteps; h++) {
    const win = buf.slice(-lookback);
    const patches: number[][] = [];
    for (let i = 0; i + patchLen <= win.length; i += stride) patches.push(win.slice(i, i + patchLen));
    const predNorm =
      patches.length >= 2
        ? Math.max(-4.5, Math.min(4.5, forwardAttn(patches).pred))
        : buf[buf.length - 1] ?? 0;
    buf.push(predNorm);
    const val = predNorm * std + mean;
    const margin = 1.96 * sigmaE * Math.sqrt(1 + 0.1 * h);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }
  return { forecast, upper, lower, residuals };
}

// =========================================================================
// 5. REAL TEMPORAL CNN (Trainable Dilated Causal 1D Conv Kernels + ReLU)
// =========================================================================
export function runRealTemporalCnn(
  series: number[],
  horizonSteps: number,
  hp: { dilation?: number; kernelSize?: number; filters?: number; learningRate?: number; epochs?: number; seed?: number } = {},
): ForecastOutput {
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);
  const dilation = Math.max(1, Math.min(6, Math.round(hp.dilation ?? 2)));
  const kernelSize = Math.max(2, Math.min(5, Math.round(hp.kernelSize ?? 3)));
  const filters = Math.max(2, Math.min(8, Math.round(hp.filters ?? 4)));
  const lr = Math.max(0.001, Math.min(0.05, Number(hp.learningRate ?? 0.02)));
  const epochs = Math.max(2, Math.min(100, Math.round(hp.epochs ?? 30)));
  const rf = Math.max(kernelSize, (kernelSize - 1) * dilation + 1);
  const rng = createSeededRng(Math.round(hp.seed ?? 31));

  const offK = 0; // filters * kernelSize
  const offKb = filters * kernelSize; // filters
  const offW = offKb + filters; // filters + 1 (skip last value)
  const offB = offW + filters + 1;
  const pCount = offB + 1;
  const params = new Array<number>(pCount).fill(0);
  for (let i = 0; i < filters * kernelSize; i++) params[offK + i] = randNormal(rng) * Math.sqrt(1 / kernelSize);
  for (let i = 0; i < filters; i++) params[offW + i] = randNormal(rng) * 0.15;
  params[offW + filters] = 0.5; // residual skip connection

  const forwardCnn = (buf: number[], idx: number) => {
    const pre = new Array<number>(filters).fill(0);
    const act = new Array<number>(filters).fill(0);
    for (let f = 0; f < filters; f++) {
      let s = params[offKb + f];
      for (let j = 0; j < kernelSize; j++) {
        const pos = idx - j * dilation;
        s += params[offK + f * kernelSize + j] * (pos >= 0 ? buf[pos] : 0);
      }
      pre[f] = s;
      act[f] = relu(s);
    }
    const skip = buf[idx] ?? 0;
    let pred = params[offB] + params[offW + filters] * skip;
    for (let f = 0; f < filters; f++) pred += params[offW + f] * act[f];
    return { pred, pre, act, skip };
  };

  if (norm.length > rf + 3) {
    const opt = new AdamOptimizer(pCount);
    const count = norm.length - rf;
    const invN = 1 / count;
    for (let ep = 0; ep < epochs; ep++) {
      const g = new Array<number>(pCount).fill(0);
      for (let t = rf; t < norm.length; t++) {
        const fw = forwardCnn(norm, t - 1);
        const err = (fw.pred - norm[t]) * invN;
        g[offB] += err;
        g[offW + filters] += err * fw.skip;
        for (let f = 0; f < filters; f++) {
          g[offW + f] += err * fw.act[f];
          if (fw.pre[f] > 0) {
            const dPre = err * params[offW + f];
            g[offKb + f] += dPre;
            for (let j = 0; j < kernelSize; j++) {
              const pos = t - 1 - j * dilation;
              g[offK + f * kernelSize + j] += dPre * (pos >= 0 ? norm[pos] : 0);
            }
          }
        }
      }
      opt.step(params, g, lr, 0.0005, 4.0);
    }
  }

  const residuals: number[] = [];
  for (let t = rf; t < norm.length; t++) {
    residuals.push((norm[t] - forwardCnn(norm, t - 1).pred) * std);
  }
  const sigmaE = Math.max(meanAndStd(residuals).std, std * 0.04);

  const buf = [...norm];
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  for (let h = 0; h < horizonSteps; h++) {
    const predNorm = Math.max(-4.5, Math.min(4.5, forwardCnn(buf, buf.length - 1).pred));
    buf.push(predNorm);
    const val = predNorm * std + mean;
    const margin = 1.96 * sigmaE * Math.sqrt(1 + 0.1 * h);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }
  return { forecast, upper, lower, residuals };
}

// =========================================================================
// 6. REAL EPSILON-INSENSITIVE RBF SVR (Dual Coordinate Ascent / SMO)
// =========================================================================
export function runRealEpsilonSvr(
  series: number[],
  horizonSteps: number,
  hp: { gamma?: number; cPenalty?: number; epsilon?: number; maxSupportVectors?: number; lagOrder?: number } = {},
): ForecastOutput {
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);
  const lag = Math.max(2, Math.min(Math.floor(norm.length / 4), Math.round(hp.lagOrder ?? 5)));
  const maxSV = Math.max(12, Math.min(80, Math.round(hp.maxSupportVectors ?? 48)));
  const gamma = Math.max(0.02, Math.min(5.0, Number(hp.gamma ?? 0.25)));
  const C = Math.max(0.1, Math.min(50.0, Number(hp.cPenalty ?? 2.0)));
  const eps = Math.max(0.0, Math.min(0.5, Number(hp.epsilon ?? 0.05)));

  const start = Math.max(lag, norm.length - maxSV);
  const vecs: number[][] = [];
  const y: number[] = [];
  for (let t = start; t < norm.length; t++) {
    vecs.push(norm.slice(t - lag, t));
    y.push(norm[t]);
  }
  const m = vecs.length;
  if (m < 3) {
    const last = series[series.length - 1] ?? 0;
    return {
      forecast: new Array(horizonSteps).fill(last),
      upper: new Array(horizonSteps).fill(last + std * 0.5),
      lower: new Array(horizonSteps).fill(last - std * 0.5),
      residuals: [],
    };
  }

  const rbf = (a: number[], b: number[]) => {
    let d2 = 0;
    for (let i = 0; i < a.length; i++) d2 += (a[i] - b[i]) ** 2;
    return Math.exp(-gamma * d2);
  };
  const K: number[][] = Array.from({ length: m }, (_, i) =>
    Array.from({ length: m }, (__, j) => rbf(vecs[i], vecs[j])),
  );

  // Dual variable beta_i = alpha_i - alpha_i* in [-C, C] minimizing epsilon-insensitive SVR objective
  const beta = new Array<number>(m).fill(0);
  let bias = 0;
  for (let iter = 0; iter < 60; iter++) {
    for (let i = 0; i < m; i++) {
      let pred = bias;
      for (let j = 0; j < m; j++) pred += beta[j] * K[i][j];
      const err = y[i] - pred;
      const denom = Math.max(1e-6, K[i][i]);
      let newBeta = beta[i];
      if (err > eps) {
        newBeta = beta[i] + (err - eps) / denom;
      } else if (err < -eps) {
        newBeta = beta[i] + (err + eps) / denom;
      } else if (beta[i] > 0) {
        newBeta = Math.max(0, beta[i] - (eps - err) / denom);
      } else if (beta[i] < 0) {
        newBeta = Math.min(0, beta[i] + (eps + err) / denom);
      }
      beta[i] = Math.max(-C, Math.min(C, newBeta));
    }
    // Update bias to center residuals on active margin points
    let bSum = 0;
    let bCnt = 0;
    for (let i = 0; i < m; i++) {
      if (Math.abs(beta[i]) > 1e-4 && Math.abs(beta[i]) < C - 1e-4) {
        let dot = 0;
        for (let j = 0; j < m; j++) dot += beta[j] * K[i][j];
        bSum += y[i] - dot - (beta[i] > 0 ? eps : -eps);
        bCnt += 1;
      }
    }
    if (bCnt > 0) bias = bSum / bCnt;
  }

  const predictVec = (q: number[]) => {
    let s = bias;
    for (let j = 0; j < m; j++) {
      if (Math.abs(beta[j]) > 1e-6) s += beta[j] * rbf(q, vecs[j]);
    }
    return s;
  };

  const residuals = vecs.map((v, i) => (y[i] - predictVec(v)) * std);
  const sigmaE = Math.max(meanAndStd(residuals).std, std * 0.04);

  const buf = [...norm];
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  for (let h = 0; h < horizonSteps; h++) {
    const predNorm = Math.max(-4.5, Math.min(4.5, predictVec(buf.slice(-lag))));
    buf.push(predNorm);
    const val = predNorm * std + mean;
    const margin = 1.96 * sigmaE * Math.sqrt(1 + 0.1 * h);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }
  return { forecast, upper, lower, residuals };
}

// =========================================================================
// 7. REAL QUANTILE GRADIENT BOOSTED TREES (Pinball Loss + Depth <= 3)
// =========================================================================
interface TreeNode {
  leaf?: number;
  featIdx?: number;
  threshold?: number;
  left?: TreeNode;
  right?: TreeNode;
}

function fitPinballTree(
  X: number[][],
  indices: number[],
  grad: number[],
  rawRes: number[],
  quantile: number,
  depth: number,
  maxDepth: number,
  minLeaf = 3,
): TreeNode {
  const leafValue = (idxs: number[]) => {
    const vals = idxs.map((i) => rawRes[i]).sort((a, b) => a - b);
    return quantileSorted(vals, quantile);
  };
  if (depth >= maxDepth || indices.length <= minLeaf * 2) {
    return { leaf: leafValue(indices) };
  }

  let bestGain = -Infinity;
  let bestFeat = -1;
  let bestThr = 0;
  let bestLeft: number[] = [];
  let bestRight: number[] = [];
  const numFeats = X[0].length;
  const sumAll = indices.reduce((a, i) => a + grad[i], 0);
  const parentScore = (sumAll * sumAll) / indices.length;

  for (let f = 0; f < numFeats; f++) {
    const sortedVals = Array.from(new Set(indices.map((i) => X[i][f]))).sort((a, b) => a - b);
    const stride = Math.max(1, Math.floor(sortedVals.length / 12));
    for (let sIdx = 0; sIdx < sortedVals.length - 1; sIdx += stride) {
      const thr = (sortedVals[sIdx] + sortedVals[sIdx + 1]) * 0.5;
      const left: number[] = [];
      const right: number[] = [];
      let sumL = 0;
      let sumR = 0;
      for (const i of indices) {
        if (X[i][f] <= thr) {
          left.push(i);
          sumL += grad[i];
        } else {
          right.push(i);
          sumR += grad[i];
        }
      }
      if (left.length < minLeaf || right.length < minLeaf) continue;
      const gain = (sumL * sumL) / left.length + (sumR * sumR) / right.length - parentScore;
      if (gain > bestGain) {
        bestGain = gain;
        bestFeat = f;
        bestThr = thr;
        bestLeft = left;
        bestRight = right;
      }
    }
  }
  if (bestFeat === -1 || bestGain <= 1e-8) return { leaf: leafValue(indices) };
  return {
    featIdx: bestFeat,
    threshold: bestThr,
    left: fitPinballTree(X, bestLeft, grad, rawRes, quantile, depth + 1, maxDepth, minLeaf),
    right: fitPinballTree(X, bestRight, grad, rawRes, quantile, depth + 1, maxDepth, minLeaf),
  };
}

function evalTree(node: TreeNode, row: number[]): number {
  if (node.leaf !== undefined) return node.leaf;
  if ((row[node.featIdx ?? 0] ?? 0) <= (node.threshold ?? 0)) {
    return node.left ? evalTree(node.left, row) : 0;
  }
  return node.right ? evalTree(node.right, row) : 0;
}

function trainQuantileEnsemble(
  X: number[][],
  y: number[],
  quantile: number,
  nEstimators: number,
  lr: number,
  maxDepth: number,
): { base: number; trees: TreeNode[]; preds: number[] } {
  const sortedY = [...y].sort((a, b) => a - b);
  const base = quantileSorted(sortedY, quantile);
  const F = new Array<number>(y.length).fill(base);
  const trees: TreeNode[] = [];
  const allIdx = y.map((_, i) => i);

  for (let m = 0; m < nEstimators; m++) {
    const rawRes = y.map((yi, i) => yi - F[i]);
    // Negative gradient of Pinball loss: q if y >= F else (q - 1)
    const grad = rawRes.map((r) => (r >= 0 ? quantile : quantile - 1));
    const tree = fitPinballTree(X, allIdx, grad, rawRes, quantile, 0, maxDepth, 2);
    trees.push(tree);
    for (let i = 0; i < X.length; i++) F[i] += lr * evalTree(tree, X[i]);
  }
  return { base, trees, preds: F };
}

export function runRealQuantileGradientBoost(
  series: number[],
  horizonSteps: number,
  hp: { nEstimators?: number; learningRate?: number; maxDepth?: number; quantile?: number; lagOrder?: number } = {},
): ForecastOutput {
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);
  const lag = Math.max(2, Math.min(Math.floor(norm.length / 4), Math.round(hp.lagOrder ?? 6)));
  const nEst = Math.max(2, Math.min(40, Math.round(hp.nEstimators ?? 12)));
  const lr = Math.max(0.05, Math.min(0.8, Number(hp.learningRate ?? 0.25)));
  const maxDepth = Math.max(1, Math.min(3, Math.round(hp.maxDepth ?? 2)));
  const qMid = Math.max(0.1, Math.min(0.9, Number(hp.quantile ?? 0.5)));

  const X: number[][] = [];
  const y: number[] = [];
  for (let t = lag; t < norm.length; t++) {
    X.push(norm.slice(t - lag, t));
    y.push(norm[t]);
  }
  if (X.length < 4) {
    const last = series[series.length - 1] ?? 0;
    return {
      forecast: new Array(horizonSteps).fill(last),
      upper: new Array(horizonSteps).fill(last + std * 0.5),
      lower: new Array(horizonSteps).fill(last - std * 0.5),
      residuals: [],
    };
  }

  const mid = trainQuantileEnsemble(X, y, qMid, nEst, lr, maxDepth);
  const loM = trainQuantileEnsemble(X, y, 0.05, Math.max(4, Math.floor(nEst / 2)), lr, maxDepth);
  const hiM = trainQuantileEnsemble(X, y, 0.95, Math.max(4, Math.floor(nEst / 2)), lr, maxDepth);

  const residuals = y.map((yi, i) => (yi - mid.preds[i]) * std);
  const buf = [...norm];
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];

  for (let h = 0; h < horizonSteps; h++) {
    const row = buf.slice(-lag);
    const evalEns = (ens: { base: number; trees: TreeNode[] }) =>
      ens.base + ens.trees.reduce((acc, tr) => acc + lr * evalTree(tr, row), 0);
    const fMid = Math.max(-4.5, Math.min(4.5, evalEns(mid)));
    const fLo = Math.max(-4.5, Math.min(fMid, evalEns(loM)));
    const fHi = Math.max(fMid, Math.min(4.5, evalEns(hiM)));
    buf.push(fMid);

    const spreadScale = Math.sqrt(1 + 0.1 * h);
    const val = fMid * std + mean;
    const upVal = val + Math.max(std * 0.08, (fHi - fMid) * std) * spreadScale;
    const loVal = val - Math.max(std * 0.08, (fMid - fLo) * std) * spreadScale;
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number(upVal.toFixed(4)));
    lower.push(Number(loVal.toFixed(4)));
  }
  return { forecast, upper, lower, residuals };
}

// =========================================================================
// 8. REAL SEEDED ELM (True Seeded Random Matrix + Closed-Form Ridge)
// =========================================================================
export function runRealElm(
  series: number[],
  horizonSteps: number,
  hp: { hiddenUnits?: number; lagOrder?: number; ridgeLambda?: number; seed?: number; activation?: string } = {},
): ForecastOutput {
  const { mean, std } = meanAndStd(series);
  const norm = series.map((v) => (v - mean) / std);
  const lag = Math.max(2, Math.min(Math.floor(norm.length / 4), Math.round(hp.lagOrder ?? 6)));
  const H = Math.max(4, Math.min(32, Math.round(hp.hiddenUnits ?? 12)));
  const lam = Math.max(0.01, Math.min(10.0, Number(hp.ridgeLambda ?? 0.5)));
  const act = hp.activation === 'relu' ? relu : Math.tanh;
  const rng = createSeededRng(Math.round(hp.seed ?? 1337));

  const W: number[][] = Array.from({ length: H }, () =>
    Array.from({ length: lag }, () => randNormal(rng) * Math.sqrt(1 / lag)),
  );
  const biases = Array.from({ length: H }, () => (rng() - 0.5) * 0.6);

  const project = (lags: number[]): number[] => {
    const out = [1];
    for (let u = 0; u < H; u++) {
      let acc = biases[u];
      for (let j = 0; j < lag; j++) acc += W[u][j] * (lags[j] ?? 0);
      out.push(act(acc));
    }
    return out;
  };

  const X: number[][] = [];
  const y: number[] = [];
  for (let t = lag; t < norm.length; t++) {
    X.push(project(norm.slice(t - lag, t)));
    y.push(norm[t]);
  }
  const beta = X.length >= 3 ? solveRidge(X, y, lam) : new Array(H + 1).fill(0.05);
  const residuals = X.map((r, i) => (y[i] - r.reduce((a, x, j) => a + x * (beta[j] || 0), 0)) * std);
  const sigmaE = Math.max(meanAndStd(residuals).std, std * 0.04);

  const buf = [...norm];
  const forecast: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  for (let h = 0; h < horizonSteps; h++) {
    const feat = project(buf.slice(-lag));
    const predNorm = Math.max(-4.5, Math.min(4.5, feat.reduce((a, x, j) => a + x * (beta[j] || 0), 0)));
    buf.push(predNorm);
    const val = predNorm * std + mean;
    const margin = 1.96 * sigmaE * Math.sqrt(1 + 0.08 * h);
    forecast.push(Number(val.toFixed(4)));
    upper.push(Number((val + margin).toFixed(4)));
    lower.push(Number((val - margin).toFixed(4)));
  }
  return { forecast, upper, lower, residuals };
}
