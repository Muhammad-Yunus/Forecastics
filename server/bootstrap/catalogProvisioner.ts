import {
  broadcastWs,
  fetchHttpJsonSeries,
  runPipelineInferenceAndLog,
} from '../connectors/connectorManager.ts';
import {
  createDataSource,
  createProject,
  isCatalogInitialized,
  listDataSources,
  markCatalogInitialized,
  updateDataSource,
  upsertDeployment,
} from '../db/repository.ts';
import { NODE_CATALOG } from '../../src/data/nodeCatalog.ts';
import type {
  PipelineEdge,
  PipelineNode,
  ProjectCategory,
  ProjectStatus,
} from '../../src/types/foresense.ts';

const OPEN_METEO_WEATHER_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=52.52&longitude=13.41&hourly=temperature_2m,relative_humidity_2m,wind_speed_10m,shortwave_radiation,surface_pressure,soil_moisture_0_to_1cm,precipitation,cloud_cover&past_days=3&forecast_days=1';
const OPEN_METEO_AQ_URL =
  'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=52.52&longitude=13.41&hourly=pm2_5,pm10,nitrogen_dioxide,ozone&past_days=3&forecast_days=1';
const OPEN_METEO_FLOOD_URL =
  'https://flood-api.open-meteo.com/v1/flood?latitude=51.51&longitude=-0.13&daily=river_discharge&past_days=30&forecast_days=7';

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
    throw new Error(`Unknown blockType in catalogProvisioner: ${blockType}`);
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

interface ProvisionProjectSpec {
  name: string;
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
  buildGraph: (dsIds: Record<string, number>) => {
    nodes: PipelineNode[];
    edges: PipelineEdge[];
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

export async function provisionInitialCatalogIfNeeded(): Promise<void> {
  const alreadyInitialized = await isCatalogInitialized();
  if (alreadyInitialized) return;

  const existingSources = await listDataSources();
  const dsMap: Record<string, number> = {};

  if (existingSources.length === 0) {
    const meteoDs = await createDataSource({
      name: 'OpenMeteo_Berlin_Weather_API',
      protocolType: 'HTTP Webhook',
      endpointUrl: OPEN_METEO_WEATHER_URL,
      channelColumns:
        'hourly.temperature_2m, hourly.relative_humidity_2m, hourly.wind_speed_10m, hourly.shortwave_radiation, hourly.surface_pressure, hourly.soil_moisture_0_to_1cm, hourly.precipitation',
      payloadParser: 'JSON Formatted (Sensor Payload)',
      status: 'Offline',
    });
    const aqDs = await createDataSource({
      name: 'OpenMeteo_CAMS_AirQuality_API',
      protocolType: 'HTTP Webhook',
      endpointUrl: OPEN_METEO_AQ_URL,
      channelColumns: 'hourly.pm2_5, hourly.pm10, hourly.nitrogen_dioxide, hourly.ozone',
      payloadParser: 'JSON Formatted (Sensor Payload)',
      status: 'Offline',
    });
    const floodDs = await createDataSource({
      name: 'OpenMeteo_GloFAS_Hydrology_API',
      protocolType: 'HTTP Webhook',
      endpointUrl: OPEN_METEO_FLOOD_URL,
      channelColumns: 'daily.river_discharge',
      payloadParser: 'JSON Formatted (Sensor Payload)',
      status: 'Offline',
    });
    const mqttDs = await createDataSource({
      name: 'City_Weather_Station_MQTT',
      protocolType: 'MQTT Broker',
      endpointUrl: 'mqtts://broker.emqx.io:8883 | weather/station/temperature',
      clientId: 'foresense_mqtt_subscriber',
      channelColumns: 'timestamp, temperature_c, pressure_hpa',
      payloadParser: 'JSON Formatted (Sensor Payload)',
      status: 'Offline',
    });
    const modbusDs = await createDataSource({
      name: 'Solar_Irradiance_ModbusTCP',
      protocolType: 'Modbus RTU/TCP',
      endpointUrl: '192.168.10.45:502 | Unit ID: 1 | 0x4001',
      channelColumns: 'register_0x4001_irradiance_wm2',
      payloadParser: 'JSON Formatted (Sensor Payload)',
      status: 'Offline',
    });
    const serialDs = await createDataSource({
      name: 'Agri_Soil_Probe_WebSerial',
      protocolType: 'Web Serial',
      endpointUrl: 'Browser Web Serial UART @ 921600 baud',
      channelColumns: 'soil_moisture_pct, soil_temp_c',
      payloadParser: 'CSV Delimited (Timestamp, Values)',
      status: 'Offline',
    });
    const webhookDs = await createDataSource({
      name: 'Airport_METAR_Ingest_Webhook',
      protocolType: 'HTTP Webhook',
      endpointUrl: 'POST /api/v1/ingest/:slug',
      channelColumns: 'timestamp, dew_point_c, temperature_c',
      payloadParser: 'JSON Formatted (Sensor Payload)',
      status: 'Offline',
    });
    const csvDs = await createDataSource({
      name: 'Historical_Agri_Archive_CSV',
      protocolType: 'File / Dataset',
      endpointUrl: 'Upload CSV dataset to RustFS object storage',
      channelColumns: 'timestamp, relative_humidity',
      payloadParser: 'CSV Delimited (Timestamp, Values)',
      status: 'Offline',
    });

    dsMap['meteo'] = meteoDs.id;
    dsMap['aq'] = aqDs.id;
    dsMap['flood'] = floodDs.id;
    dsMap['mqtt'] = mqttDs.id;
    dsMap['modbus'] = modbusDs.id;
    dsMap['serial'] = serialDs.id;
    dsMap['webhook'] = webhookDs.id;
    dsMap['csv'] = csvDs.id;
  }

  const projectSpecs: ProvisionProjectSpec[] = [
    // 1. Climate & Weather (Live Open-Meteo Temperature)
    {
      name: 'Weather_Station_Temperature_Forecast',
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
      buildGraph: (ds) => ({
        nodes: [
          buildNode('n1', 'weather_api_stream', 40, 150, {
            label: 'Open-Meteo Temp Feed',
            subtitle: 'hourly.temperature_2m (°C)',
            dataSourceId: ds['meteo'],
            params: { url: OPEN_METEO_WEATHER_URL, jsonPath: 'hourly.temperature_2m' },
          }),
          buildNode('n2', 'sliding_window', 300, 60, {
            params: { windowSize: 96, hopSize: 12 },
          }),
          buildNode('n3', 'seasonal_detrend', 300, 240, {
            params: { period: 24 },
          }),
          buildNode('n4', 'lstm_forecast', 560, 60, {
            params: { horizonSteps: 24 },
          }),
          buildNode('n5', 'confidence_estimator', 560, 240, {
            params: { confidenceLevel: 0.95 },
          }),
          buildNode('n6', 'live_forecast_scope', 830, 60),
          buildNode('n7', 'residual_drift_monitor', 830, 240),
        ],
        edges: [
          link('n1', 'n2'),
          link('n1', 'n3'),
          link('n2', 'n4'),
          link('n3', 'n4'),
          link('n3', 'n5'),
          link('n4', 'n6'),
          link('n5', 'n6'),
          link('n4', 'n7'),
        ],
      }),
    },

    // 2. Climate & Weather (MQTT + Hampel + Linear Detrend + Auto-ARIMA + Page-Hinkley)
    {
      name: 'Coastal_Barometric_Pressure_Forecast',
      category: 'Climate & Weather',
      status: 'ESP32-S3 Ready',
      samplingRateHz: 1,
      windowSize: 128,
      windowUnit: 'hrs',
      modelSummary: 'Hampel + Detrend + Auto-ARIMA',
      sourceLabel: 'MQTT Broker',
      horizonSteps: 24,
      targetMcu: 'ESP32-S3',
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['mqtt'],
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

    // 3. Climate & Weather (Modbus TCP + Savitzky-Golay + MinMax + GRU + Clipper + Threshold Alert)
    {
      name: 'Solar_Irradiance_Yield_Forecast',
      category: 'Climate & Weather',
      status: 'Draft',
      samplingRateHz: 1,
      windowSize: 96,
      windowUnit: 'hrs',
      modelSummary: 'Savitzky-Golay + GRU Forecast',
      sourceLabel: 'Modbus TCP',
      horizonSteps: 24,
      targetMcu: 'ESP32-S3',
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['modbus'],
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

    // 4. Climate & Weather (Live Open-Meteo Wind Speed + Butterworth + DFT + Temporal CNN + Peak Analyzer)
    {
      name: 'Berlin_Wind_Gust_Spectral_Predictor',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['meteo'],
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

    // 5. Climate & Weather (HTTP Webhook + DC Removal + Diff1 + Prophet + Smoother + Evaluator)
    {
      name: 'Airport_Metar_DewPoint_Webhook',
      category: 'Climate & Weather',
      status: 'Draft',
      samplingRateHz: 0.016,
      windowSize: 72,
      windowUnit: 'hrs',
      modelSummary: 'Diff(I=1) + Prophet Fourier Ridge',
      sourceLabel: 'HTTP Webhook',
      horizonSteps: 24,
      targetMcu: 'ESP32',
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['webhook'],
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

    // 6. Ambient & Environment (Live Open-Meteo AQ PM2.5 + Median + Log1p + PatchTST + Conformal + EWMA)
    {
      name: 'Urban_PM25_Air_Quality_Forecast',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['aq'],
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

    // 7. Ambient & Environment (Live Open-Meteo AQ NO2 + Gaussian + Z-Score Scaler + Holt-Winters + Rolling Z)
    {
      name: 'Atmospheric_NO2_Plume_Forecaster',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['aq'],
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

    // 8. Ambient & Environment (Live Open-Meteo AQ Ozone + Notch + Box-Cox + DeepAR + Tukey IQR)
    {
      name: 'Tropospheric_Ozone_Diurnal_Predictor',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['aq'],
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

    // 9. Ambient & Environment (MQTT + Bandpass + Robust IQR + ELM + Residual Drift Monitor)
    {
      name: 'Cleanroom_VOC_Particulate_Monitor',
      category: 'Ambient & Environment',
      status: 'ESP32-S3 Ready',
      samplingRateHz: 2,
      windowSize: 168,
      windowUnit: 'hrs',
      modelSummary: 'Bandpass + Robust IQR + ELM',
      sourceLabel: 'MQTT Broker',
      horizonSteps: 24,
      targetMcu: 'ESP32-S3',
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['mqtt'],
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

    // 10. Agriculture (Web Serial + Kalman 1D + EMA + SARIMAX + Threshold Alert)
    {
      name: 'Greenhouse_Soil_Moisture_UART',
      category: 'Agriculture',
      status: 'ESP32-S3 Ready',
      samplingRateHz: 1,
      windowSize: 96,
      windowUnit: 'hrs',
      modelSummary: 'Kalman 1D + EMA + SARIMAX',
      sourceLabel: 'Web Serial',
      horizonSteps: 24,
      targetMcu: 'ESP32',
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['serial'],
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

    // 11. Agriculture (Live Open-Meteo Soil Moisture + Moving Average FIR + Winsorizer + Theta + Clipper)
    {
      name: 'Smart_Irrigation_Soil_Moisture_API',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['meteo'],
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

    // 12. Agriculture (CSV Replay + High-Pass + Diff2 + SVR RBF Kernel + Smoother + Evaluator)
    {
      name: 'Agricultural_Humidity_Archive_ML',
      category: 'Agriculture',
      status: 'Draft',
      samplingRateHz: 0.1,
      windowSize: 168,
      windowUnit: 'hrs',
      modelSummary: 'High-Pass + Diff2 + RBF Kernel SVR',
      sourceLabel: 'CSV Dataset',
      horizonSteps: 24,
      targetMcu: 'ESP32',
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['csv'],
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

    // 13. Agriculture (Live Open-Meteo Shortwave Radiation + EWMA Volatility + ACF + KNN + Peak Analyzer)
    {
      name: 'Crop_Evapotranspiration_Radiation_Yield',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['meteo'],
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

    // 14. Urban & Smart City (MQTT + Anti-Alias Decimator + Upsampler + Gradient Boost + EWMA Detector)
    {
      name: 'Substation_Smart_Grid_Load_Forecast',
      category: 'Urban & Smart City',
      status: 'ESP32-S3 Ready',
      samplingRateHz: 10,
      windowSize: 168,
      windowUnit: 'hrs',
      modelSummary: 'Decimator + Resampler + GBR',
      sourceLabel: 'MQTT Broker',
      horizonSteps: 24,
      targetMcu: 'ESP32-S3',
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['mqtt'],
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

    // 15. Urban & Smart City (Live Open-Meteo Temperature + Multi-Model Ensemble: Auto-ARIMA + LSTM + Holt-Winters -> Ensemble Blender)
    {
      name: 'Urban_Heat_Island_Ensemble_Predictor',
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
      buildGraph: (ds) => ({
        nodes: [
          buildNode('n1', 'weather_api_stream', 40, 160, {
            label: 'Urban Heat Station Feed',
            subtitle: 'hourly.temperature_2m (°C)',
            dataSourceId: ds['meteo'],
            params: { url: OPEN_METEO_WEATHER_URL, jsonPath: 'hourly.temperature_2m' },
          }),
          buildNode('n2', 'sliding_window', 280, 160, {
            params: { windowSize: 96, hopSize: 12 },
          }),
          buildNode('n3', 'auto_arima', 530, 30, { params: { horizonSteps: 24 } }),
          buildNode('n4', 'lstm_forecast', 530, 160, { params: { horizonSteps: 24 } }),
          buildNode('n5', 'holt_winters_ets', 530, 290, { params: { horizonSteps: 24 } }),
          buildNode('n6', 'ensemble_blender', 790, 160, { params: { horizonSteps: 24 } }),
          buildNode('n7', 'conformal_interval_calibrator', 1050, 70),
          buildNode('n8', 'live_forecast_scope', 1050, 250),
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

    // 16. Urban & Smart City (Live Open-Meteo AQ PM10 + Kalman + Linear Detrend + GRU + Z-Score Spike)
    {
      name: 'Metro_PM10_Corridor_Tracker',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['aq'],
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

    // 17. Urban & Smart City (Live Open-Meteo Surface Pressure + DC Removal + Savitzky-Golay + PatchTST + Page-Hinkley)
    {
      name: 'District_Surface_Pressure_Anomaly',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['meteo'],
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

    // 18. Hydrology (Live Open-Meteo GloFAS River Discharge + Multi-Model Ensemble: SARIMAX + Prophet -> Ensemble Blender)
    {
      name: 'Thames_River_Discharge_Flood_Forecast',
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
      buildGraph: (ds) => ({
        nodes: [
          buildNode('n1', 'open_meteo_hydrology', 40, 150, {
            label: 'GloFAS River Discharge',
            subtitle: 'daily.river_discharge (m³/s)',
            dataSourceId: ds['flood'],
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

    // 19. Hydrology (Live Open-Meteo Precipitation + Median + EWMA Vol + DeepAR + Tukey IQR)
    {
      name: 'Watershed_Rainfall_Pulse_Predictor',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['meteo'],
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

    // 20. Hydrology (Live Open-Meteo GloFAS Discharge + Butterworth + Z-Score Scaler + Theta + Evaluator)
    {
      name: 'Reservoir_Basin_Inflow_Hydrometry',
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
      buildGraph: (ds) =>
        buildLinearTwoBranch({
          dsId: ds['flood'],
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

  // Validate programmatically that all 64 blocks are covered
  const usedBlockTypes = new Set<string>();
  const createdLiveJobs: Array<{
    projectId: number;
    url: string;
    jsonPath: string;
    sourceName: string;
    dataSourceId?: number;
  }> = [];

  for (const spec of projectSpecs) {
    const graph = spec.buildGraph(dsMap);
    for (const node of graph.nodes) {
      usedBlockTypes.add(node.data.blockType);
    }

    const project = await createProject({
      name: spec.name,
      category: spec.category,
      status: spec.status,
      samplingRateHz: spec.samplingRateHz,
      windowSize: spec.windowSize,
      windowUnit: spec.windowUnit,
      modelSummary: spec.modelSummary,
      sourceLabel: spec.sourceLabel,
      nodesJson: graph.nodes,
      edgesJson: graph.edges,
    });

    await upsertDeployment(project.id, {
      apiStatus: spec.apiActive ? 'Active' : 'Stopped',
      targetMcu: spec.targetMcu,
      horizonSteps: spec.horizonSteps,
    });

    if (spec.liveFeedUrl && spec.liveJsonPath) {
      const srcNode = graph.nodes.find((n) => n.data.category === 'sources');
      createdLiveJobs.push({
        projectId: project.id,
        url: spec.liveFeedUrl,
        jsonPath: spec.liveJsonPath,
        sourceName: spec.sourceLabel,
        dataSourceId: srcNode?.data.dataSourceId ?? undefined,
      });
    }
  }

  const missingBlocks = NODE_CATALOG.filter((b) => !usedBlockTypes.has(b.blockType)).map(
    (b) => b.blockType,
  );
  if (missingBlocks.length > 0) {
    console.warn('Warning: Provisioned catalog missing blockTypes:', missingBlocks);
  } else {
    console.log(
      `Provisioned ${projectSpecs.length} real projects utilizing all ${NODE_CATALOG.length} catalog blocks.`,
    );
  }

  await markCatalogInitialized();

  // Execute real live Open-Meteo HTTP fetches asynchronously (no dummy data, real outbound API)
  void (async () => {
    const urlCache = new Map<string, number[]>();
    const verifiedSourceIds = new Set<number>();

    for (const job of createdLiveJobs) {
      try {
        const cacheKey = `${job.url}::${job.jsonPath}`;
        let samples = urlCache.get(cacheKey);
        const t0 = performance.now();
        if (!samples) {
          samples = await fetchHttpJsonSeries(job.url, job.jsonPath);
          urlCache.set(cacheKey, samples);
          if (job.dataSourceId && !verifiedSourceIds.has(job.dataSourceId) && samples.length > 0) {
            verifiedSourceIds.add(job.dataSourceId);
            await updateDataSource(job.dataSourceId, {
              status: 'Ready',
              lastLatencyMs: Number((performance.now() - t0).toFixed(1)),
              rowCount: samples.length,
            });
          }
        }
        if (samples.length > 0) {
          await runPipelineInferenceAndLog({
            projectId: job.projectId,
            dataSourceId: job.dataSourceId ?? null,
            sourceName: `${job.sourceName} (${job.jsonPath})`,
            samples,
          });
        }
      } catch (err) {
        console.warn(
          `Deferred live fetch skipped for project ${job.projectId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    broadcastWs('catalog:provisioned', { projectCount: projectSpecs.length });
  })();
}
