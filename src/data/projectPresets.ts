import { NODE_CATALOG } from './nodeCatalog';
import type {
  PipelineEdge,
  PipelineNode,
  ProjectCategory,
  ProjectStatus,
} from '../types/foresense';

export const OPEN_METEO_WEATHER_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=52.52&longitude=13.41&hourly=temperature_2m,relative_humidity_2m,dew_point_2m,apparent_temperature,wind_speed_10m,shortwave_radiation,surface_pressure,soil_moisture_0_to_1cm,precipitation,cloud_cover&past_days=5&forecast_days=1';
export const OPEN_METEO_AQ_URL =
  'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=52.52&longitude=13.41&hourly=pm2_5,pm10,nitrogen_dioxide,ozone&past_days=5&forecast_days=1';
export const OPEN_METEO_FLOOD_URL =
  'https://flood-api.open-meteo.com/v1/flood?latitude=51.51&longitude=-0.13&daily=river_discharge&past_days=90&forecast_days=7';

export type PresetDataSourceKey =
  | 'meteo'
  | 'aq'
  | 'flood'
  | 'mqtt'
  | 'modbus'
  | 'serial'
  | 'webhook'
  | 'csv';

export interface ProjectPresetSpec {
  id: string;
  name: string;
  description: string;
  category: ProjectCategory;
  status: ProjectStatus;
  samplingRateHz: number;
  windowSize: number;
  windowUnit: string;
  modelSummary: string;
  sourceLabel: string;
  horizonSteps: number;
  targetMcu: 'ESP32' | 'ESP32-S3';
  apiActive?: boolean;
  liveFeedUrl?: string;
  liveJsonPath?: string;
  calibrationFeedUrl?: string;
  calibrationJsonPath?: string;
  preferredSourceKey: PresetDataSourceKey;
  buildGraph: (dsIds?: Partial<Record<PresetDataSourceKey, number>>) => {
    nodes: PipelineNode[];
    edges: PipelineEdge[];
  };
}

function buildNode(
  id: string,
  blockType: string,
  x: number,
  y: number,
  overrides?: {
    label?: string;
    subtitle?: string;
    dataSourceId?: number;
    params?: Record<string, string | number | boolean>;
  },
): PipelineNode {
  const spec = NODE_CATALOG.find((n) => n.blockType === blockType);
  if (!spec) {
    throw new Error(`Unknown blockType in projectPresets: ${blockType}`);
  }
  return {
    id,
    type: 'signalNode',
    position: { x, y },
    data: {
      label: overrides?.label || spec.label,
      subtitle: overrides?.subtitle || spec.defaultSubtitle,
      blockType: spec.blockType,
      category: spec.category,
      badge: spec.badge,
      dataSourceId: overrides?.dataSourceId,
      params: {
        ...spec.defaultParams,
        ...(overrides?.params || {}),
      },
    },
  };
}

function link(source: string, target: string): PipelineEdge {
  return {
    id: `e_${source}_${target}`,
    source,
    target,
    animated: false,
  };
}

function buildLinearTwoBranch(params: {
  dsId?: number;
  srcBlock: string;
  srcLabel: string;
  srcSubtitle: string;
  srcParams?: Record<string, string | number | boolean>;
  prep1: string;
  prep1Params?: Record<string, string | number | boolean>;
  prep2: string;
  prep2Params?: Record<string, string | number | boolean>;
  modelBlock: string;
  modelParams?: Record<string, string | number | boolean>;
  postPrimary: string;
  postPrimaryParams?: Record<string, string | number | boolean>;
  postSecondary: string;
  postSecondaryParams?: Record<string, string | number | boolean>;
}): { nodes: PipelineNode[]; edges: PipelineEdge[] } {
  const nSrc = buildNode('n1', params.srcBlock, 40, 150, {
    label: params.srcLabel,
    subtitle: params.srcSubtitle,
    dataSourceId: params.dsId,
    params: params.srcParams,
  });
  const nP1 = buildNode('n2', params.prep1, 300, 150, { params: params.prep1Params });
  const nP2 = buildNode('n3', params.prep2, 560, 150, { params: params.prep2Params });
  const nM = buildNode('n4', params.modelBlock, 820, 150, { params: params.modelParams });
  const nOut1 = buildNode('n5', params.postPrimary, 1080, 60, { params: params.postPrimaryParams });
  const nOut2 = buildNode('n6', params.postSecondary, 1080, 240, {
    params: params.postSecondaryParams,
  });

  return {
    nodes: [nSrc, nP1, nP2, nM, nOut1, nOut2],
    edges: [
      link('n1', 'n2'),
      link('n2', 'n3'),
      link('n3', 'n4'),
      link('n4', 'n5'),
      link('n4', 'n6'),
    ],
  };
}

export const PROJECT_PRESETS: ProjectPresetSpec[] = [
  // 1. Climate & Weather
  {
    id: 'weather-station-temperature',
    name: 'Weather_Station_Temperature_Forecast',
    description:
      'Hourly temperature feed decomposed by 24h seasonal cycle, windowed into LSTM + 95% residual confidence bounds with MAD/CUSUM drift monitoring.',
    category: 'Climate & Weather',
    status: 'Deployed API',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'Seasonal Detrend + LSTM + 95% CI',
    sourceLabel: 'Open-Meteo Weather API',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    apiActive: true,
    liveFeedUrl: OPEN_METEO_WEATHER_URL,
    liveJsonPath: 'hourly.temperature_2m',
    preferredSourceKey: 'meteo',
    buildGraph: (ds = {}) => ({
      nodes: [
        buildNode('n1', 'weather_api_stream', 40, 150, {
          label: 'Open-Meteo Temp Feed',
          subtitle: 'hourly.temperature_2m (°C)',
          dataSourceId: ds.meteo,
          params: { url: OPEN_METEO_WEATHER_URL, jsonPath: 'hourly.temperature_2m' },
        }),
        buildNode('n2', 'sliding_window', 290, 150, {
          params: { windowSize: 96, hopSize: 12 },
        }),
        buildNode('n3', 'seasonal_detrend', 540, 150, {
          params: { period: 24 },
        }),
        buildNode('n4', 'lstm_forecast', 790, 150, {
          params: { horizonSteps: 24 },
        }),
        buildNode('n5', 'confidence_estimator', 1050, 60, {
          params: { confidenceLevel: 0.95 },
        }),
        buildNode('n6', 'live_forecast_scope', 1310, 60),
        buildNode('n7', 'residual_drift_monitor', 1050, 240, {
          params: { zThreshold: 3.5, cusumK: 0.75, cusumH: 5.0 },
        }),
      ],
      edges: [
        link('n1', 'n2'),
        link('n2', 'n3'),
        link('n3', 'n4'),
        link('n4', 'n5'),
        link('n5', 'n6'),
        link('n4', 'n7'),
      ],
    }),
  },

  // 2. Climate & Weather
  {
    id: 'coastal-barometric-pressure',
    name: 'Coastal_Barometric_Pressure_Forecast',
    description:
      'MQTT barometric telemetry despiked via Hampel MAD, linearly detrended, forecast with BIC Auto-ARIMA, and monitored with Page-Hinkley sequential change detection.',
    category: 'Climate & Weather',
    status: 'ESP32-S3 Ready',
    samplingRateHz: 1,
    windowSize: 128,
    windowUnit: 'hrs',
    modelSummary: 'Hampel + Detrend + Auto-ARIMA',
    sourceLabel: 'MQTT Broker',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    calibrationFeedUrl: OPEN_METEO_WEATHER_URL,
    calibrationJsonPath: 'hourly.surface_pressure',
    preferredSourceKey: 'mqtt',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.mqtt,
        srcBlock: 'mqtt_stream',
        srcLabel: 'MQTT Barometer Stream',
        srcSubtitle: 'weather/station/pressure',
        srcParams: { topic: 'weather/station/pressure', unit: 'hPa' },
        prep1: 'hampel_despiker',
        prep2: 'linear_detrend',
        modelBlock: 'auto_arima',
        modelParams: { horizonSteps: 24, maxP: 8 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'page_hinkley_drift',
      }),
  },

  // 3. Climate & Weather
  {
    id: 'solar-irradiance-yield',
    name: 'Solar_Irradiance_Yield_Forecast',
    description:
      'Modbus TCP pyranometer register stream smoothed via Savitzky-Golay polynomial filtering, MinMax scaled, and forecast with GRU + physical domain bounds [0..1200 W/m²].',
    category: 'Climate & Weather',
    status: 'Draft',
    samplingRateHz: 1,
    windowSize: 144,
    windowUnit: 'hrs',
    modelSummary: 'Savitzky-Golay + GRU Forecast',
    sourceLabel: 'Modbus TCP',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    calibrationFeedUrl: OPEN_METEO_WEATHER_URL,
    calibrationJsonPath: 'hourly.shortwave_radiation',
    preferredSourceKey: 'modbus',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.modbus,
        srcBlock: 'modbus_tcp',
        srcLabel: 'Modbus Pyranometer',
        srcSubtitle: '192.168.10.45:502 | 0x4001',
        prep1: 'savitzky_golay',
        prep2: 'minmax_scaler',
        modelBlock: 'gru_forecast',
        modelParams: { horizonSteps: 24 },
        postPrimary: 'horizon_clipper',
        postPrimaryParams: { minOutput: 0, maxOutput: 1200 },
        postSecondary: 'threshold_alert',
        postSecondaryParams: { minValue: 0, maxValue: 1350, maxSlewRate: 250 },
      }),
  },

  // 4. Climate & Weather
  {
    id: 'berlin-wind-gust-spectral',
    name: 'Berlin_Wind_Gust_Spectral_Predictor',
    description:
      'Open-Meteo wind speed conditioned with 2nd-order Butterworth low-pass + DFT spectral band energy, predicted by Dilated Temporal CNN + Peak/Trough swing analysis.',
    category: 'Climate & Weather',
    status: 'Deployed API',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'Butterworth + DFT + Temporal CNN',
    sourceLabel: 'Open-Meteo Weather API',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    apiActive: true,
    liveFeedUrl: OPEN_METEO_WEATHER_URL,
    liveJsonPath: 'hourly.wind_speed_10m',
    preferredSourceKey: 'meteo',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.meteo,
        srcBlock: 'weather_api_stream',
        srcLabel: 'Open-Meteo Wind Speed',
        srcSubtitle: 'hourly.wind_speed_10m (km/h)',
        srcParams: { url: OPEN_METEO_WEATHER_URL, jsonPath: 'hourly.wind_speed_10m' },
        prep1: 'butterworth_lowpass',
        prep2: 'fft_band_energy',
        modelBlock: 'temporal_cnn',
        modelParams: { horizonSteps: 24, dilation: 2 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'peak_trough_analyzer',
      }),
  },

  // 5. Climate & Weather
  {
    id: 'airport-metar-dewpoint',
    name: 'Airport_Metar_DewPoint_Webhook',
    description:
      'Inbound HTTP webhook telemetry zero-centered and first-differenced for Prophet changepoint Fourier ridge forecasting with C0 horizon smoothing and R² evaluation.',
    category: 'Climate & Weather',
    status: 'Draft',
    samplingRateHz: 0.016,
    windowSize: 72,
    windowUnit: 'hrs',
    modelSummary: 'Diff(I=1) + Prophet Fourier Ridge',
    sourceLabel: 'HTTP Webhook',
    horizonSteps: 24,
    targetMcu: 'ESP32',
    calibrationFeedUrl: OPEN_METEO_WEATHER_URL,
    calibrationJsonPath: 'hourly.dew_point_2m',
    preferredSourceKey: 'webhook',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.webhook,
        srcBlock: 'http_in',
        srcLabel: 'METAR Webhook In',
        srcSubtitle: 'POST /api/v1/ingest/:slug',
        prep1: 'dc_offset_removal',
        prep2: 'first_difference',
        modelBlock: 'prophet_forecast',
        modelParams: { horizonSteps: 24, changepoints: 6 },
        postPrimary: 'forecast_smoother',
        postSecondary: 'prediction_metrics_evaluator',
      }),
  },

  // 6. Ambient & Environment
  {
    id: 'urban-pm25-air-quality',
    name: 'Urban_PM25_Air_Quality_Forecast',
    description:
      'CAMS PM2.5 particulates spike-filtered via 1D Median, Log1p variance-stabilized, forecast with PatchTST Transformer, and calibrated with Conformal CI + EWMA chart alerts.',
    category: 'Ambient & Environment',
    status: 'Deployed API',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'Log1p + PatchTST + Conformal CI',
    sourceLabel: 'Open-Meteo Air Quality',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    apiActive: true,
    liveFeedUrl: OPEN_METEO_AQ_URL,
    liveJsonPath: 'hourly.pm2_5',
    preferredSourceKey: 'aq',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.aq,
        srcBlock: 'open_meteo_air_quality',
        srcLabel: 'CAMS PM2.5 Feed',
        srcSubtitle: 'hourly.pm2_5 (µg/m³)',
        srcParams: { url: OPEN_METEO_AQ_URL, jsonPath: 'hourly.pm2_5' },
        prep1: 'median_filter',
        prep2: 'log1p_transform',
        modelBlock: 'patchtst_transformer',
        modelParams: { horizonSteps: 24, patchLen: 6 },
        postPrimary: 'conformal_interval_calibrator',
        postSecondary: 'ewma_anomaly_detector',
      }),
  },

  // 7. Ambient & Environment
  {
    id: 'atmospheric-no2-plume',
    name: 'Atmospheric_NO2_Plume_Forecaster',
    description:
      'CAMS NO₂ emissions Gaussian-smoothed and Z-score standardized for Triple Exponential Smoothing (Holt-Winters ETS) with rolling Z-score spike flagging.',
    category: 'Ambient & Environment',
    status: 'Deployed API',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'Gaussian + Z-Score + Holt-Winters',
    sourceLabel: 'Open-Meteo Air Quality',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    apiActive: true,
    liveFeedUrl: OPEN_METEO_AQ_URL,
    liveJsonPath: 'hourly.nitrogen_dioxide',
    preferredSourceKey: 'aq',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.aq,
        srcBlock: 'open_meteo_air_quality',
        srcLabel: 'CAMS NO₂ Plume Feed',
        srcSubtitle: 'hourly.nitrogen_dioxide (µg/m³)',
        srcParams: { url: OPEN_METEO_AQ_URL, jsonPath: 'hourly.nitrogen_dioxide' },
        prep1: 'gaussian_filter',
        prep2: 'zscore_scaler',
        modelBlock: 'holt_winters_ets',
        modelParams: { horizonSteps: 24, alpha: 0.35, beta: 0.12, gamma: 0.25 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'zscore_spike_detector',
      }),
  },

  // 8. Ambient & Environment
  {
    id: 'tropospheric-ozone-diurnal',
    name: 'Tropospheric_Ozone_Diurnal_Predictor',
    description:
      'Diurnal ozone stream notch-filtered and Box-Cox transformed for heteroscedastic DeepAR probabilistic forecasting with Tukey IQR outlier fencing.',
    category: 'Ambient & Environment',
    status: 'Experiment',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'Notch + Box-Cox + DeepAR',
    sourceLabel: 'Open-Meteo Air Quality',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    liveFeedUrl: OPEN_METEO_AQ_URL,
    liveJsonPath: 'hourly.ozone',
    preferredSourceKey: 'aq',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.aq,
        srcBlock: 'open_meteo_air_quality',
        srcLabel: 'CAMS Tropospheric O₃',
        srcSubtitle: 'hourly.ozone (µg/m³)',
        srcParams: { url: OPEN_METEO_AQ_URL, jsonPath: 'hourly.ozone' },
        prep1: 'notch_biquad',
        prep2: 'boxcox_transform',
        modelBlock: 'deepar_predictor',
        modelParams: { horizonSteps: 24 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'iqr_tukey_fence',
      }),
  },

  // 9. Ambient & Environment
  {
    id: 'cleanroom-voc-particulate',
    name: 'Cleanroom_VOC_Particulate_Monitor',
    description:
      'MQTT VOC telemetry isolated by resonant Biquad Bandpass + Robust IQR scaling, predicted via Extreme Learning Machine (ELM) and monitored for residual drift.',
    category: 'Ambient & Environment',
    status: 'ESP32-S3 Ready',
    samplingRateHz: 2,
    windowSize: 168,
    windowUnit: 'hrs',
    modelSummary: 'Bandpass + Robust IQR + ELM',
    sourceLabel: 'MQTT Broker',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    calibrationFeedUrl: OPEN_METEO_AQ_URL,
    calibrationJsonPath: 'hourly.pm2_5',
    preferredSourceKey: 'mqtt',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.mqtt,
        srcBlock: 'mqtt_stream',
        srcLabel: 'Cleanroom VOC MQTT',
        srcSubtitle: 'cleanroom/voc/ppb',
        srcParams: { topic: 'cleanroom/voc/ppb', unit: 'ppb' },
        prep1: 'bandpass_biquad',
        prep2: 'robust_iqr_scaler',
        modelBlock: 'elm_neural_net',
        modelParams: { horizonSteps: 24, hiddenUnits: 12 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'residual_drift_monitor',
      }),
  },

  // 10. Agriculture
  {
    id: 'greenhouse-soil-moisture-uart',
    name: 'Greenhouse_Soil_Moisture_UART',
    description:
      'Web Serial 921600-baud soil probe stream denoised via 1D Kalman + EMA low-pass, modeled with SARIMAX seasonal AR and slew/threshold alarms.',
    category: 'Agriculture',
    status: 'ESP32-S3 Ready',
    samplingRateHz: 1,
    windowSize: 144,
    windowUnit: 'hrs',
    modelSummary: 'Kalman 1D + EMA + SARIMAX',
    sourceLabel: 'Web Serial',
    horizonSteps: 24,
    targetMcu: 'ESP32',
    calibrationFeedUrl: OPEN_METEO_WEATHER_URL,
    calibrationJsonPath: 'hourly.relative_humidity_2m',
    preferredSourceKey: 'serial',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.serial,
        srcBlock: 'web_serial',
        srcLabel: 'Soil Probe UART Stream',
        srcSubtitle: 'COM3 @ 921600 baud',
        prep1: 'kalman_1d',
        prep2: 'ema_lowpass',
        modelBlock: 'sarimax_ridge',
        modelParams: { horizonSteps: 24, seasonalLag: 24 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'threshold_alert',
        postSecondaryParams: { minValue: 5, maxValue: 95, maxSlewRate: 12 },
      }),
  },

  // 11. Agriculture
  {
    id: 'smart-irrigation-soil-moisture',
    name: 'Smart_Irrigation_Soil_Moisture_API',
    description:
      'Open-Meteo topsoil moisture filtered via causal Moving Average FIR + Quantile Winsorizer, forecast with Theta decomposition and bounded to [0, 1].',
    category: 'Agriculture',
    status: 'Deployed API',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'FIR + Winsorizer + Theta Model',
    sourceLabel: 'Open-Meteo Weather API',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    apiActive: true,
    liveFeedUrl: OPEN_METEO_WEATHER_URL,
    liveJsonPath: 'hourly.soil_moisture_0_to_1cm',
    preferredSourceKey: 'meteo',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.meteo,
        srcBlock: 'weather_api_stream',
        srcLabel: 'Open-Meteo Soil Moisture',
        srcSubtitle: 'hourly.soil_moisture_0_to_1cm',
        srcParams: { url: OPEN_METEO_WEATHER_URL, jsonPath: 'hourly.soil_moisture_0_to_1cm' },
        prep1: 'moving_average_fir',
        prep2: 'winsorize_clipper',
        modelBlock: 'theta_forecaster',
        modelParams: { horizonSteps: 24, alpha: 0.3 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'horizon_clipper',
        postSecondaryParams: { minOutput: 0, maxOutput: 1.0 },
      }),
  },

  // 12. Agriculture
  {
    id: 'agricultural-humidity-archive',
    name: 'Agricultural_Humidity_Archive_ML',
    description:
      'RustFS CSV dataset replay conditioned with RC High-Pass + Second Difference (I=2) and forecast via RBF Kernel Ridge SVR with backtest R² evaluation.',
    category: 'Agriculture',
    status: 'Draft',
    samplingRateHz: 0.1,
    windowSize: 168,
    windowUnit: 'hrs',
    modelSummary: 'High-Pass + Diff2 + RBF Kernel SVR',
    sourceLabel: 'CSV Dataset',
    horizonSteps: 24,
    targetMcu: 'ESP32',
    calibrationFeedUrl: OPEN_METEO_WEATHER_URL,
    calibrationJsonPath: 'hourly.relative_humidity_2m',
    preferredSourceKey: 'csv',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.csv,
        srcBlock: 'csv_replay',
        srcLabel: 'Humidity Archive CSV',
        srcSubtitle: 'RustFS S3 CSV Replay',
        prep1: 'highpass_diff_filter',
        prep2: 'second_difference',
        modelBlock: 'svr_rbf_kernel',
        modelParams: { horizonSteps: 24, gamma: 0.25, ridgeLambda: 0.3 },
        postPrimary: 'forecast_smoother',
        postSecondary: 'prediction_metrics_evaluator',
      }),
  },

  // 13. Agriculture
  {
    id: 'crop-evapotranspiration-radiation',
    name: 'Crop_Evapotranspiration_Radiation_Yield',
    description:
      'Solar shortwave irradiance tracked via EWMA rolling volatility + sample ACF lag weighting and matched via KNN delay-embedding trajectories.',
    category: 'Agriculture',
    status: 'Experiment',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'EWMA Vol + ACF + KNN Analog',
    sourceLabel: 'Open-Meteo Weather API',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    liveFeedUrl: OPEN_METEO_WEATHER_URL,
    liveJsonPath: 'hourly.shortwave_radiation',
    preferredSourceKey: 'meteo',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.meteo,
        srcBlock: 'weather_api_stream',
        srcLabel: 'Solar Shortwave Radiation',
        srcSubtitle: 'hourly.shortwave_radiation (W/m²)',
        srcParams: { url: OPEN_METEO_WEATHER_URL, jsonPath: 'hourly.shortwave_radiation' },
        prep1: 'ewma_volatility',
        prep2: 'autocorrelation_lag',
        modelBlock: 'knn_pattern_forecast',
        modelParams: { horizonSteps: 24, neighborsK: 4, embedLen: 6 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'peak_trough_analyzer',
      }),
  },

  // 14. Urban & Smart City
  {
    id: 'substation-smart-grid-load',
    name: 'Substation_Smart_Grid_Load_Forecast',
    description:
      'High-rate MQTT feeder load decimated by anti-alias FIR, resampled onto uniform grid, predicted by Gradient Boosted Regressor with EWMA anomaly alerts.',
    category: 'Urban & Smart City',
    status: 'ESP32-S3 Ready',
    samplingRateHz: 10,
    windowSize: 168,
    windowUnit: 'hrs',
    modelSummary: 'Decimator + Resampler + GBR',
    sourceLabel: 'MQTT Broker',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    calibrationFeedUrl: OPEN_METEO_WEATHER_URL,
    calibrationJsonPath: 'hourly.apparent_temperature',
    preferredSourceKey: 'mqtt',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.mqtt,
        srcBlock: 'mqtt_stream',
        srcLabel: 'Grid Load Telemetry MQTT',
        srcSubtitle: 'smartgrid/substation/kw',
        srcParams: { topic: 'smartgrid/substation/kw', unit: 'kW' },
        prep1: 'anti_alias_decimator',
        prep2: 'signal_resampler',
        modelBlock: 'quantile_gradient_boost',
        modelParams: { horizonSteps: 24, nEstimators: 8, learningRate: 0.35 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'ewma_anomaly_detector',
      }),
  },

  // 15. Urban & Smart City
  {
    id: 'urban-heat-island-ensemble',
    name: 'Urban_Heat_Island_Ensemble_Predictor',
    description:
      'Multi-model ensemble combining Auto-ARIMA, LSTM, and Holt-Winters ETS through an inverse-error Ensemble Blender with Conformal 95% confidence calibration.',
    category: 'Urban & Smart City',
    status: 'Deployed API',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'Auto-ARIMA + LSTM + ETS Ensemble',
    sourceLabel: 'Open-Meteo Weather API',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    apiActive: true,
    liveFeedUrl: OPEN_METEO_WEATHER_URL,
    liveJsonPath: 'hourly.temperature_2m',
    preferredSourceKey: 'meteo',
    buildGraph: (ds = {}) => ({
      nodes: [
        buildNode('n1', 'weather_api_stream', 40, 160, {
          label: 'Urban Heat Station Feed',
          subtitle: 'hourly.temperature_2m (°C)',
          dataSourceId: ds.meteo,
          params: { url: OPEN_METEO_WEATHER_URL, jsonPath: 'hourly.temperature_2m' },
        }),
        buildNode('n2', 'sliding_window', 280, 160, {
          params: { windowSize: 96, hopSize: 12 },
        }),
        buildNode('n3', 'auto_arima', 530, 30, { params: { horizonSteps: 24 } }),
        buildNode('n4', 'lstm_forecast', 530, 160, { params: { horizonSteps: 24 } }),
        buildNode('n5', 'holt_winters_ets', 530, 290, { params: { horizonSteps: 24 } }),
        buildNode('n6', 'ensemble_blender', 790, 160, { params: { horizonSteps: 24 } }),
        buildNode('n7', 'conformal_interval_calibrator', 1050, 160),
        buildNode('n8', 'live_forecast_scope', 1310, 160),
      ],
      edges: [
        link('n1', 'n2'),
        link('n2', 'n3'),
        link('n2', 'n4'),
        link('n2', 'n5'),
        link('n3', 'n6'),
        link('n4', 'n6'),
        link('n5', 'n6'),
        link('n6', 'n7'),
        link('n7', 'n8'),
      ],
    }),
  },

  // 16. Urban & Smart City
  {
    id: 'metro-pm10-corridor',
    name: 'Metro_PM10_Corridor_Tracker',
    description:
      'Corridor PM10 telemetry smoothed via 1D Kalman + OLS linear detrending, forecast by gated GRU with rolling Z-score spike alerting.',
    category: 'Urban & Smart City',
    status: 'Deployed API',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'Kalman 1D + Detrend + GRU',
    sourceLabel: 'Open-Meteo Air Quality',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    apiActive: true,
    liveFeedUrl: OPEN_METEO_AQ_URL,
    liveJsonPath: 'hourly.pm10',
    preferredSourceKey: 'aq',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.aq,
        srcBlock: 'open_meteo_air_quality',
        srcLabel: 'Metro Corridor PM10',
        srcSubtitle: 'hourly.pm10 (µg/m³)',
        srcParams: { url: OPEN_METEO_AQ_URL, jsonPath: 'hourly.pm10' },
        prep1: 'kalman_1d',
        prep2: 'linear_detrend',
        modelBlock: 'gru_forecast',
        modelParams: { horizonSteps: 24 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'zscore_spike_detector',
      }),
  },

  // 17. Urban & Smart City
  {
    id: 'district-surface-pressure',
    name: 'District_Surface_Pressure_Anomaly',
    description:
      'Surface barometric feed zero-centered + Savitzky-Golay filtered into PatchTST Transformer with Page-Hinkley mean-shift drift detection.',
    category: 'Urban & Smart City',
    status: 'Experiment',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'Savitzky-Golay + PatchTST',
    sourceLabel: 'Open-Meteo Weather API',
    horizonSteps: 24,
    targetMcu: 'ESP32-S3',
    liveFeedUrl: OPEN_METEO_WEATHER_URL,
    liveJsonPath: 'hourly.surface_pressure',
    preferredSourceKey: 'meteo',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.meteo,
        srcBlock: 'weather_api_stream',
        srcLabel: 'Surface Barometric Feed',
        srcSubtitle: 'hourly.surface_pressure (hPa)',
        srcParams: { url: OPEN_METEO_WEATHER_URL, jsonPath: 'hourly.surface_pressure' },
        prep1: 'dc_offset_removal',
        prep2: 'savitzky_golay',
        modelBlock: 'patchtst_transformer',
        modelParams: { horizonSteps: 24, patchLen: 6 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'page_hinkley_drift',
      }),
  },

  // 18. Hydrology
  {
    id: 'thames-river-discharge-flood',
    name: 'Thames_River_Discharge_Flood_Forecast',
    description:
      'GloFAS daily river discharge despiked + Log1p stabilized, fused across SARIMAX & Prophet via Ensemble Blender with MAD/CUSUM flood drift detection.',
    category: 'Hydrology',
    status: 'Deployed API',
    samplingRateHz: 0.0000116,
    windowSize: 37,
    windowUnit: 'days',
    modelSummary: 'SARIMAX + Prophet Ensemble',
    sourceLabel: 'Open-Meteo Hydrology',
    horizonSteps: 10,
    targetMcu: 'ESP32-S3',
    apiActive: true,
    liveFeedUrl: OPEN_METEO_FLOOD_URL,
    liveJsonPath: 'daily.river_discharge',
    preferredSourceKey: 'flood',
    buildGraph: (ds = {}) => ({
      nodes: [
        buildNode('n1', 'open_meteo_hydrology', 40, 150, {
          label: 'GloFAS River Discharge',
          subtitle: 'daily.river_discharge (m³/s)',
          dataSourceId: ds.flood,
          params: { url: OPEN_METEO_FLOOD_URL, jsonPath: 'daily.river_discharge' },
        }),
        buildNode('n2', 'hampel_despiker', 290, 150),
        buildNode('n3', 'log1p_transform', 520, 150),
        buildNode('n4', 'sarimax_ridge', 760, 60, {
          params: { horizonSteps: 10, seasonalLag: 7 },
        }),
        buildNode('n5', 'prophet_forecast', 760, 240, {
          params: { horizonSteps: 10, changepoints: 4 },
        }),
        buildNode('n6', 'ensemble_blender', 1000, 150, {
          params: { horizonSteps: 10 },
        }),
        buildNode('n7', 'live_forecast_scope', 1240, 60),
        buildNode('n8', 'residual_drift_monitor', 1240, 240),
      ],
      edges: [
        link('n1', 'n2'),
        link('n2', 'n3'),
        link('n3', 'n4'),
        link('n3', 'n5'),
        link('n4', 'n6'),
        link('n5', 'n6'),
        link('n6', 'n7'),
        link('n6', 'n8'),
      ],
    }),
  },

  // 19. Hydrology
  {
    id: 'watershed-rainfall-pulse',
    name: 'Watershed_Rainfall_Pulse_Predictor',
    description:
      'Open-Meteo hourly precipitation filtered via 1D Median + EWMA volatility envelope, predicted by DeepAR with Tukey IQR flash-rain outlier fencing.',
    category: 'Hydrology',
    status: 'Experiment',
    samplingRateHz: 0.00028,
    windowSize: 96,
    windowUnit: 'hrs',
    modelSummary: 'EWMA Volatility + DeepAR',
    sourceLabel: 'Open-Meteo Weather API',
    horizonSteps: 24,
    targetMcu: 'ESP32',
    liveFeedUrl: OPEN_METEO_WEATHER_URL,
    liveJsonPath: 'hourly.precipitation',
    preferredSourceKey: 'meteo',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.meteo,
        srcBlock: 'weather_api_stream',
        srcLabel: 'Watershed Precipitation',
        srcSubtitle: 'hourly.precipitation (mm)',
        srcParams: { url: OPEN_METEO_WEATHER_URL, jsonPath: 'hourly.precipitation' },
        prep1: 'median_filter',
        prep2: 'ewma_volatility',
        modelBlock: 'deepar_predictor',
        modelParams: { horizonSteps: 24 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'iqr_tukey_fence',
      }),
  },

  // 20. Hydrology
  {
    id: 'reservoir-basin-inflow',
    name: 'Reservoir_Basin_Inflow_Hydrometry',
    description:
      'GloFAS reservoir discharge smoothed with Butterworth low-pass + Z-Score scaler, forecast via Theta decomposition with live R² backtest diagnostics.',
    category: 'Hydrology',
    status: 'Deployed API',
    samplingRateHz: 0.0000116,
    windowSize: 37,
    windowUnit: 'days',
    modelSummary: 'Butterworth + Z-Score + Theta',
    sourceLabel: 'Open-Meteo Hydrology',
    horizonSteps: 10,
    targetMcu: 'ESP32-S3',
    apiActive: true,
    liveFeedUrl: OPEN_METEO_FLOOD_URL,
    liveJsonPath: 'daily.river_discharge',
    preferredSourceKey: 'flood',
    buildGraph: (ds = {}) =>
      buildLinearTwoBranch({
        dsId: ds.flood,
        srcBlock: 'open_meteo_hydrology',
        srcLabel: 'Reservoir Inflow API',
        srcSubtitle: 'daily.river_discharge (m³/s)',
        srcParams: { url: OPEN_METEO_FLOOD_URL, jsonPath: 'daily.river_discharge' },
        prep1: 'butterworth_lowpass',
        prep2: 'zscore_scaler',
        modelBlock: 'theta_forecaster',
        modelParams: { horizonSteps: 10, alpha: 0.3 },
        postPrimary: 'live_forecast_scope',
        postSecondary: 'prediction_metrics_evaluator',
      }),
  },
];

export function getPresetBlockTypes(preset: ProjectPresetSpec): string[] {
  const graph = preset.buildGraph({});
  return Array.from(new Set(graph.nodes.map((n) => n.data.blockType)));
}

export function getCoveredCatalogBlockCount(): {
  totalCatalogBlocks: number;
  coveredBlocks: number;
  missingBlocks: string[];
} {
  const used = new Set<string>();
  for (const preset of PROJECT_PRESETS) {
    for (const bt of getPresetBlockTypes(preset)) {
      used.add(bt);
    }
  }
  const missingBlocks = NODE_CATALOG.filter((b) => !used.has(b.blockType)).map(
    (b) => b.blockType,
  );
  return {
    totalCatalogBlocks: NODE_CATALOG.length,
    coveredBlocks: NODE_CATALOG.length - missingBlocks.length,
    missingBlocks,
  };
}
