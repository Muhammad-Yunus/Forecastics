import ModbusRTU from 'modbus-serial';
import mqtt, { type MqttClient } from 'mqtt';
import net from 'node:net';
import type { WebSocket, WebSocketServer } from 'ws';
import type { PayloadParserType, PipelineNode } from '../../src/types/foresense.ts';
import {
  getDataSourceRawById,
  getLatestModel,
  getPipeline,
  getProjectById,
  insertTelemetryLog,
  updateDataSource,
  updateProject,
} from '../db/repository.ts';
import {
  executePipelineGraph,
  parseCsvNumericColumn,
  type TrainedModelWeights,
} from '../engine/forecastEngine.ts';
import { getObject } from '../storage/rustfs.ts';
import { recordTrace } from '../utils/tracer.ts';

interface StreamSession {
  projectId: number;
  dataSourceId: number | null;
  mode: 'mqtt' | 'csv' | 'webhook' | 'serial' | 'modbus' | 'http_poll';
  mqttClient?: MqttClient;
  replayTimer?: NodeJS.Timeout;
  pollTimer?: NodeJS.Timeout;
  active: boolean;
  consecutiveErrors?: number;
}

const activeSessions = new Map<number, StreamSession>();
const projectBuffers = new Map<number, number[]>();
const sourceBuffers = new Map<number, number[]>();
const projectExecutionCache = new Map<number, ReturnType<typeof executePipelineGraph>>();
let wssRef: WebSocketServer | null = null;

export function setWebSocketServer(wss: WebSocketServer) {
  wssRef = wss;
}

export function getActiveWsClientCount(): number {
  if (!wssRef) return 0;
  let count = 0;
  wssRef.clients.forEach((client) => {
    if (client.readyState === 1) count++;
  });
  return count;
}

export function getActiveStreamCount(): number {
  let count = 0;
  for (const s of activeSessions.values()) {
    if (s.active) count++;
  }
  return count;
}

export function getProjectBuffer(projectId: number): number[] {
  return projectBuffers.get(projectId) || [];
}

export function setProjectBuffer(projectId: number, values: number[]): void {
  projectBuffers.set(projectId, values.slice(-512));
}

export function appendProjectSamples(projectId: number, values: number[]): number[] {
  const buf = projectBuffers.get(projectId) || [];
  const next = [...buf, ...values.filter((v) => Number.isFinite(v))].slice(-512);
  projectBuffers.set(projectId, next);
  return next;
}

export function appendSourceSamples(dataSourceId: number, values: number[]): number[] {
  const buf = sourceBuffers.get(dataSourceId) || [];
  const next = [...buf, ...values.filter((v) => Number.isFinite(v))].slice(-512);
  sourceBuffers.set(dataSourceId, next);
  return next;
}

export function getLatestExecution(projectId: number) {
  return projectExecutionCache.get(projectId) || null;
}

export function broadcastWs(event: string, payload: unknown): void {
  if (!wssRef) return;
  const message = JSON.stringify({ event, payload, ts: Date.now() });
  wssRef.clients.forEach((client: WebSocket) => {
    if (client.readyState === 1) {
      client.send(message);
    }
  });
}

export function parseIncomingPayload(
  raw: Buffer | string,
  parser: PayloadParserType,
  preferredField?: string,
): number[] {
  const text = typeof raw === 'string' ? raw : raw.toString('utf8');
  if (parser === 'Raw Float32 Binary' && Buffer.isBuffer(raw) && raw.length >= 4) {
    const out: number[] = [];
    for (let i = 0; i + 4 <= raw.length; i += 4) {
      const val = raw.readFloatLE(i);
      if (Number.isFinite(val)) out.push(val);
    }
    return out;
  }

  if (parser === 'CSV Delimited (Timestamp, Values)') {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const vals: number[] = [];
    for (const line of lines) {
      const parts = line.split(',').map((p) => Number(p.trim()));
      const numeric = parts.filter((n) => Number.isFinite(n));
      if (numeric.length > 0) {
        vals.push(numeric[numeric.length - 1]);
      }
    }
    return vals;
  }

  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === 'number' && Number.isFinite(parsed)) return [parsed];
    if (Array.isArray(parsed)) {
      return parsed.map(Number).filter((n) => Number.isFinite(n));
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (preferredField && preferredField.trim()) {
        const pathParts = preferredField.trim().split('.');
        let cur: unknown = obj;
        for (const part of pathParts) {
          if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
            cur = (cur as Record<string, unknown>)[part];
          } else {
            cur = undefined;
            break;
          }
        }
        if (Array.isArray(cur)) {
          const nums = cur.map(Number).filter((n) => Number.isFinite(n));
          if (nums.length > 0) return nums;
        } else if (typeof cur === 'number' && Number.isFinite(cur)) {
          return [cur];
        }
      }

      // Open-Meteo / hourly weather or air-quality API format: { hourly: { temperature_2m: [...] } }
      if (obj['hourly'] && typeof obj['hourly'] === 'object') {
        const hourly = obj['hourly'] as Record<string, unknown>;
        for (const [k, v] of Object.entries(hourly)) {
          if (k !== 'time' && Array.isArray(v)) {
            const nums = v.map(Number).filter((n) => Number.isFinite(n));
            if (nums.length > 0) return nums;
          }
        }
      }

      // Open-Meteo Flood/Hydrology daily format: { daily: { river_discharge: [...] } }
      if (obj['daily'] && typeof obj['daily'] === 'object') {
        const daily = obj['daily'] as Record<string, unknown>;
        for (const [k, v] of Object.entries(daily)) {
          if (k !== 'time' && Array.isArray(v)) {
            const nums = v.map(Number).filter((n) => Number.isFinite(n));
            if (nums.length > 0) return nums;
          }
        }
      }

      if (Array.isArray(obj['values'])) {
        return obj['values'].map(Number).filter((n) => Number.isFinite(n));
      }
      if (Array.isArray(obj['series'])) {
        return obj['series'].map(Number).filter((n) => Number.isFinite(n));
      }
      for (const key of [
        'temperature',
        'temperature_c',
        'temperature_2m',
        'value',
        'humidity',
        'pressure',
        'reading',
        'val',
        'y',
      ]) {
        const candidate = Number(obj[key]);
        if (Number.isFinite(candidate)) return [candidate];
      }
      for (const v of Object.values(obj)) {
        if (typeof v === 'number' && Number.isFinite(v)) return [v];
      }
    }
  } catch {
    const maybeNum = Number(text.trim());
    if (Number.isFinite(maybeNum)) return [maybeNum];
  }
  return [];
}

async function loadTrainedWeightsForProject(projectId: number): Promise<TrainedModelWeights | null> {
  const model = await getLatestModel(projectId);
  if (!model) return null;
  const buf = await getObject(model.rustfsWeightsKey);
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString('utf8')) as TrainedModelWeights;
  } catch {
    return null;
  }
}

export async function buildPerSourceSeries(nodes: PipelineNode[]): Promise<Record<number, number[]>> {
  const out: Record<number, number[]> = {};
  for (const node of nodes) {
    if (node.data?.category !== 'sources') continue;
    const dsId = node.data?.dataSourceId;
    if (!dsId) continue;

    const memBuf = sourceBuffers.get(dsId);
    if (memBuf && memBuf.length > 0) {
      out[dsId] = memBuf;
      continue;
    }

    const raw = await getDataSourceRawById(dsId);
    if (raw?.record.rustfsObjectKey) {
      const obj = await getObject(raw.record.rustfsObjectKey);
      if (obj) {
        const col = String(node.data?.params?.['column'] || '');
        const parsed = parseCsvNumericColumn(obj, col || undefined);
        if (parsed.values.length > 0) {
          sourceBuffers.set(dsId, parsed.values.slice(-512));
          out[dsId] = parsed.values.slice(-512);
        }
      }
    }
  }
  return out;
}

export async function runPipelineInferenceAndLog(params: {
  projectId: number;
  sourceName: string;
  dataSourceId?: number | null;
  samples?: number[];
  replaceBuffer?: boolean;
  persistLog?: boolean;
}) {
  const project = await getProjectById(params.projectId);
  if (!project) return null;

  const cleanSamples = params.samples?.filter((v) => Number.isFinite(v));
  if (cleanSamples && params.dataSourceId) {
    if (params.replaceBuffer) {
      sourceBuffers.set(params.dataSourceId, cleanSamples.slice(-512));
    } else {
      appendSourceSamples(params.dataSourceId, cleanSamples);
    }
  }

  let series: number[];
  if (cleanSamples) {
    if (params.replaceBuffer) {
      setProjectBuffer(params.projectId, cleanSamples);
      series = getProjectBuffer(params.projectId);
    } else {
      series = appendProjectSamples(params.projectId, cleanSamples);
    }
  } else {
    series = getProjectBuffer(params.projectId);
  }

  const pipeline = await getPipeline(params.projectId);
  const nodes = pipeline?.nodesJson || [];
  const sourceNodeCount = nodes.filter((n) => n.data?.category === 'sources').length;
  const perSourceSeries = sourceNodeCount > 1 ? await buildPerSourceSeries(nodes) : {};

  if (series.length === 0 && Object.keys(perSourceSeries).length === 0) {
    return null;
  }

  const weights = await loadTrainedWeightsForProject(params.projectId);
  const result = executePipelineGraph({
    projectId: params.projectId,
    projectName: project.name,
    nodes,
    edges: pipeline?.edgesJson || [],
    inputSeries: series,
    perSourceSeries,
    trainedWeights: weights,
  });

  projectExecutionCache.set(params.projectId, result);

  await updateProject(params.projectId, {
    sparklineJson: result.historical.slice(-24),
    forecastPreviewJson: {
      historical: result.historical.slice(-24),
      forecast: result.forecast.slice(0, 12),
      upper: result.confidenceUpper.slice(0, 12),
      lower: result.confidenceLower.slice(0, 12),
    },
  });

  if (params.persistLog !== false) {
    const activeSeries = result.historical.length ? result.historical : series;
    const meanVal =
      activeSeries.length > 0
        ? Number((activeSeries.reduce((a, b) => a + b, 0) / activeSeries.length).toFixed(2))
        : 0;
    const hasAnomaly = result.anomalies.length > 0 || result.driftSummary.detected;
    const level: 'INFO' | 'WARN' = hasAnomaly ? 'WARN' : 'INFO';
    const topAnomaly = result.anomalies[result.anomalies.length - 1];
    const message = hasAnomaly && topAnomaly
      ? `Anomaly/Drift [${topAnomaly.detector}]: ${topAnomaly.reason} | MAE: ${result.mae} | CUSUM max: ${result.driftSummary.cusumMax} | Latency: ${result.latencyMs} ms`
      : `Window ${activeSeries.length} (${params.sourceName}) | Mean: ${meanVal} | MAE: ${result.mae} | RMSE: ${result.rmse} | Horizon: +${result.horizonSteps}`;

    const log = await insertTelemetryLog({
      projectId: params.projectId,
      sourceName: params.sourceName,
      level,
      message,
      meanValue: meanVal,
      mae: result.mae,
      rmse: result.rmse,
      mape: result.mape,
      latencyMs: result.latencyMs,
      withinCi: result.withinCiPct,
      forecastJson: {
        historical: result.historical.slice(-24),
        forecast: result.forecast.slice(0, 12),
        upper: result.confidenceUpper.slice(0, 12),
        lower: result.confidenceLower.slice(0, 12),
      },
    });
    broadcastWs('telemetry:log', log);
  }

  if (result.diagnostics && result.diagnostics.length > 0) {
    recordTrace({
      level: 'WARN',
      component: 'engine',
      projectId: params.projectId,
      message: result.diagnostics.join(' | '),
      metadata: { sourceName: params.sourceName },
    });
  }

  broadcastWs('pipeline:execution', result);
  return result;
}

export async function fetchHttpJsonSeries(urlStr: string, jsonPath?: string): Promise<number[]> {
  let currentUrl = new URL(urlStr.trim());
  for (let hop = 0; hop < 3; hop++) {
    if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
      throw new Error('Only http/https schemes supported');
    }
    if (isPrivateOrLoopbackHost(currentUrl.hostname)) {
      recordTrace({
        level: 'WARN',
        component: 'connector',
        message: `Blocked outbound SSRF target host: ${currentUrl.hostname}`,
      });
      throw new Error('Outbound fetch blocked for private/loopback host');
    }
    const res = await fetch(currentUrl.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error(`HTTP ${res.status} redirect without location`);
      currentUrl = new URL(location, currentUrl);
      continue;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${currentUrl.hostname}`);
    }
    const text = await res.text();
    return parseIncomingPayload(text, 'JSON Formatted (Sensor Payload)', jsonPath);
  }
  throw new Error('Too many HTTP redirects while polling endpoint');
}

export async function testDataSourceConnection(dataSourceId: number): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
}> {
  const raw = await getDataSourceRawById(dataSourceId);
  if (!raw) throw new Error('Data source not found');
  const { record, usernamePlain, secretPlain } = raw;
  const start = performance.now();

  if (record.protocolType === 'MQTT Broker') {
    const { brokerUrl } = parseMqttEndpoint(record.endpointUrl);
    if (!brokerUrl) {
      await updateDataSource(dataSourceId, { status: 'Offline', lastLatencyMs: null });
      return { ok: false, latencyMs: 0, message: 'Specify a valid mqtt:// or mqtts:// broker URL.' };
    }
    return new Promise((resolve) => {
      let settled = false;
      const client = mqtt.connect(brokerUrl, {
        clientId: record.clientId || `foresense_probe_${Date.now()}`,
        username: usernamePlain || undefined,
        password: secretPlain || undefined,
        connectTimeout: 3500,
        reconnectPeriod: 0,
      });

      const finish = async (ok: boolean, msg: string) => {
        if (settled) return;
        settled = true;
        const latencyMs = Number((performance.now() - start).toFixed(1));
        try {
          client.end(true);
        } catch {
          // ignore
        }
        await updateDataSource(dataSourceId, {
          status: ok ? 'Ready' : 'Offline',
          lastLatencyMs: ok ? latencyMs : null,
        });
        resolve({ ok, latencyMs, message: msg });
      };

      client.on('connect', () => void finish(true, `Connected to MQTT broker (${brokerUrl})`));
      client.on('error', (err) => void finish(false, `MQTT connection failed: ${err.message}`));
      setTimeout(() => void finish(false, 'MQTT connection timed out after 3.5s'), 3600);
    });
  }

  if (record.protocolType === 'Modbus RTU/TCP') {
    const parsed = parseModbusEndpoint(record.endpointUrl);
    if (!parsed.host) {
      await updateDataSource(dataSourceId, { status: 'Offline', lastLatencyMs: null });
      return {
        ok: false,
        latencyMs: 0,
        message: 'Modbus TCP requires host:port (e.g., 192.168.10.45:502).',
      };
    }
    const client = new ModbusRTU();
    try {
      client.setTimeout(3000);
      await client.connectTCP(parsed.host, { port: parsed.port });
      client.setID(parsed.unitId);
      const reg = await client.readHoldingRegisters(parsed.registerAddr, 2);
      const latencyMs = Number((performance.now() - start).toFixed(1));
      client.close(() => {});
      await updateDataSource(dataSourceId, { status: 'Ready', lastLatencyMs: latencyMs });
      return {
        ok: true,
        latencyMs,
        message: `Modbus TCP register read OK (${reg.data.join(', ')})`,
      };
    } catch (err) {
      try {
        client.close(() => {});
      } catch {
        // ignore
      }
      await updateDataSource(dataSourceId, { status: 'Offline', lastLatencyMs: null });
      return {
        ok: false,
        latencyMs: Number((performance.now() - start).toFixed(1)),
        message: `Modbus probe failed: ${err instanceof Error ? err.message : 'Unreachable'}`,
      };
    }
  }

  if (record.protocolType === 'File / Dataset') {
    if (!record.rustfsObjectKey) {
      await updateDataSource(dataSourceId, { status: 'Offline', lastLatencyMs: null });
      return { ok: false, latencyMs: 0, message: 'No CSV file uploaded yet. Click Load CSV to upload.' };
    }
    const buf = await getObject(record.rustfsObjectKey);
    const latencyMs = Number((performance.now() - start).toFixed(1));
    if (!buf) {
      await updateDataSource(dataSourceId, { status: 'Offline', lastLatencyMs: null });
      return { ok: false, latencyMs, message: 'Dataset object missing in RustFS / storage.' };
    }
    const parsed = parseCsvNumericColumn(buf);
    await updateDataSource(dataSourceId, {
      status: 'Ready',
      lastLatencyMs: latencyMs,
      rowCount: parsed.values.length,
    });
    return {
      ok: true,
      latencyMs,
      message: `Verified dataset in object storage (${parsed.values.length} numeric rows)`,
    };
  }

  if (record.protocolType === 'HTTP Webhook') {
    const endpoint = record.endpointUrl.trim();
    if (endpoint.startsWith('/') || endpoint.startsWith('POST /')) {
      const latencyMs = Number((performance.now() - start).toFixed(1));
      await updateDataSource(dataSourceId, { status: 'Ready', lastLatencyMs: latencyMs });
      return {
        ok: true,
        latencyMs,
        message: `Inbound HTTP webhook listener ready (${endpoint})`,
      };
    }
    try {
      const nums = await fetchHttpJsonSeries(endpoint);
      const latencyMs = Number((performance.now() - start).toFixed(1));
      await updateDataSource(dataSourceId, {
        status: 'Ready',
        lastLatencyMs: latencyMs,
        rowCount: nums.length > 0 ? nums.length : null,
      });
      return {
        ok: true,
        latencyMs,
        message:
          nums.length > 0
            ? `HTTP JSON endpoint reachable (${nums.length} numeric samples parsed)`
            : 'HTTP endpoint reachable (200 OK)',
      };
    } catch (err) {
      await updateDataSource(dataSourceId, { status: 'Offline', lastLatencyMs: null });
      return {
        ok: false,
        latencyMs: 0,
        message: err instanceof Error ? err.message : 'HTTP test failed',
      };
    }
  }

  return {
    ok: true,
    latencyMs: 0,
    message: 'Use "Connect Serial" to open a local UART port via browser Web Serial.',
  };
}

export async function startProjectStream(projectId: number, dataSourceId: number): Promise<void> {
  await stopProjectStream(projectId);

  const raw = await getDataSourceRawById(dataSourceId);
  if (!raw) throw new Error('Data source not found');
  const { record, usernamePlain, secretPlain } = raw;

  if (record.protocolType === 'File / Dataset') {
    if (!record.rustfsObjectKey) throw new Error('Upload a CSV dataset first before replaying.');
    const buf = await getObject(record.rustfsObjectKey);
    if (!buf) throw new Error('Dataset object not found in storage.');
    const parsed = parseCsvNumericColumn(buf);
    if (parsed.values.length === 0) throw new Error('Uploaded CSV contains no numeric rows.');

    const windowInit = parsed.values.slice(0, Math.min(48, parsed.values.length));
    setProjectBuffer(projectId, windowInit);
    sourceBuffers.set(dataSourceId, windowInit);
    let cursor = windowInit.length;

    const session: StreamSession = {
      projectId,
      dataSourceId,
      mode: 'csv',
      active: true,
    };
    activeSessions.set(projectId, session);
    await updateDataSource(dataSourceId, { status: 'Streaming' });
    await runPipelineInferenceAndLog({ projectId, dataSourceId, sourceName: record.name });

    if (parsed.values.length > cursor) {
      session.replayTimer = setInterval(() => {
        if (!session.active) return;
        const nextVal = parsed.values[cursor % parsed.values.length];
        cursor++;
        void runPipelineInferenceAndLog({
          projectId,
          dataSourceId,
          sourceName: `${record.name} (CSV Replay)`,
          samples: [nextVal],
        });
      }, 1500);
    }
    return;
  }

  if (record.protocolType === 'MQTT Broker') {
    const { brokerUrl, topic } = parseMqttEndpoint(record.endpointUrl);
    if (!brokerUrl) throw new Error('Invalid MQTT broker URL');

    const client = mqtt.connect(brokerUrl, {
      clientId: record.clientId || `foresense_${projectId}_${Date.now()}`,
      username: usernamePlain || undefined,
      password: secretPlain || undefined,
      connectTimeout: 5000,
    });

    const session: StreamSession = {
      projectId,
      dataSourceId,
      mode: 'mqtt',
      mqttClient: client,
      active: true,
    };
    activeSessions.set(projectId, session);

    client.on('connect', () => {
      void updateDataSource(dataSourceId, { status: 'Streaming' });
      client.subscribe(topic || '#');
      void insertTelemetryLog({
        projectId,
        sourceName: record.name,
        level: 'INFO',
        message: `Connected to MQTT broker ${brokerUrl} | Subscribed topic: ${topic || '#'}`,
      }).then((log) => broadcastWs('telemetry:log', log));
    });

    client.on('message', (_topic, payload) => {
      const nums = parseIncomingPayload(payload, record.payloadParser);
      if (nums.length > 0) {
        void runPipelineInferenceAndLog({
          projectId,
          dataSourceId,
          sourceName: `MQTT: ${topic || record.name}`,
          samples: nums,
        });
      }
    });

    client.on('error', (err) => {
      session.consecutiveErrors = (session.consecutiveErrors || 0) + 1;
      recordTrace({
        level: 'ERROR',
        component: 'connector',
        projectId,
        errorCode: 'MQTT_STREAM_ERROR',
        message: `MQTT error on ${record.name}: ${err.message}`,
        stack: err.stack,
      });
      void insertTelemetryLog({
        projectId,
        sourceName: record.name,
        level: 'ERROR',
        message: `MQTT error: ${err.message}`,
      }).then((log) => broadcastWs('telemetry:log', log));
      if (session.consecutiveErrors >= 5) {
        recordTrace({
          level: 'WARN',
          component: 'connector',
          projectId,
          errorCode: 'MQTT_CIRCUIT_OPEN',
          message: `Auto-stopping MQTT stream for ${record.name} after 5 consecutive failures`,
        });
        void stopProjectStream(projectId);
      }
    });
    return;
  }

  if (record.protocolType === 'Modbus RTU/TCP') {
    const parsed = parseModbusEndpoint(record.endpointUrl);
    if (!parsed.host) throw new Error('Invalid Modbus TCP endpoint');

    const session: StreamSession = {
      projectId,
      dataSourceId,
      mode: 'modbus',
      active: true,
      consecutiveErrors: 0,
    };
    activeSessions.set(projectId, session);
    await updateDataSource(dataSourceId, { status: 'Streaming' });

    const pollOnce = async () => {
      const client = new ModbusRTU();
      try {
        client.setTimeout(2000);
        await client.connectTCP(parsed.host, { port: parsed.port });
        client.setID(parsed.unitId);
        const reg = await client.readHoldingRegisters(parsed.registerAddr, 1);
        client.close(() => {});
        session.consecutiveErrors = 0;
        if (reg.data.length > 0) {
          await runPipelineInferenceAndLog({
            projectId,
            dataSourceId,
            sourceName: `Modbus: ${parsed.host}:${parsed.port}`,
            samples: [reg.data[0]],
          });
        }
      } catch (err) {
        try {
          client.close(() => {});
        } catch {
          // ignore
        }
        session.consecutiveErrors = (session.consecutiveErrors || 0) + 1;
        const msg = err instanceof Error ? err.message : 'Timeout';
        recordTrace({
          level: 'ERROR',
          component: 'connector',
          projectId,
          errorCode: 'MODBUS_READ_ERROR',
          message: `Modbus read failed (${parsed.host}:${parsed.port}): ${msg}`,
          stack: err instanceof Error ? err.stack : undefined,
        });
        const log = await insertTelemetryLog({
          projectId,
          sourceName: record.name,
          level: 'ERROR',
          message: `Modbus read error: ${msg}`,
        });
        broadcastWs('telemetry:log', log);
        if (session.consecutiveErrors >= 5) {
          recordTrace({
            level: 'WARN',
            component: 'connector',
            projectId,
            errorCode: 'MODBUS_CIRCUIT_OPEN',
            message: `Auto-stopping Modbus stream for ${record.name} after 5 consecutive timeouts`,
          });
          await stopProjectStream(projectId);
        }
      }
    };

    void pollOnce();
    session.pollTimer = setInterval(() => {
      if (session.active) void pollOnce();
    }, 2000);
    return;
  }

  if (record.protocolType === 'HTTP Webhook' && record.endpointUrl.startsWith('http')) {
    const pipeline = await getPipeline(projectId);
    const srcNode = (pipeline?.nodesJson || []).find(
      (n) => n.data?.category === 'sources' && (!n.data?.dataSourceId || n.data.dataSourceId === dataSourceId),
    );
    const jsonPath = String(srcNode?.data?.params?.['jsonPath'] || '');
    const session: StreamSession = {
      projectId,
      dataSourceId,
      mode: 'http_poll',
      active: true,
    };
    activeSessions.set(projectId, session);
    await updateDataSource(dataSourceId, { status: 'Streaming' });

    const nums = await fetchHttpJsonSeries(record.endpointUrl, jsonPath || undefined);
    if (nums.length > 0) {
      await runPipelineInferenceAndLog({
        projectId,
        dataSourceId,
        sourceName: record.name,
        samples: nums,
        replaceBuffer: true,
      });
    }
    return;
  }

  throw new Error(
    `${record.protocolType} pushes samples via POST /api/v1/ingest/:slug or browser Web Serial.`,
  );
}

export async function stopProjectStream(projectId: number): Promise<void> {
  const existing = activeSessions.get(projectId);
  if (!existing) return;
  existing.active = false;
  if (existing.replayTimer) clearInterval(existing.replayTimer);
  if (existing.pollTimer) clearInterval(existing.pollTimer);
  if (existing.mqttClient) {
    try {
      existing.mqttClient.end(true);
    } catch {
      // ignore
    }
  }
  if (existing.dataSourceId) {
    await updateDataSource(existing.dataSourceId, { status: 'Ready' });
  }
  activeSessions.delete(projectId);
}

export async function shutdownAllConnectors(): Promise<void> {
  for (const projectId of [...activeSessions.keys()]) {
    await stopProjectStream(projectId);
  }
}

export function isProjectStreaming(projectId: number): boolean {
  return activeSessions.get(projectId)?.active === true;
}

function parseMqttEndpoint(endpoint: string): { brokerUrl: string; topic: string } {
  const parts = endpoint.split('|').map((p) => p.trim());
  const first = parts[0] || '';
  const second = parts[1] || '';
  if (
    first.startsWith('mqtt://') ||
    first.startsWith('mqtts://') ||
    first.startsWith('ws://') ||
    first.startsWith('wss://')
  ) {
    return { brokerUrl: first, topic: second };
  }
  return { brokerUrl: '', topic: first };
}

function parseModbusEndpoint(endpoint: string): {
  host: string;
  port: number;
  unitId: number;
  registerAddr: number;
} {
  const hostMatch = endpoint.match(/([0-9a-zA-Z.-]+):(\d+)/);
  const unitMatch = endpoint.match(/Unit\s*ID:\s*(\d+)/i);
  const regMatch = endpoint.match(/0x([0-9a-fA-F]+)/);
  return {
    host: hostMatch ? hostMatch[1] : '',
    port: hostMatch ? Number(hostMatch[2]) : 502,
    unitId: unitMatch ? Number(unitMatch[1]) : 1,
    registerAddr: regMatch ? parseInt(regMatch[1], 16) : 0,
  };
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === 'metadata.google.internal'
  ) {
    return true;
  }

  const ipv4Candidate = h.startsWith('::ffff:') ? h.slice(7) : h;
  const ipVer = net.isIP(ipv4Candidate);
  if (ipVer === 4) {
    const octets = ipv4Candidate.split('.').map(Number);
    if (octets[0] === 0 || octets[0] === 127 || octets[0] === 10) return true;
    if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
    if (octets[0] === 192 && octets[1] === 168) return true;
    if (octets[0] === 169 && octets[1] === 254) return true;
    if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) return true;
  } else if (net.isIP(h) === 6) {
    if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
      return true;
    }
  }
  return false;
}
