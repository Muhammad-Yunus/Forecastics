import {
  broadcastWs,
  fetchHttpJsonSeries,
  runPipelineInferenceAndLog,
} from '../connectors/connectorManager.ts';
import {
  createDataSource,
  createModel,
  createProject,
  getDeploymentWithHash,
  getLatestModel,
  getPipeline,
  isCatalogInitialized,
  listDataSources,
  listProjects,
  markCatalogInitialized,
  savePipeline,
  updateDataSource,
  upsertDeployment,
} from '../db/repository.ts';
import { trainPipelineModel } from '../engine/forecastEngine.ts';
import { putObject } from '../storage/rustfs.ts';
import { generateApiToken } from '../utils/crypto.ts';
import { NODE_CATALOG } from '../../src/data/nodeCatalog.ts';
import {
  OPEN_METEO_AQ_URL,
  OPEN_METEO_FLOOD_URL,
  OPEN_METEO_WEATHER_URL,
  PROJECT_PRESETS,
  getCoveredCatalogBlockCount,
  type PresetDataSourceKey,
  type ProjectPresetSpec,
} from '../../src/data/projectPresets.ts';
import type { PipelineEdge, PipelineNode, ProjectRecord } from '../../src/types/foresense.ts';

interface LiveCalibrationJob {
  projectId: number;
  presetId: string;
  url: string;
  jsonPath: string;
  sourceName: string;
  dataSourceId?: number;
  horizonSteps: number;
  apiActive?: boolean;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  rollingSamplesCount: number;
}

function buildLiveJob(
  projectId: number,
  spec: ProjectPresetSpec,
  nodes: PipelineNode[],
  edges: PipelineEdge[],
): LiveCalibrationJob | undefined {
  const url = spec.liveFeedUrl || spec.calibrationFeedUrl;
  const jsonPath = spec.liveJsonPath || spec.calibrationJsonPath;
  if (!url || !jsonPath) return undefined;
  const srcNode = nodes.find((n) => n.data.category === 'sources');
  return {
    projectId,
    presetId: spec.id,
    url,
    jsonPath,
    sourceName: spec.sourceLabel,
    dataSourceId: srcNode?.data.dataSourceId ?? undefined,
    horizonSteps: spec.horizonSteps,
    apiActive: spec.apiActive,
    nodes,
    edges,
    rollingSamplesCount:
      spec.id === 'weather-station-temperature' ? 12 : spec.apiActive ? 4 : 1,
  };
}

async function seedRealArchiveCsvIfNeeded(csvSourceId?: number): Promise<void> {
  if (!csvSourceId) return;
  try {
    const existing = (await listDataSources()).find((d) => d.id === csvSourceId);
    if (!existing || existing.rustfsObjectKey) return;

    const res = await fetch(OPEN_METEO_WEATHER_URL);
    if (!res.ok) return;
    const json = (await res.json()) as {
      hourly?: {
        time?: string[];
        temperature_2m?: number[];
        relative_humidity_2m?: number[];
        surface_pressure?: number[];
        wind_speed_10m?: number[];
        shortwave_radiation?: number[];
        dew_point_2m?: number[];
      };
    };
    const h = json.hourly;
    if (!h?.time?.length || !h.relative_humidity_2m?.length) return;

    const lines = [
      'timestamp,temperature_c,relative_humidity,pressure_hpa,wind_speed_ms,shortwave_radiation_wm2,dew_point_c',
    ];
    for (let i = 0; i < h.time.length; i++) {
      lines.push(
        [
          h.time[i],
          h.temperature_2m?.[i] ?? 0,
          h.relative_humidity_2m?.[i] ?? 0,
          h.surface_pressure?.[i] ?? 1013.25,
          h.wind_speed_10m?.[i] ?? 0,
          h.shortwave_radiation?.[i] ?? 0,
          h.dew_point_2m?.[i] ?? 0,
        ].join(','),
      );
    }

    const csvKey = 'datasets/open_meteo_berlin_144h.csv';
    const csvBuf = Buffer.from(lines.join('\n'), 'utf8');
    await putObject(csvKey, csvBuf, 'text/csv');
    await updateDataSource(csvSourceId, {
      status: 'Ready',
      rustfsObjectKey: csvKey,
      endpointUrl: `s3://foresense-artifacts/${csvKey}`,
      channelColumns:
        'timestamp, temperature_c, relative_humidity, pressure_hpa, wind_speed_ms, shortwave_radiation_wm2, dew_point_c',
      rowCount: h.time.length,
      lastLatencyMs: 12.4,
    });
  } catch (err) {
    console.warn(
      'Archive CSV dataset seeding skipped:',
      err instanceof Error ? err.message : err,
    );
  }
}

async function ensureDefaultDataSources(): Promise<Partial<Record<PresetDataSourceKey, number>>> {
  const existing = await listDataSources();
  const dsMap: Partial<Record<PresetDataSourceKey, number>> = {};

  const matchByNameOrProto = (name: string) =>
    existing.find((d) => d.name === name)?.id;

  dsMap.meteo = matchByNameOrProto('OpenMeteo_Berlin_Weather_API');
  dsMap.aq = matchByNameOrProto('OpenMeteo_CAMS_AirQuality_API');
  dsMap.flood = matchByNameOrProto('OpenMeteo_GloFAS_Hydrology_API');
  dsMap.mqtt = matchByNameOrProto('City_Weather_Station_MQTT');
  dsMap.modbus = matchByNameOrProto('Solar_Irradiance_ModbusTCP');
  dsMap.serial = matchByNameOrProto('Agri_Soil_Probe_WebSerial');
  dsMap.webhook = matchByNameOrProto('Airport_METAR_Ingest_Webhook');
  dsMap.csv = matchByNameOrProto('Historical_Agri_Archive_CSV');

  if (existing.length === 0) {
    const meteoDs = await createDataSource({
      name: 'OpenMeteo_Berlin_Weather_API',
      protocolType: 'HTTP Webhook',
      endpointUrl: OPEN_METEO_WEATHER_URL,
      channelColumns:
        'hourly.temperature_2m, hourly.relative_humidity_2m, hourly.dew_point_2m, hourly.wind_speed_10m, hourly.shortwave_radiation, hourly.surface_pressure, hourly.soil_moisture_0_to_1cm, hourly.precipitation',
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
      clientId: 'forecastics_mqtt_subscriber',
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

    dsMap.meteo = meteoDs.id;
    dsMap.aq = aqDs.id;
    dsMap.flood = floodDs.id;
    dsMap.mqtt = mqttDs.id;
    dsMap.modbus = modbusDs.id;
    dsMap.serial = serialDs.id;
    dsMap.webhook = webhookDs.id;
    dsMap.csv = csvDs.id;
  } else {
    dsMap.meteo ??= existing.find((d) => d.endpointUrl.includes('api.open-meteo.com'))?.id;
    dsMap.aq ??= existing.find((d) => d.endpointUrl.includes('air-quality-api.open-meteo.com'))?.id;
    dsMap.flood ??= existing.find((d) => d.endpointUrl.includes('flood-api.open-meteo.com'))?.id;
    dsMap.mqtt ??= existing.find((d) => d.protocolType === 'MQTT Broker')?.id;
    dsMap.modbus ??= existing.find((d) => d.protocolType === 'Modbus RTU/TCP')?.id;
    dsMap.serial ??= existing.find((d) => d.protocolType === 'Web Serial')?.id;
    dsMap.webhook ??= existing.find(
      (d) => d.protocolType === 'HTTP Webhook' && !d.endpointUrl.startsWith('http'),
    )?.id;
    dsMap.csv ??= existing.find((d) => d.protocolType === 'File / Dataset')?.id;
  }

  return dsMap;
}

async function createFromSpec(
  spec: ProjectPresetSpec,
  dsMap: Partial<Record<PresetDataSourceKey, number>>,
  customName?: string,
): Promise<{
  project: ProjectRecord;
  liveJob?: LiveCalibrationJob;
}> {
  const graph = spec.buildGraph(dsMap);

  const project = await createProject({
    name: customName?.trim() || spec.name,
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

  const tok = spec.apiActive ? generateApiToken() : null;
  await upsertDeployment(project.id, {
    apiStatus: spec.apiActive ? 'Active' : 'Stopped',
    targetMcu: spec.targetMcu,
    horizonSteps: spec.horizonSteps,
    ...(tok ? { tokenHash: tok.tokenHash, tokenPrefix: tok.tokenPrefix } : {}),
  });

  const liveJob = buildLiveJob(project.id, spec, graph.nodes, graph.edges);
  return { project, liveJob };
}

async function trainAndCalibrateJob(
  job: LiveCalibrationJob,
  samples: number[],
): Promise<void> {
  // Train and persist a real calibrated model v1.0.0 if none exists yet
  const existingModel = await getLatestModel(job.projectId);
  if (!existingModel && samples.length >= 16) {
    const version = 'v1.0.0';
    const trained = trainPipelineModel({
      series: samples,
      nodes: job.nodes,
      edges: job.edges,
      version,
      horizonSteps: job.horizonSteps,
    });
    const weightsKey = `models/${job.projectId}/${version}/weights.json`;
    await putObject(
      weightsKey,
      Buffer.from(JSON.stringify(trained.weights, null, 2)),
      'application/json',
    );
    const model = await createModel({
      projectId: job.projectId,
      version,
      rustfsWeightsKey: weightsKey,
      mae: trained.mae,
      rmse: trained.rmse,
      mape: trained.mape,
      accuracyPct: trained.accuracyPct,
      horizonSteps: job.horizonSteps,
      modelParamsJson: {
        lagCount: trained.weights.lagCount,
        weights: trained.weights.weights,
        residualStd: trained.weights.residualStd,
        seasonalPeriod: trained.weights.seasonalPeriod,
      },
    });
    const dep = await getDeploymentWithHash(job.projectId);
    const tok = job.apiActive && !dep?.tokenHash ? generateApiToken() : null;
    await upsertDeployment(job.projectId, {
      modelId: model.id,
      ...(tok ? { tokenHash: tok.tokenHash, tokenPrefix: tok.tokenPrefix } : {}),
    });
  }

  // Run realistic rolling-window inference snapshots from real observed series
  const steps = Math.max(1, job.rollingSamplesCount);
  const minWindow = Math.min(samples.length, Math.max(48, samples.length - steps * 2));
  for (let sIdx = 0; sIdx < steps; sIdx++) {
    const endIdx =
      steps === 1
        ? samples.length
        : Math.min(
            samples.length,
            minWindow + Math.round(((samples.length - minWindow) * (sIdx + 1)) / steps),
          );
    const windowSlice = samples.slice(0, endIdx);
    await runPipelineInferenceAndLog({
      projectId: job.projectId,
      dataSourceId: job.dataSourceId ?? null,
      sourceName: `${job.sourceName} (${job.jsonPath})`,
      samples: windowSlice,
      replaceBuffer: true,
    });
    if (steps > 1 && sIdx < steps - 1) {
      await new Promise((r) => setTimeout(r, 85));
    }
  }
}

async function executeLiveFeedJobs(jobs: LiveCalibrationJob[]): Promise<void> {
  const urlCache = new Map<string, number[]>();
  const verifiedSourceIds = new Set<number>();

  // Process weather-station-temperature LAST so its rolling telemetry timestamps & updatedAt lead the workspace
  const ordered = [...jobs].sort((a, b) => {
    if (a.presetId === 'weather-station-temperature') return 1;
    if (b.presetId === 'weather-station-temperature') return -1;
    return 0;
  });

  for (const job of ordered) {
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
        await trainAndCalibrateJob(job, samples);
      }
    } catch (err) {
      console.warn(
        `Deferred live fetch skipped for project ${job.projectId}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}

export async function instantiatePresetProject(
  presetId: string,
  customName?: string,
): Promise<ProjectRecord> {
  const spec = PROJECT_PRESETS.find((p) => p.id === presetId);
  if (!spec) {
    throw new Error(`Unknown preset '${presetId}'`);
  }
  const dsMap = await ensureDefaultDataSources();
  await seedRealArchiveCsvIfNeeded(dsMap.csv);
  const { project, liveJob } = await createFromSpec(spec, dsMap, customName);
  if (liveJob) {
    void executeLiveFeedJobs([liveJob]);
  }
  return project;
}

export async function syncMissingPresetProjects(): Promise<{
  createdCount: number;
  createdProjects: ProjectRecord[];
  totalPresets: number;
}> {
  const [existingProjects, dsMap] = await Promise.all([
    listProjects(),
    ensureDefaultDataSources(),
  ]);
  await seedRealArchiveCsvIfNeeded(dsMap.csv);
  const existingNames = new Set(existingProjects.map((p) => p.name.toLowerCase()));
  const createdProjects: ProjectRecord[] = [];
  const liveJobs: LiveCalibrationJob[] = [];

  for (const spec of PROJECT_PRESETS) {
    if (existingNames.has(spec.name.toLowerCase())) continue;
    const { project, liveJob } = await createFromSpec(spec, dsMap);
    createdProjects.push(project);
    if (liveJob) liveJobs.push(liveJob);
  }

  if (liveJobs.length > 0) {
    void executeLiveFeedJobs(liveJobs);
  }

  return {
    createdCount: createdProjects.length,
    createdProjects,
    totalPresets: PROJECT_PRESETS.length,
  };
}

export async function recalibrateAllPresetProjects(): Promise<{
  calibratedProjects: number;
}> {
  const [existingProjects, dsMap] = await Promise.all([
    listProjects(),
    ensureDefaultDataSources(),
  ]);
  await seedRealArchiveCsvIfNeeded(dsMap.csv);

  const jobs: LiveCalibrationJob[] = [];
  for (const spec of PROJECT_PRESETS) {
    const project = existingProjects.find(
      (p) => p.name.toLowerCase() === spec.name.toLowerCase(),
    );
    if (!project) continue;
    const graph = spec.buildGraph(dsMap);
    await savePipeline(project.id, graph.nodes, graph.edges);
    const pipeline = await getPipeline(project.id);
    const job = buildLiveJob(
      project.id,
      spec,
      pipeline?.nodesJson || graph.nodes,
      pipeline?.edgesJson || graph.edges,
    );
    if (job) jobs.push(job);
  }

  await executeLiveFeedJobs(jobs);
  broadcastWs('catalog:provisioned', { projectCount: jobs.length });
  return { calibratedProjects: jobs.length };
}

export async function provisionInitialCatalogIfNeeded(): Promise<void> {
  const alreadyInitialized = await isCatalogInitialized();
  if (alreadyInitialized) return;

  const dsMap = await ensureDefaultDataSources();
  const liveJobs: LiveCalibrationJob[] = [];

  for (const spec of PROJECT_PRESETS) {
    const { liveJob } = await createFromSpec(spec, dsMap);
    if (liveJob) liveJobs.push(liveJob);
  }

  const coverage = getCoveredCatalogBlockCount();
  if (coverage.missingBlocks.length > 0) {
    console.warn('Warning: Provisioned presets missing blockTypes:', coverage.missingBlocks);
  } else {
    console.log(
      `Provisioned ${PROJECT_PRESETS.length} preset projects utilizing all ${NODE_CATALOG.length} catalog blocks.`,
    );
  }

  await markCatalogInitialized();

  void (async () => {
    await seedRealArchiveCsvIfNeeded(dsMap.csv);
    await executeLiveFeedJobs(liveJobs);
    broadcastWs('catalog:provisioned', { projectCount: PROJECT_PRESETS.length });
  })();
}
