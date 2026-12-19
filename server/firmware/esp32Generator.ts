import JSZip from 'jszip';
import type { DeploymentRecord, ModelRecord, ProjectRecord } from '../../src/types/foresense.ts';
import type { TrainedModelWeights } from '../engine/forecastEngine.ts';

function fmtFloat(value: number | null | undefined, fallback: number, decimals = 6): string {
  const raw = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const normalized = Object.is(raw, -0) ? 0 : raw;
  const fixed = normalized.toFixed(decimals);
  return fixed.includes('.') ? `${fixed}f` : `${fixed}.0f`;
}

function escapeCString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ');
}

function generateWindowCoeffs(length: number, mode: DeploymentRecord['windowing']): number[] {
  const nLen = Math.max(1, Math.min(512, length));
  const coeffs: number[] = [];
  for (let n = 0; n < nLen; n++) {
    if (mode === 'Hamming') {
      coeffs.push(0.54 - 0.46 * Math.cos((2 * Math.PI * n) / Math.max(1, nLen - 1)));
    } else if (mode === 'Hann') {
      coeffs.push(0.5 * (1 - Math.cos((2 * Math.PI * n) / Math.max(1, nLen - 1))));
    } else if (mode === 'Blackman') {
      const a0 = 0.42;
      const a1 = 0.5;
      const a2 = 0.08;
      coeffs.push(
        a0 -
          a1 * Math.cos((2 * Math.PI * n) / Math.max(1, nLen - 1)) +
          a2 * Math.cos((4 * Math.PI * n) / Math.max(1, nLen - 1)),
      );
    } else {
      coeffs.push(1.0);
    }
  }
  return coeffs;
}

export function estimateFirmwareFootprint(deployment: DeploymentRecord, weights: TrainedModelWeights | null) {
  const rec = weights?.recurrent;
  const weightCount = rec
    ? rec.Wx.length + rec.Wh.length + rec.b.length + rec.Wout.length + 1
    : weights?.weights.length ?? 15;
  const seasonalCount = rec ? 0 : weights?.seasonalProfile.length ?? 24;
  const bytesPerParam =
    deployment.quantization.startsWith('INT8')
      ? 1
      : deployment.quantization.startsWith('FP16')
        ? 2
        : 4;

  const baseFlashKb = deployment.targetMcu === 'ESP32-S3' ? 168 : 154;
  const dspKb = deployment.enableFastFft ? 16 : 8;
  const weightsKb = Math.ceil(((weightCount + seasonalCount) * bytesPerParam) / 1024);
  const totalFlashKb = baseFlashKb + dspKb + weightsKb;
  const maxFlashKb = 4096;

  const sramBaseKb = deployment.targetMcu === 'ESP32-S3' ? 32 : 42;
  const recSramKb = rec ? Math.ceil((rec.hiddenSize * 8 * 4) / 1024) : 0;
  const windowBufferKb = Math.ceil((deployment.horizonSteps * 4 + 2048) / 1024) + recSramKb;
  const totalSramKb = sramBaseKb + windowBufferKb;
  const maxSramKb = 512;

  const archOverhead = rec ? (rec.arch === 'lstm' ? 1.8 : 1.4) : 0;
  const latencyMs = Number(
    (
      (deployment.targetMcu === 'ESP32-S3'
        ? deployment.enableFastFft
          ? 2.3
          : 3.1
        : deployment.enableFastFft
          ? 4.8
          : 6.4) + archOverhead
    ).toFixed(1),
  );

  return {
    flashUsedKb: totalFlashKb,
    flashTotalKb: maxFlashKb,
    flashPct: Number(((totalFlashKb / maxFlashKb) * 100).toFixed(1)),
    sramUsedKb: totalSramKb,
    sramTotalKb: maxSramKb,
    sramPct: Number(((totalSramKb / maxSramKb) * 100).toFixed(1)),
    estimatedLatencyMs: latencyMs,
    accelerationLabel:
      deployment.targetMcu === 'ESP32-S3'
        ? 'Hardware Vector Accelerated'
        : 'Xtensa LX6 FPU Standard',
  };
}

export function buildFirmwareManifest(
  project: ProjectRecord,
  deployment: DeploymentRecord,
  model: ModelRecord | null,
  weights: TrainedModelWeights | null,
) {
  const footprint = estimateFirmwareFootprint(deployment, weights);
  const architecture =
    weights?.arch === 'lstm' || weights?.arch === 'gru'
      ? weights.arch
      : 'ridge_ar';
  return {
    schema: 'forecastics.edge.firmware/v1',
    generatedAt: new Date().toISOString(),
    project: {
      id: project.id,
      slug: project.slug,
      name: project.name,
      samplingRateHz: project.samplingRateHz,
      windowSize: project.windowSize,
    },
    model: model
      ? {
          version: model.version,
          architecture,
          mae: model.mae,
          rmse: model.rmse,
          mape: model.mape,
          accuracyPct: model.accuracyPct,
          trainedAt: model.trainedAt,
          ...(weights?.recurrent
            ? {
                hiddenSize: weights.recurrent.hiddenSize,
                seqLen: weights.recurrent.seqLen,
                epochsTrained: weights.recurrent.epochsTrained,
                finalLoss: weights.recurrent.finalLoss,
              }
            : {}),
        }
      : null,
    target: {
      mcu: deployment.targetMcu,
      quantization: deployment.quantization,
      enableFastFft: deployment.enableFastFft,
      windowing: deployment.windowing,
      horizonSteps: deployment.horizonSteps,
    },
    footprint,
  };
}

export async function buildEsp32FirmwareZip(
  project: ProjectRecord,
  deployment: DeploymentRecord,
  model: ModelRecord | null,
  weights: TrainedModelWeights | null,
): Promise<Buffer> {
  const zip = new JSZip();
  const safeName = project.slug.replace(/[^a-z0-9_]/gi, '_') || 'forecastics_edge';

  const wArr =
    weights?.weights && weights.weights.length >= 4
      ? weights.weights.map((v) => (Number.isFinite(v) ? v : 0))
      : [0, 0.72, 0.18, 0.05, 0.02, 0.01, 0.01];
  const int8Arr =
    weights?.quantizedInt8 && weights.quantizedInt8.length === wArr.length
      ? weights.quantizedInt8.map((v) => Math.max(-127, Math.min(127, Math.round(v))))
      : wArr.map((w) => Math.max(-127, Math.min(127, Math.round(w * 100))));

  const seasonal = (weights?.seasonalProfile ?? []).map((v) => (Number.isFinite(v) ? v : 0));
  const boundedWindowSize = Math.max(8, Math.min(512, Math.round(project.windowSize || 168)));
  const boundedHorizonSteps = Math.max(1, Math.min(168, Math.round(deployment.horizonSteps || 24)));
  const boundedLagCount = Math.max(
    1,
    Math.min(32, Math.round(weights?.lagCount ?? Math.max(1, wArr.length - 3))),
  );
  const seasonalPeriod = Math.max(1, Math.round(weights?.seasonalPeriod ?? 24));
  const safeStd = weights?.std && Number.isFinite(weights.std) && Math.abs(weights.std) > 1e-6 ? weights.std : 1.0;
  const safeResidualStd =
    weights?.residualStd && Number.isFinite(weights.residualStd) && weights.residualStd > 0
      ? weights.residualStd
      : 0.25;
  const safeQuantScale =
    weights?.quantScale && Number.isFinite(weights.quantScale) && Math.abs(weights.quantScale) > 1e-7
      ? weights.quantScale
      : 0.01;
  const quantMode = deployment.quantization.startsWith('INT8')
    ? 1
    : deployment.quantization.startsWith('FP16')
      ? 2
      : 0;

  const rec =
    weights?.recurrent && (weights.arch === 'lstm' || weights.arch === 'gru')
      ? weights.recurrent
      : null;
  const archName = rec ? rec.arch : 'ridge_ar';
  const windowCoeffs = generateWindowCoeffs(Math.min(64, boundedWindowSize), deployment.windowing);

  const recHeaderBlock = rec
    ? `
#define FORESENSE_MODEL_ARCH "${rec.arch}"
#define FORESENSE_IS_RECURRENT 1
#define FORESENSE_REC_HIDDEN ${rec.hiddenSize}u
#define FORESENSE_REC_SEQ_LEN ${rec.seqLen}u
#define FORESENSE_REC_INPUT_DIM ${rec.inputDim}u
#define FORESENSE_REC_GATES ${rec.arch === 'lstm' ? 4 : 3}u
#define FORESENSE_REC_DAMPING ${fmtFloat(rec.damping, 0.03)}
#define FORESENSE_REC_BOUT ${fmtFloat(rec.bout, 0.0)}

static const float FORESENSE_REC_WX[${rec.Wx.length}] = {
  ${rec.Wx.map((v) => fmtFloat(v, 0.0)).join(', ')}
};
static const float FORESENSE_REC_WH[${rec.Wh.length}] = {
  ${rec.Wh.map((v) => fmtFloat(v, 0.0)).join(', ')}
};
static const float FORESENSE_REC_B[${rec.b.length}] = {
  ${rec.b.map((v) => fmtFloat(v, 0.0)).join(', ')}
};
static const float FORESENSE_REC_WOUT[${rec.Wout.length}] = {
  ${rec.Wout.map((v) => fmtFloat(v, 0.0)).join(', ')}
};
`
    : `
#define FORESENSE_MODEL_ARCH "ridge_ar"
#define FORESENSE_IS_RECURRENT 0
`;

  const headerCode = `#pragma once
// Generated by Forecastics Edge Compiler
// Project: ${escapeCString(project.name)} (${escapeCString(project.slug)})
// Architecture: ${archName}
// Target MCU: ${escapeCString(deployment.targetMcu)} | Quantization: ${escapeCString(deployment.quantization)}

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

#define FORESENSE_PROJECT_SLUG "${escapeCString(project.slug)}"
#define FORESENSE_MODEL_VERSION "${escapeCString(model?.version || 'untrained-v0')}"
#define FORESENSE_TARGET_MCU "${escapeCString(deployment.targetMcu)}"
#define FORESENSE_FS_HZ ${fmtFloat(project.samplingRateHz, 1.0)}
#define FORESENSE_WINDOW_SIZE ${boundedWindowSize}u
#define FORESENSE_HORIZON_STEPS ${boundedHorizonSteps}u
#define FORESENSE_LAG_COUNT ${boundedLagCount}u
#define FORESENSE_SEASONAL_PERIOD ${seasonalPeriod}u
#define FORESENSE_SEASONAL_COUNT ${seasonal.length}u
#define FORESENSE_WEIGHT_COUNT ${wArr.length}u
#define FORESENSE_DSP_WINDOW_LEN ${windowCoeffs.length}u
#define FORESENSE_MEAN ${fmtFloat(rec ? rec.mean : weights?.mean, 0.0)}
#define FORESENSE_STD ${fmtFloat(rec ? Math.max(rec.std, 1e-6) : safeStd, 1.0)}
#define FORESENSE_RESIDUAL_STD ${fmtFloat(rec ? Math.max(rec.residualStd, 1e-6) : safeResidualStd, 0.25)}
#define FORESENSE_QUANT_SCALE ${fmtFloat(safeQuantScale, 0.01, 8)}
#define FORESENSE_QUANT_MODE ${quantMode}
#define FORESENSE_USE_ESP_DSP ${deployment.enableFastFft ? 1 : 0}
${recHeaderBlock}
static const int8_t FORESENSE_WEIGHTS_INT8[FORESENSE_WEIGHT_COUNT] = {
  ${int8Arr.join(', ')}
};

static const float FORESENSE_WEIGHTS_FP32[FORESENSE_WEIGHT_COUNT] = {
  ${wArr.map((v) => fmtFloat(v, 0.0)).join(', ')}
};

static const float FORESENSE_SEASONAL_PROFILE[${Math.max(1, seasonal.length)}] = {
  ${seasonal.length ? seasonal.map((v) => fmtFloat(v, 0.0, 5)).join(', ') : '0.0f'}
};

static const float FORESENSE_DSP_WINDOW[FORESENSE_DSP_WINDOW_LEN] = {
  ${windowCoeffs.map((v) => fmtFloat(v, 1.0, 5)).join(', ')}
};

void foresense_apply_window(float* samples, size_t len);

// Returns 0 on success, -1 on invalid pointer/length, -2 if non-finite inputs were sanitized
int foresense_predict(
  const float* history,
  size_t history_len,
  float* forecast_out,
  float* ci_upper_out,
  float* ci_lower_out
);

#ifdef __cplusplus
}
#endif
`;

  const cppCode = rec
    ? `#if __has_include("foresense_model.h")
#include "foresense_model.h"
#else
#include "../include/foresense_model.h"
#endif

#include <math.h>
#include <string.h>

static float fs_sigmoid(float x) {
  if (x > 20.0f) return 1.0f;
  if (x < -20.0f) return 0.0f;
  return 1.0f / (1.0f + expf(-x));
}

void foresense_apply_window(float* samples, size_t len) {
  if (!samples || len == 0) return;
  for (size_t i = 0; i < len; i++) {
    size_t w_idx = (i * FORESENSE_DSP_WINDOW_LEN) / len;
    if (w_idx >= FORESENSE_DSP_WINDOW_LEN) w_idx = FORESENSE_DSP_WINDOW_LEN - 1;
    samples[i] *= FORESENSE_DSP_WINDOW[w_idx];
  }
}

int foresense_predict(
  const float* history,
  size_t history_len,
  float* forecast_out,
  float* ci_upper_out,
  float* ci_lower_out
) {
  if (!history || !forecast_out || history_len == 0) {
    return -1;
  }

  static float ring[FORESENSE_WINDOW_SIZE + FORESENSE_HORIZON_STEPS];
  const float safe_std = (FORESENSE_STD > 1e-6f || FORESENSE_STD < -1e-6f) ? FORESENSE_STD : 1.0f;
  const size_t safe_period = (FORESENSE_SEASONAL_PERIOD > 0u) ? FORESENSE_SEASONAL_PERIOD : 1u;

  size_t copy_len = history_len < FORESENSE_WINDOW_SIZE ? history_len : FORESENSE_WINDOW_SIZE;
  size_t offset = history_len > copy_len ? history_len - copy_len : 0u;
  int sanitized = 0;

  for (size_t i = 0; i < copy_len; i++) {
    float sample = history[offset + i];
    if (!isfinite(sample)) {
      sample = FORESENSE_MEAN;
      sanitized = 1;
    }
    ring[i] = (sample - FORESENSE_MEAN) / safe_std;
  }

  for (size_t h_idx = 0; h_idx < FORESENSE_HORIZON_STEPS; h_idx++) {
    float h_state[FORESENSE_REC_HIDDEN];
    float c_state[FORESENSE_REC_HIDDEN];
    memset(h_state, 0, sizeof(h_state));
    memset(c_state, 0, sizeof(c_state));

    size_t start_t = history_len + h_idx - FORESENSE_REC_SEQ_LEN;
    for (size_t s = 0; s < FORESENSE_REC_SEQ_LEN; s++) {
      size_t cur_len = copy_len + h_idx;
      float y_val = (cur_len + s >= FORESENSE_REC_SEQ_LEN)
        ? ring[cur_len + s - FORESENSE_REC_SEQ_LEN]
        : 0.0f;
      float phase = (2.0f * 3.14159265f * (float)(start_t + s)) / (float)safe_period;
      float x[3] = { y_val, sinf(phase), cosf(phase) };

      float h_next[FORESENSE_REC_HIDDEN];
      float c_next[FORESENSE_REC_HIDDEN];
${
        rec.arch === 'lstm'
          ? `      for (size_t u = 0; u < FORESENSE_REC_HIDDEN; u++) {
        float pre[4] = {0.0f, 0.0f, 0.0f, 0.0f};
        for (size_t g = 0; g < 4; g++) {
          float acc = FORESENSE_REC_B[g * FORESENSE_REC_HIDDEN + u];
          size_t wx_base = (g * FORESENSE_REC_HIDDEN + u) * FORESENSE_REC_INPUT_DIM;
          for (size_t k = 0; k < 3; k++) acc += FORESENSE_REC_WX[wx_base + k] * x[k];
          size_t wh_base = (g * FORESENSE_REC_HIDDEN + u) * FORESENSE_REC_HIDDEN;
          for (size_t j = 0; j < FORESENSE_REC_HIDDEN; j++) acc += FORESENSE_REC_WH[wh_base + j] * h_state[j];
          pre[g] = acc;
        }
        float i_g = fs_sigmoid(pre[0]);
        float f_g = fs_sigmoid(pre[1]);
        float g_g = tanhf(pre[2]);
        float o_g = fs_sigmoid(pre[3]);
        c_next[u] = f_g * c_state[u] + i_g * g_g;
        h_next[u] = o_g * tanhf(c_next[u]);
      }`
          : `      float z_g[FORESENSE_REC_HIDDEN];
      float r_g[FORESENSE_REC_HIDDEN];
      float a_g[FORESENSE_REC_HIDDEN];
      for (size_t u = 0; u < FORESENSE_REC_HIDDEN; u++) {
        float sz = FORESENSE_REC_B[u];
        float sr = FORESENSE_REC_B[FORESENSE_REC_HIDDEN + u];
        for (size_t k = 0; k < 3; k++) {
          sz += FORESENSE_REC_WX[u * 3 + k] * x[k];
          sr += FORESENSE_REC_WX[(FORESENSE_REC_HIDDEN + u) * 3 + k] * x[k];
        }
        for (size_t j = 0; j < FORESENSE_REC_HIDDEN; j++) {
          sz += FORESENSE_REC_WH[u * FORESENSE_REC_HIDDEN + j] * h_state[j];
          sr += FORESENSE_REC_WH[(FORESENSE_REC_HIDDEN + u) * FORESENSE_REC_HIDDEN + j] * h_state[j];
        }
        z_g[u] = fs_sigmoid(sz);
        r_g[u] = fs_sigmoid(sr);
        a_g[u] = r_g[u] * h_state[u];
      }
      for (size_t u = 0; u < FORESENSE_REC_HIDDEN; u++) {
        float sn = FORESENSE_REC_B[2 * FORESENSE_REC_HIDDEN + u];
        for (size_t k = 0; k < 3; k++) sn += FORESENSE_REC_WX[(2 * FORESENSE_REC_HIDDEN + u) * 3 + k] * x[k];
        for (size_t j = 0; j < FORESENSE_REC_HIDDEN; j++) sn += FORESENSE_REC_WH[(2 * FORESENSE_REC_HIDDEN + u) * FORESENSE_REC_HIDDEN + j] * a_g[j];
        float n_val = tanhf(sn);
        h_next[u] = (1.0f - z_g[u]) * h_state[u] + z_g[u] * n_val;
        c_next[u] = 0.0f;
      }`
      }
      memcpy(h_state, h_next, sizeof(h_state));
      memcpy(c_state, c_next, sizeof(c_state));
    }

    size_t tail = copy_len + h_idx;
    float last_v = tail >= 1 ? ring[tail - 1] : 0.0f;
    float prev_v = tail >= 2 ? ring[tail - 2] : last_v;
    float prev2_v = tail >= 3 ? ring[tail - 3] : prev_v;

    float delta_pred = FORESENSE_REC_BOUT;
    for (size_t u = 0; u < FORESENSE_REC_HIDDEN; u++) delta_pred += FORESENSE_REC_WOUT[u] * h_state[u];
    delta_pred += FORESENSE_REC_WOUT[FORESENSE_REC_HIDDEN] * (last_v - prev_v);
    delta_pred += FORESENSE_REC_WOUT[FORESENSE_REC_HIDDEN + 1] * (prev_v - prev2_v);
    if (!isfinite(delta_pred)) { delta_pred = 0.0f; sanitized = 1; }
    if (delta_pred > 1.0f) delta_pred = 1.0f;
    if (delta_pred < -1.0f) delta_pred = -1.0f;

    float next_norm = last_v + expf(-FORESENSE_REC_DAMPING * (float)h_idx) * delta_pred;
    if (next_norm > 4.5f) next_norm = 4.5f;
    if (next_norm < -4.5f) next_norm = -4.5f;
    ring[tail] = next_norm;

    float val = next_norm * safe_std + FORESENSE_MEAN;
    float margin = 1.96f * FORESENSE_RESIDUAL_STD * sqrtf(1.0f + 0.35f * (float)h_idx);
    forecast_out[h_idx] = val;
    if (ci_upper_out) ci_upper_out[h_idx] = val + margin;
    if (ci_lower_out) ci_lower_out[h_idx] = val - margin;
  }

  return sanitized ? -2 : 0;
}
`
    : `#if __has_include("foresense_model.h")
#include "foresense_model.h"
#else
#include "../include/foresense_model.h"
#endif

#include <math.h>
#include <string.h>

#if defined(CONFIG_IDF_TARGET_ESP32S3) && FORESENSE_USE_ESP_DSP && __has_include("esp_dsp.h")
#include "esp_dsp.h"
#define FORESENSE_HAVE_ESP_DSP 1
#else
#define FORESENSE_HAVE_ESP_DSP 0
#endif

static float dot_product_fp32(const float* a, const float* b, size_t len) {
#if FORESENSE_HAVE_ESP_DSP
  float out = 0.0f;
  dsps_dotprod_f32(a, b, &out, (int)len);
  return out;
#else
  float sum = 0.0f;
  for (size_t i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
#endif
}

static float dot_product_int8(const float* feat, const int8_t* q_weights, float scale, size_t len) {
  float sum = 0.0f;
  for (size_t i = 0; i < len; i++) {
    sum += feat[i] * ((float)q_weights[i] * scale);
  }
  return sum;
}

void foresense_apply_window(float* samples, size_t len) {
  if (!samples || len == 0) return;
  for (size_t i = 0; i < len; i++) {
    size_t w_idx = (i * FORESENSE_DSP_WINDOW_LEN) / len;
    if (w_idx >= FORESENSE_DSP_WINDOW_LEN) w_idx = FORESENSE_DSP_WINDOW_LEN - 1;
    samples[i] *= FORESENSE_DSP_WINDOW[w_idx];
  }
}

int foresense_predict(
  const float* history,
  size_t history_len,
  float* forecast_out,
  float* ci_upper_out,
  float* ci_lower_out
) {
  if (!history || !forecast_out || history_len == 0) {
    return -1;
  }

  // Static working buffer avoids overflowing FreeRTOS 8 KB task stacks on ESP32
  static float ring[FORESENSE_WINDOW_SIZE + FORESENSE_HORIZON_STEPS];
  const float safe_std = (FORESENSE_STD > 1e-6f || FORESENSE_STD < -1e-6f) ? FORESENSE_STD : 1.0f;
  const size_t safe_period = (FORESENSE_SEASONAL_PERIOD > 0u) ? FORESENSE_SEASONAL_PERIOD : 1u;

  size_t copy_len = history_len < FORESENSE_WINDOW_SIZE ? history_len : FORESENSE_WINDOW_SIZE;
  size_t offset = history_len > copy_len ? history_len - copy_len : 0u;
  int sanitized = 0;

  for (size_t i = 0; i < copy_len; i++) {
    float sample = history[offset + i];
    if (!isfinite(sample)) {
      sample = FORESENSE_MEAN;
      sanitized = 1;
    }
    float seasonal = 0.0f;
    if (FORESENSE_SEASONAL_COUNT > 0u) {
      seasonal = FORESENSE_SEASONAL_PROFILE[(offset + i) % FORESENSE_SEASONAL_COUNT];
    }
    ring[i] = (sample - seasonal - FORESENSE_MEAN) / safe_std;
  }

  const size_t feat_len = FORESENSE_LAG_COUNT + 3u;
  float feat[FORESENSE_LAG_COUNT + 3u];
  size_t w_len = feat_len < FORESENSE_WEIGHT_COUNT ? feat_len : FORESENSE_WEIGHT_COUNT;

  for (size_t h = 0; h < FORESENSE_HORIZON_STEPS; h++) {
    size_t t = history_len + h;
    feat[0] = 1.0f;
    for (size_t k = 1u; k <= FORESENSE_LAG_COUNT; k++) {
      size_t idx = copy_len + h;
      feat[k] = (idx >= k) ? ring[idx - k] : 0.0f;
    }
    float phase = (2.0f * 3.14159265f * (float)t) / (float)safe_period;
    feat[FORESENSE_LAG_COUNT + 1u] = sinf(phase);
    feat[FORESENSE_LAG_COUNT + 2u] = cosf(phase);

    float next_norm = 0.0f;
    if (FORESENSE_QUANT_MODE == 1) {
      next_norm = dot_product_int8(feat, FORESENSE_WEIGHTS_INT8, FORESENSE_QUANT_SCALE, w_len);
    } else {
      next_norm = dot_product_fp32(feat, FORESENSE_WEIGHTS_FP32, w_len);
    }

    if (!isfinite(next_norm)) {
      next_norm = 0.0f;
      sanitized = 1;
    }
    if (next_norm > 4.5f) next_norm = 4.5f;
    if (next_norm < -4.5f) next_norm = -4.5f;
    ring[copy_len + h] = next_norm;

    float seasonal = 0.0f;
    if (FORESENSE_SEASONAL_COUNT > 0u) {
      seasonal = FORESENSE_SEASONAL_PROFILE[t % FORESENSE_SEASONAL_COUNT];
    }
    float val = next_norm * safe_std + FORESENSE_MEAN + seasonal;
    float margin = 1.96f * FORESENSE_RESIDUAL_STD * sqrtf(1.0f + 0.08f * (float)h);
    forecast_out[h] = val;
    if (ci_upper_out) ci_upper_out[h] = val + margin;
    if (ci_lower_out) ci_lower_out[h] = val - margin;
  }

  return sanitized ? -2 : 0;
}
`;

  const exampleIno = `#include <Arduino.h>
#include "foresense_model.h"

float sample_window[FORESENSE_WINDOW_SIZE] = {0};
float forecast[FORESENSE_HORIZON_STEPS] = {0};
float ci_upper[FORESENSE_HORIZON_STEPS] = {0};
float ci_lower[FORESENSE_HORIZON_STEPS] = {0};

void setup() {
  Serial.begin(921600);
  delay(200);
  for (size_t i = 0; i < FORESENSE_WINDOW_SIZE; i++) {
    sample_window[i] = FORESENSE_MEAN;
  }
  Serial.println("Forecastics Edge Inference Ready (" FORESENSE_TARGET_MCU ")");
}

void loop() {
  // Replace sample_window entries with latest ADC / I2C / UART sensor readings
  int rc = foresense_predict(sample_window, FORESENSE_WINDOW_SIZE, forecast, ci_upper, ci_lower);
  if (rc >= 0) {
    Serial.print("{\\"forecast_next\\":");
    Serial.print(forecast[0], 3);
    Serial.print(",\\"ci_upper\\":");
    Serial.print(ci_upper[0], 3);
    Serial.print(",\\"ci_lower\\":");
    Serial.print(ci_lower[0], 3);
    Serial.println("}");
  } else {
    Serial.print("{\\"error_code\\":");
    Serial.print(rc);
    Serial.println("}");
  }
  delay(1000);
}
`;

  const platformioIni = `; PlatformIO configuration generated by Forecastics Edge Compiler
[env:${deployment.targetMcu === 'ESP32-S3' ? 'esp32-s3-devkitc-1' : 'esp32dev'}]
platform = espressif32
board = ${deployment.targetMcu === 'ESP32-S3' ? 'esp32-s3-devkitc-1' : 'esp32dev'}
framework = arduino
monitor_speed = 921600
build_flags =
  -Iinclude
  -O2
`;

  const libraryProps = `name=${safeName}_edge
version=${(model?.version || '1.0.0').replace(/^v/i, '')}
author=Forecastics Studio
maintainer=Forecastics Edge Compiler
sentence=Calibrated edge signal forecasting pipeline for ${deployment.targetMcu}
paragraph=Self-contained C/C++ forecasting and DSP windowing runtime compiled for ${project.name}.
category=Signal Processing
architectures=esp32
includes=foresense_model.h
`;

  const manifest = buildFirmwareManifest(project, deployment, model, weights);
  const weightsBin = Buffer.from(Int8Array.from(int8Arr).buffer);

  zip.file(`${safeName}_edge/include/foresense_model.h`, headerCode);
  zip.file(`${safeName}_edge/src/foresense_inference.cpp`, cppCode);
  zip.file(`${safeName}_edge/examples/main/main.ino`, exampleIno);
  zip.file(`${safeName}_edge/platformio.ini`, platformioIni);
  zip.file(`${safeName}_edge/library.properties`, libraryProps);
  zip.file(
    `${safeName}_edge/CMakeLists.txt`,
    `idf_component_register(SRCS "src/foresense_inference.cpp" INCLUDE_DIRS "include")\n`,
  );
  zip.file(`${safeName}_edge/manifest.json`, JSON.stringify(manifest, null, 2));
  zip.file(`${safeName}_edge/weights.bin`, weightsBin);

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
