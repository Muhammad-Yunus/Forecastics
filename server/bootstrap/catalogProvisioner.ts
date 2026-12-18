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
  listProjects,
  markCatalogInitialized,
  updateDataSource,
  upsertDeployment,
} from '../db/repository.ts';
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
import type { ProjectRecord } from '../../src/types/foresense.ts';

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
    // Fallback matching by protocol if user renamed sources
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
  liveJob?: {
    projectId: number;
    url: string;
    jsonPath: string;
    sourceName: string;
    dataSourceId?: number;
  };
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

  await upsertDeployment(project.id, {
    apiStatus: spec.apiActive ? 'Active' : 'Stopped',
    targetMcu: spec.targetMcu,
    horizonSteps: spec.horizonSteps,
  });

  let liveJob:
    | {
        projectId: number;
        url: string;
        jsonPath: string;
        sourceName: string;
        dataSourceId?: number;
      }
    | undefined;

  if (spec.liveFeedUrl && spec.liveJsonPath) {
    const srcNode = graph.nodes.find((n) => n.data.category === 'sources');
    liveJob = {
      projectId: project.id,
      url: spec.liveFeedUrl,
      jsonPath: spec.liveJsonPath,
      sourceName: spec.sourceLabel,
      dataSourceId: srcNode?.data.dataSourceId ?? undefined,
    };
  }

  return { project, liveJob };
}

async function executeLiveFeedJobs(
  jobs: Array<{
    projectId: number;
    url: string;
    jsonPath: string;
    sourceName: string;
    dataSourceId?: number;
  }>,
): Promise<void> {
  const urlCache = new Map<string, number[]>();
  const verifiedSourceIds = new Set<number>();

  for (const job of jobs) {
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
  const existingNames = new Set(existingProjects.map((p) => p.name.toLowerCase()));
  const createdProjects: ProjectRecord[] = [];
  const liveJobs: Array<{
    projectId: number;
    url: string;
    jsonPath: string;
    sourceName: string;
    dataSourceId?: number;
  }> = [];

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

export async function provisionInitialCatalogIfNeeded(): Promise<void> {
  const alreadyInitialized = await isCatalogInitialized();
  if (alreadyInitialized) return;

  const dsMap = await ensureDefaultDataSources();
  const liveJobs: Array<{
    projectId: number;
    url: string;
    jsonPath: string;
    sourceName: string;
    dataSourceId?: number;
  }> = [];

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
    await executeLiveFeedJobs(liveJobs);
    broadcastWs('catalog:provisioned', { projectCount: PROJECT_PRESETS.length });
  })();
}
