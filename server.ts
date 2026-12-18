import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import http from 'node:http';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import {
  buildPerSourceSeries,
  fetchHttpJsonSeries,
  getActiveStreamCount,
  getActiveWsClientCount,
  getLatestExecution,
  getProjectBuffer,
  isProjectStreaming,
  parseIncomingPayload,
  runPipelineInferenceAndLog,
  setProjectBuffer,
  setWebSocketServer,
  shutdownAllConnectors,
  startProjectStream,
  stopProjectStream,
  testDataSourceConnection,
  broadcastWs,
} from './server/connectors/connectorManager.ts';
import {
  instantiatePresetProject,
  provisionInitialCatalogIfNeeded,
  syncMissingPresetProjects,
} from './server/bootstrap/catalogProvisioner.ts';
import {
  PROJECT_PRESETS,
  getCoveredCatalogBlockCount,
  getPresetBlockTypes,
} from './src/data/projectPresets.ts';
import {
  checkPostgresConnection,
  closePgPool,
  isPgCurrentlyConnected,
  isPostgresConfigured,
} from './server/db/index.ts';
import {
  clearTelemetryLogs,
  createDataSource,
  createModel,
  createProject,
  deleteDataSource,
  deleteProject,
  getDashboardSummary,
  getDataSourceRawById,
  getDeployment,
  getDeploymentWithHash,
  getLatestModel,
  getPipeline,
  getProjectById,
  getProjectBySlug,
  initRepository,
  insertTelemetryLog,
  listDataSources,
  listProjects,
  listTelemetryLogs,
  savePipeline,
  updateDataSource,
  updateModelFirmwareKey,
  updateProject,
  upsertDeployment,
} from './server/db/repository.ts';
import {
  executePipelineGraph,
  parseCsvNumericColumn,
  trainPipelineModel,
  type TrainedModelWeights,
} from './server/engine/forecastEngine.ts';
import {
  buildEsp32FirmwareZip,
  buildFirmwareManifest,
  estimateFirmwareFootprint,
} from './server/firmware/esp32Generator.ts';
import { getObject, getObjectStorageStatus, putObject } from './server/storage/rustfs.ts';
import { generateApiToken, hashToken } from './server/utils/crypto.ts';
import {
  clearTraces,
  generateTraceId,
  getTraceSummary,
  listTraces,
  recordTrace,
  setTraceBroadcaster,
  type TraceComponent,
  type TraceLevel,
} from './server/utils/tracer.ts';
import type { PipelineEdge, PipelineNode } from './src/types/foresense.ts';

const PORT = 3000;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.enum([
    'Climate & Weather',
    'Ambient & Environment',
    'Agriculture',
    'Urban & Smart City',
    'Hydrology',
  ]),
  status: z.enum(['Deployed API', 'ESP32-S3 Ready', 'Experiment', 'Draft']).optional(),
  samplingRateHz: z.number().positive().max(100000).optional(),
  windowSize: z.number().int().min(4).max(100000).optional(),
  windowUnit: z.string().trim().min(1).max(16).optional(),
  modelSummary: z.string().trim().max(120).optional(),
  sourceLabel: z.string().trim().max(120).optional(),
  nodesJson: z.array(z.any()).optional(),
  edgesJson: z.array(z.any()).optional(),
});

const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    category: z
      .enum([
        'Climate & Weather',
        'Ambient & Environment',
        'Agriculture',
        'Urban & Smart City',
        'Hydrology',
      ])
      .optional(),
    status: z.enum(['Deployed API', 'ESP32-S3 Ready', 'Experiment', 'Draft']).optional(),
    samplingRateHz: z.number().positive().max(100000).optional(),
    windowSize: z.number().int().min(4).max(100000).optional(),
    windowUnit: z.string().trim().min(1).max(16).optional(),
    modelSummary: z.string().trim().max(120).optional(),
    sourceLabel: z.string().trim().max(120).optional(),
  })
  .strict();

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function getTraceId(res: Response): string {
  return typeof res.locals['traceId'] === 'string' ? res.locals['traceId'] : generateTraceId();
}

const savePipelineSchema = z.object({
  nodesJson: z.array(z.any()),
  edgesJson: z.array(z.any()),
});

const dataSourceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  protocolType: z.enum([
    'MQTT Broker',
    'Modbus RTU/TCP',
    'HTTP Webhook',
    'Web Serial',
    'File / Dataset',
  ]),
  endpointUrl: z.string().trim().max(500),
  clientId: z.string().trim().max(160).optional(),
  username: z.string().max(200).optional(),
  secret: z.string().max(500).optional(),
  channelColumns: z.string().trim().max(300).optional(),
  payloadParser: z
    .enum([
      'JSON Formatted (Sensor Payload)',
      'CSV Delimited (Timestamp, Values)',
      'Raw Float32 Binary',
    ])
    .optional(),
});

const deploymentPatchSchema = z.object({
  apiStatus: z.enum(['Active', 'Stopped']).optional(),
  deployMode: z.enum(['HTTP REST Endpoint', 'MQTT Worker']).optional(),
  mqttBroker: z.string().max(300).optional(),
  inputTopic: z.string().max(200).optional(),
  outputTopic: z.string().max(200).optional(),
  targetMcu: z.enum(['ESP32', 'ESP32-S3']).optional(),
  quantization: z
    .enum(['INT8 Quantized (CMSIS/ESP-DSP)', 'FP16 Half-Precision', 'FP32 Float'])
    .optional(),
  enableFastFft: z.boolean().optional(),
  windowing: z.enum(['Hamming', 'Hann', 'Blackman', 'Rectangular']).optional(),
  horizonSteps: z.number().int().min(4).max(168).optional(),
});

async function resolveSeriesForProject(
  projectId: number,
  suppliedSeries?: number[],
  dataSourceId?: number | null,
): Promise<{ series: number[]; sourceLabel: string; isFullSnapshot: boolean }> {
  if (suppliedSeries && suppliedSeries.length > 0) {
    const clean = suppliedSeries.map(Number).filter((n) => Number.isFinite(n));
    return { series: clean, sourceLabel: 'API Payload', isFullSnapshot: clean.length >= 12 };
  }

  const buffered = getProjectBuffer(projectId);
  if (buffered.length >= 6) {
    return { series: buffered, sourceLabel: 'Live Stream Buffer', isFullSnapshot: true };
  }

  const pipeline = await getPipeline(projectId);
  const srcNode = (pipeline?.nodesJson || []).find((n) => n.data?.category === 'sources');
  const candidateSourceId = dataSourceId ?? srcNode?.data?.dataSourceId ?? null;

  if (candidateSourceId) {
    const raw = await getDataSourceRawById(candidateSourceId);
    if (raw?.record.rustfsObjectKey) {
      const obj = await getObject(raw.record.rustfsObjectKey);
      if (obj) {
        const col = String(srcNode?.data?.params?.['column'] || '');
        const parsed = parseCsvNumericColumn(obj, col || undefined);
        if (parsed.values.length > 0) {
          setProjectBuffer(projectId, parsed.values);
          return {
            series: parsed.values,
            sourceLabel: `${raw.record.name} (${parsed.selectedColumn})`,
            isFullSnapshot: true,
          };
        }
      }
    }
    if (raw?.record.protocolType === 'HTTP Webhook' && raw.record.endpointUrl.startsWith('http')) {
      const jsonPath = String(srcNode?.data?.params?.['jsonPath'] || '');
      const nums = await fetchHttpJsonSeries(raw.record.endpointUrl, jsonPath || undefined);
      if (nums.length > 0) {
        setProjectBuffer(projectId, nums);
        return {
          series: nums,
          sourceLabel: jsonPath ? `${raw.record.name} (${jsonPath})` : raw.record.name,
          isFullSnapshot: true,
        };
      }
    }
  }

  const httpNode = (pipeline?.nodesJson || []).find(
    (n) =>
      ['weather_api_stream', 'open_meteo_air_quality', 'open_meteo_hydrology'].includes(
        n.data?.blockType || '',
      ) && String(n.data?.params?.['url'] || '').startsWith('http'),
  );
  if (httpNode) {
    const url = String(httpNode.data.params['url']);
    const jsonPath = String(httpNode.data.params['jsonPath'] || '');
    const nums = await fetchHttpJsonSeries(url, jsonPath || undefined);
    if (nums.length > 0) {
      setProjectBuffer(projectId, nums);
      return { series: nums, sourceLabel: httpNode.data.label, isFullSnapshot: true };
    }
  }

  return { series: buffered, sourceLabel: 'Unconfigured', isFullSnapshot: false };
}

async function loadModelWeights(projectId: number): Promise<TrainedModelWeights | null> {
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

async function startServer() {
  const repoMode = await initRepository();
  await provisionInitialCatalogIfNeeded();
  setTraceBroadcaster((trace) => broadcastWs('system:trace', trace));

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Request correlation & structured trace middleware
  app.use((req: Request, res: Response, next: NextFunction) => {
    const incomingId = req.header('x-request-id');
    const traceId = incomingId && /^[a-zA-Z0-9_-]{4,64}$/.test(incomingId) ? incomingId : generateTraceId();
    res.locals['traceId'] = traceId;
    res.setHeader('X-Request-Id', traceId);
    const startNs = process.hrtime.bigint();

    res.on('finish', () => {
      if (!req.path.startsWith('/api/')) return;
      if (req.path === '/api/system/traces' && req.method === 'GET') return;
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      const status = res.statusCode;
      const level: TraceLevel = status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO';
      const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
      if (level !== 'INFO' || isMutation || durationMs >= 500 || req.path.startsWith('/api/v1/')) {
        const projMatch = req.path.match(/\/projects\/(\d+)/);
        recordTrace({
          traceId,
          level,
          component: 'api',
          method: req.method,
          path: req.path,
          statusCode: status,
          durationMs,
          projectId: projMatch ? Number(projMatch[1]) : undefined,
          message: `${req.method} ${req.path} -> ${status} (${durationMs.toFixed(1)} ms)`,
        });
      }
    });

    next();
  });

  // System status & summary
  app.get(
    '/api/system/status',
    asyncHandler(async (_req: Request, res: Response) => {
      const [summary, objStatus] = await Promise.all([
        getDashboardSummary(),
        getObjectStorageStatus(),
      ]);
      const mem = process.memoryUsage();
      const traceStats = getTraceSummary();
      res.json({
        system: {
          databaseEngine:
            repoMode === 'postgres'
              ? 'PostgreSQL (Drizzle ORM)'
              : 'Embedded Server Store (PostgreSQL fallback)',
          postgresConfigured: isPostgresConfigured(),
          postgresConnected: isPgCurrentlyConnected(),
          objectStorageEngine: objStatus.rustfsConnected
            ? 'RustFS S3'
            : 'Local Artifact Object Store (RustFS fallback)',
          rustfsConfigured: objStatus.rustfsConfigured,
          rustfsBucket: objStatus.bucket,
          activeMqttStreams: getActiveStreamCount(),
          activeWsClients: getActiveWsClientCount(),
          encryptionAlgorithm: 'AES-256-GCM',
          uptimeSeconds: Math.round(process.uptime()),
          memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
          heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
          errorCount: traceStats.errorCount,
          warnCount: traceStats.warnCount,
          p95ApiMs: traceStats.p95ApiMs,
        },
        summary,
      });
    }),
  );

  // Comprehensive runtime health probe
  app.get(
    '/api/system/health',
    asyncHandler(async (_req: Request, res: Response) => {
      const t0 = performance.now();
      const pgConfigured = isPostgresConfigured();
      const pgOk = pgConfigured ? await checkPostgresConnection() : false;
      const dbLatencyMs = Number((performance.now() - t0).toFixed(2));
      const objStatus = await getObjectStorageStatus();
      const mem = process.memoryUsage();
      const traceSummary = getTraceSummary();

      res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
          memory: {
            rssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
            heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
            heapTotalMb: Number((mem.heapTotal / (1024 * 1024)).toFixed(1)),
          },
        database: {
          mode: repoMode,
          postgresConfigured: pgConfigured,
          postgresConnected: pgOk,
          probeLatencyMs: dbLatencyMs,
        },
        objectStorage: objStatus,
        realtime: {
          activeStreams: getActiveStreamCount(),
          activeWsClients: getActiveWsClientCount(),
        },
        traces: traceSummary,
      });
    }),
  );

  // Structured trace inspection & clearing
  app.get(
    '/api/system/traces',
    asyncHandler(async (req: Request, res: Response) => {
      const levelQ = req.query['level'] as string | undefined;
      const compQ = req.query['component'] as string | undefined;
      const traceIdQ = req.query['traceId'] as string | undefined;
      const projectIdQ = req.query['projectId'] ? Number(req.query['projectId']) : undefined;
      const limitQ = req.query['limit'] ? Number(req.query['limit']) : 150;

      const level: TraceLevel | undefined =
        levelQ === 'INFO' || levelQ === 'WARN' || levelQ === 'ERROR' ? levelQ : undefined;
      const validComponents: TraceComponent[] = [
        'api',
        'engine',
        'connector',
        'firmware',
        'storage',
        'db',
        'system',
      ];
      const component: TraceComponent | undefined =
        compQ && (validComponents as string[]).includes(compQ)
          ? (compQ as TraceComponent)
          : undefined;

      res.json({
        traces: listTraces({
          level,
          component,
          traceId: traceIdQ || undefined,
          projectId: Number.isInteger(projectIdQ) ? projectIdQ : undefined,
          limit: Number.isFinite(limitQ) ? limitQ : 150,
        }),
        summary: getTraceSummary(),
      });
    }),
  );

  app.delete(
    '/api/system/traces',
    asyncHandler(async (_req: Request, res: Response) => {
      clearTraces();
      recordTrace({
        traceId: getTraceId(res),
        level: 'INFO',
        component: 'system',
        message: 'Operator cleared system trace buffer.',
      });
      res.json({ cleared: true });
    }),
  );

  // Projects CRUD
  app.get(
    '/api/projects',
    asyncHandler(async (_req: Request, res: Response) => {
      const [items, summary] = await Promise.all([listProjects(), getDashboardSummary()]);
      res.json({ projects: items, summary });
    }),
  );

  app.post(
    '/api/projects',
    asyncHandler(async (req: Request, res: Response) => {
      const parsed = createProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid project payload',
          details: parsed.error.flatten(),
          traceId: getTraceId(res),
        });
        return;
      }
      const created = await createProject({
        name: parsed.data.name,
        category: parsed.data.category,
        status: parsed.data.status,
        samplingRateHz: parsed.data.samplingRateHz,
        windowSize: parsed.data.windowSize,
        windowUnit: parsed.data.windowUnit,
        modelSummary: parsed.data.modelSummary,
        sourceLabel: parsed.data.sourceLabel,
        nodesJson: (parsed.data.nodesJson || []) as PipelineNode[],
        edgesJson: (parsed.data.edgesJson || []) as PipelineEdge[],
      });
      res.status(201).json({ project: created });
    }),
  );

  app.post(
    '/api/projects/import',
    asyncHandler(async (req: Request, res: Response) => {
      const parsed = createProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid import JSON schema',
          details: parsed.error.flatten(),
          traceId: getTraceId(res),
        });
        return;
      }
      const created = await createProject({
        name: parsed.data.name,
        category: parsed.data.category,
        status: parsed.data.status ?? 'Draft',
        samplingRateHz: parsed.data.samplingRateHz,
        windowSize: parsed.data.windowSize,
        windowUnit: parsed.data.windowUnit,
        modelSummary: parsed.data.modelSummary,
        sourceLabel: parsed.data.sourceLabel,
        nodesJson: (parsed.data.nodesJson || []) as PipelineNode[],
        edgesJson: (parsed.data.edgesJson || []) as PipelineEdge[],
      });
      res.status(201).json({ project: created });
    }),
  );

  app.get(
    '/api/presets',
    asyncHandler(async (_req: Request, res: Response) => {
      const coverage = getCoveredCatalogBlockCount();
      res.json({
        presets: PROJECT_PRESETS.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          category: p.category,
          status: p.status,
          samplingRateHz: p.samplingRateHz,
          windowSize: p.windowSize,
          windowUnit: p.windowUnit,
          modelSummary: p.modelSummary,
          sourceLabel: p.sourceLabel,
          horizonSteps: p.horizonSteps,
          targetMcu: p.targetMcu,
          blocks: getPresetBlockTypes(p),
        })),
        coverage: {
          totalPresets: PROJECT_PRESETS.length,
          ...coverage,
        },
      });
    }),
  );

  app.post(
    '/api/projects/from-preset',
    asyncHandler(async (req: Request, res: Response) => {
      const presetId = typeof req.body?.presetId === 'string' ? req.body.presetId.trim() : '';
      const customName = typeof req.body?.name === 'string' ? req.body.name.trim() : undefined;
      if (!presetId) {
        res.status(400).json({ error: 'presetId is required', traceId: getTraceId(res) });
        return;
      }
      const exists = PROJECT_PRESETS.some((p) => p.id === presetId);
      if (!exists) {
        res.status(404).json({ error: `Preset '${presetId}' not found`, traceId: getTraceId(res) });
        return;
      }
      const created = await instantiatePresetProject(presetId, customName);
      res.status(201).json({ project: created });
    }),
  );

  app.post(
    '/api/projects/sync-presets',
    asyncHandler(async (_req: Request, res: Response) => {
      const result = await syncMissingPresetProjects();
      res.json(result);
    }),
  );

  app.get(
    '/api/projects/:id',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const project = await getProjectById(id);
      if (!project) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      const [pipeline, model, deployment] = await Promise.all([
        getPipeline(id),
        getLatestModel(id),
        getDeployment(id),
      ]);
      let latestExecution = getLatestExecution(id);
      if (!latestExecution) {
        try {
          const resolved = await resolveSeriesForProject(id);
          if (resolved.series.length >= 6) {
            latestExecution = await runPipelineInferenceAndLog({
              projectId: id,
              sourceName: resolved.sourceLabel,
              samples: resolved.series,
              replaceBuffer: resolved.isFullSnapshot,
              persistLog: false,
            });
          }
        } catch {
          // non-blocking when external source is offline
        }
      }
      res.json({
        project,
        pipeline,
        model,
        deployment,
        streaming: isProjectStreaming(id),
        latestExecution,
      });
    }),
  );

  app.patch(
    '/api/projects/:id',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const parsed = updateProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid project update fields',
          details: parsed.error.flatten(),
          traceId: getTraceId(res),
        });
        return;
      }
      const updated = await updateProject(id, parsed.data);
      if (!updated) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      res.json({ project: updated });
    }),
  );

  app.delete(
    '/api/projects/:id',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      await stopProjectStream(id);
      const ok = await deleteProject(id);
      if (!ok) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      res.json({ deleted: true });
    }),
  );

  // Pipeline save, run, stop, train
  app.put(
    '/api/projects/:id/pipeline',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      const parsed = savePipelineSchema.safeParse(req.body);
      if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
        res.status(400).json({ error: 'Invalid pipeline payload', traceId: getTraceId(res) });
        return;
      }
      const project = await getProjectById(id);
      if (!project) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      const pipeline = await savePipeline(
        id,
        parsed.data.nodesJson as PipelineNode[],
        parsed.data.edgesJson as PipelineEdge[],
      );
      res.json({ pipeline });
    }),
  );

  app.post(
    '/api/projects/:id/run',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const project = await getProjectById(id);
      if (!project) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      const dataSourceId = req.body?.dataSourceId ? Number(req.body.dataSourceId) : null;
      const samples = Array.isArray(req.body?.samples) ? (req.body.samples as number[]) : undefined;

      if (dataSourceId && !samples) {
        const raw = await getDataSourceRawById(dataSourceId);
        if (
          raw &&
          (raw.record.protocolType === 'MQTT Broker' ||
            raw.record.protocolType === 'Modbus RTU/TCP' ||
            raw.record.protocolType === 'File / Dataset' ||
            (raw.record.protocolType === 'HTTP Webhook' && raw.record.endpointUrl.startsWith('http')))
        ) {
          await startProjectStream(id, dataSourceId);
          res.json({
            streaming: isProjectStreaming(id),
            execution: getLatestExecution(id),
          });
          return;
        }
      }

      const resolved = await resolveSeriesForProject(id, samples, dataSourceId);
      if (resolved.series.length === 0) {
        res.status(400).json({
          error:
            'No real signal samples found. Connect an MQTT/Modbus/Web Serial source, upload a CSV dataset, configure an HTTP JSON Poller URL, or paste samples in Direct Signal Window Input.',
          traceId: getTraceId(res),
        });
        return;
      }

      const execution = await runPipelineInferenceAndLog({
        projectId: id,
        dataSourceId,
        sourceName: resolved.sourceLabel,
        samples: resolved.series,
        replaceBuffer: resolved.isFullSnapshot,
      });
      res.json({ streaming: isProjectStreaming(id), execution });
    }),
  );

  app.post(
    '/api/projects/:id/stop',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const project = await getProjectById(id);
      if (!project) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      await stopProjectStream(id);
      const log = await insertTelemetryLog({
        projectId: id,
        sourceName: 'Pipeline Controller',
        level: 'INFO',
        message: 'Pipeline stream stopped by operator.',
      });
      broadcastWs('telemetry:log', log);
      res.json({ streaming: false });
    }),
  );

  app.post(
    '/api/projects/:id/train',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const project = await getProjectById(id);
      if (!project) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      const pipeline = await getPipeline(id);
      const dataSourceId = req.body?.dataSourceId ? Number(req.body.dataSourceId) : null;
      const suppliedSeries = Array.isArray(req.body?.series)
        ? (req.body.series as number[])
        : undefined;
      const resolved = await resolveSeriesForProject(id, suppliedSeries, dataSourceId);
      if (resolved.series.length < 12) {
        res.status(400).json({
          error: `At least 12 real signal samples are required to train (got ${resolved.series.length}).`,
          traceId: getTraceId(res),
        });
        return;
      }

      const prevModel = await getLatestModel(id);
      const nextMinor = prevModel
        ? Number((parseFloat(prevModel.version.replace('v', '')) + 0.1).toFixed(1))
        : 1.0;
      const version = `v${nextMinor.toFixed(1)}`;

      const trained = trainPipelineModel({
        series: resolved.series,
        nodes: pipeline?.nodesJson || [],
        edges: pipeline?.edgesJson || [],
        version,
      });

      const weightsKey = `models/${project.slug}/${version}/weights.json`;
      await putObject(weightsKey, JSON.stringify(trained.weights, null, 2), 'application/json');

      const model = await createModel({
        projectId: id,
        version,
        rustfsWeightsKey: weightsKey,
        mae: trained.mae,
        rmse: trained.rmse,
        mape: trained.mape,
        accuracyPct: trained.accuracyPct,
        horizonSteps: trained.weights.horizonSteps,
        modelParamsJson: {
          lagCount: trained.weights.lagCount,
          seasonalPeriod: trained.weights.seasonalPeriod,
          sampleCount: resolved.series.length,
          sourceLabel: resolved.sourceLabel,
        },
      });

      await updateProject(id, {
        status: project.status === 'Draft' ? 'Experiment' : project.status,
      });

      const execution = await runPipelineInferenceAndLog({
        projectId: id,
        sourceName: `Trainer (${resolved.sourceLabel})`,
        samples: resolved.series,
        persistLog: false,
      });

      const log = await insertTelemetryLog({
        projectId: id,
        sourceName: 'Training Engine',
        level: 'INFO',
        message: `Trained ${version} on ${resolved.series.length} samples (${resolved.sourceLabel}) | MAE: ${trained.mae} | RMSE: ${trained.rmse} | Acc: ${trained.accuracyPct}%`,
        mae: trained.mae,
        rmse: trained.rmse,
        mape: trained.mape,
        latencyMs: execution?.latencyMs ?? null,
        withinCi: execution?.withinCiPct ?? null,
      });
      broadcastWs('telemetry:log', log);

      res.json({ model, execution });
    }),
  );

  // Telemetry Logs
  app.get(
    '/api/projects/:id/logs',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const levelParam = req.query['level'] as string | undefined;
      const level =
        levelParam === 'INFO' || levelParam === 'WARN' || levelParam === 'ERROR'
          ? levelParam
          : undefined;
      const logs = await listTelemetryLogs(id, { level, limit: 200 });
      res.json({ logs });
    }),
  );

  app.delete(
    '/api/projects/:id/logs',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      await clearTelemetryLogs(id);
      res.json({ cleared: true });
    }),
  );

  // Data Sources CRUD & Connectors
  app.get(
    '/api/datasources',
    asyncHandler(async (_req: Request, res: Response) => {
      const sources = await listDataSources();
      res.json({ dataSources: sources });
    }),
  );

  app.post(
    '/api/datasources',
    asyncHandler(async (req: Request, res: Response) => {
      const parsed = dataSourceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid data source payload',
          details: parsed.error.flatten(),
          traceId: getTraceId(res),
        });
        return;
      }
      const ds = await createDataSource(parsed.data);
      res.status(201).json({ dataSource: ds });
    }),
  );

  app.put(
    '/api/datasources/:id',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      const parsed = dataSourceSchema.partial().safeParse(req.body);
      if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
        res.status(400).json({ error: 'Invalid data source update', traceId: getTraceId(res) });
        return;
      }
      const updated = await updateDataSource(id, parsed.data);
      if (!updated) {
        res.status(404).json({ error: 'Data source not found', traceId: getTraceId(res) });
        return;
      }
      res.json({ dataSource: updated });
    }),
  );

  app.delete(
    '/api/datasources/:id',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid data source ID', traceId: getTraceId(res) });
        return;
      }
      const ok = await deleteDataSource(id);
      if (!ok) {
        res.status(404).json({ error: 'Data source not found', traceId: getTraceId(res) });
        return;
      }
      res.json({ deleted: true });
    }),
  );

  app.post(
    '/api/datasources/:id/test',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid data source ID', traceId: getTraceId(res) });
        return;
      }
      const result = await testDataSourceConnection(id);
      const updated = await getDataSourceRawById(id);
      res.json({ result, dataSource: updated?.record ?? null });
    }),
  );

  app.post(
    '/api/datasources/:id/upload-csv',
    upload.single('file'),
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid data source ID', traceId: getTraceId(res) });
        return;
      }
      const existing = await getDataSourceRawById(id);
      if (!existing) {
        res.status(404).json({ error: 'Data source not found', traceId: getTraceId(res) });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'CSV file is required', traceId: getTraceId(res) });
        return;
      }
      const safeFileName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
      const key = `datasets/${id}/${Date.now()}_${safeFileName}`;
      const storageRes = await putObject(key, file.buffer, 'text/csv');
      const parsed = parseCsvNumericColumn(file.buffer);
      if (parsed.values.length === 0) {
        res.status(400).json({
          error: 'No numeric data columns detected in uploaded CSV.',
          traceId: getTraceId(res),
        });
        return;
      }
      const updated = await updateDataSource(id, {
        rustfsObjectKey: key,
        channelColumns: `cols: ${parsed.columns.join(', ')}`,
        status: 'Ready',
        rowCount: parsed.values.length,
        lastLatencyMs: 1,
      });
      res.json({
        dataSource: updated,
        storageEngine: storageRes.engine,
        columns: parsed.columns,
        selectedColumn: parsed.selectedColumn,
        rowCount: parsed.values.length,
        preview: parsed.values.slice(0, 20),
      });
    }),
  );

  // Deployment & Edge Firmware
  app.get(
    '/api/projects/:id/deployment',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const project = await getProjectById(id);
      if (!project) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      let deployment = await getDeployment(id);
      if (!deployment) {
        deployment = await upsertDeployment(id, {});
      }
      const model = await getLatestModel(id);
      const weights = await loadModelWeights(id);
      const footprint = estimateFirmwareFootprint(deployment, weights);
      const logs = await listTelemetryLogs(id, { limit: 200 });
      const latencies = logs
        .map((l) => l.latencyMs)
        .filter((v): v is number => v !== null)
        .sort((a, b) => a - b);
      const p95Latency =
        latencies.length > 0
          ? (latencies[Math.floor(latencies.length * 0.95)] ?? latencies[latencies.length - 1])
          : 0;

      res.json({
        project,
        deployment,
        model,
        footprint,
        p95Latency,
        loggedEventsCount: logs.length,
      });
    }),
  );

  app.put(
    '/api/projects/:id/deployment',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      const parsed = deploymentPatchSchema.safeParse(req.body);
      if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
        res.status(400).json({ error: 'Invalid deployment update', traceId: getTraceId(res) });
        return;
      }
      const proj = await getProjectById(id);
      if (!proj) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      const deployment = await upsertDeployment(id, parsed.data);
      if (parsed.data.apiStatus === 'Active') {
        await updateProject(id, { status: 'Deployed API' });
      } else if (parsed.data.targetMcu && proj.status === 'Draft') {
        await updateProject(id, { status: 'ESP32-S3 Ready' });
      }
      const weights = await loadModelWeights(id);
      const footprint = estimateFirmwareFootprint(deployment, weights);
      res.json({ deployment, footprint });
    }),
  );

  app.post(
    '/api/projects/:id/deployment/rotate-token',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const project = await getProjectById(id);
      if (!project) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      const { rawToken, tokenHash, tokenPrefix } = generateApiToken();
      const deployment = await upsertDeployment(id, { tokenHash, tokenPrefix });
      res.json({ rawToken, deployment });
    }),
  );

  app.get(
    '/api/projects/:id/firmware/zip',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const project = await getProjectById(id);
      if (!project) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      const deployment = (await getDeployment(id)) || (await upsertDeployment(id, {}));
      const model = await getLatestModel(id);
      const weights = await loadModelWeights(id);
      const zipBuf = await buildEsp32FirmwareZip(project, deployment, model, weights);
      const fwKey = `firmware/${project.slug}/${deployment.targetMcu.toLowerCase()}_edge_${Date.now()}.zip`;
      await putObject(fwKey, zipBuf, 'application/zip');
      if (model) {
        await updateModelFirmwareKey(model.id, fwKey);
      }
      await updateProject(id, { status: 'ESP32-S3 Ready' });

      recordTrace({
        traceId: getTraceId(res),
        level: 'INFO',
        component: 'firmware',
        projectId: id,
        message: `Built ${deployment.targetMcu} firmware zip (${zipBuf.length} bytes, quant=${deployment.quantization})`,
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${project.slug}-${deployment.targetMcu.toLowerCase()}-edge.zip"`,
      );
      res.send(zipBuf);
    }),
  );

  app.get(
    '/api/projects/:id/firmware/manifest',
    asyncHandler(async (req: Request, res: Response) => {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid project ID', traceId: getTraceId(res) });
        return;
      }
      const project = await getProjectById(id);
      if (!project) {
        res.status(404).json({ error: 'Project not found', traceId: getTraceId(res) });
        return;
      }
      const deployment = (await getDeployment(id)) || (await upsertDeployment(id, {}));
      const model = await getLatestModel(id);
      const weights = await loadModelWeights(id);
      res.json(buildFirmwareManifest(project, deployment, model, weights));
    }),
  );

  // Public Authenticated Inference Endpoint + UI Test Inference
  app.post(
    '/api/v1/predict/:slug',
    asyncHandler(async (req: Request, res: Response) => {
      const slug = req.params['slug'];
      const project = await getProjectBySlug(slug);
      if (!project) {
        res.status(404).json({ error: `Project '${slug}' not found`, traceId: getTraceId(res) });
        return;
      }

      const dep = await getDeploymentWithHash(project.id);
      const isInternalTest =
        req.headers['x-forecastics-test'] === 'true' || req.headers['x-foresense-test'] === 'true';

      if (!isInternalTest) {
        if (!dep || dep.apiStatus !== 'Active') {
          res.status(503).json({
            error: 'API service is currently stopped for this project.',
            traceId: getTraceId(res),
          });
          return;
        }
        if (dep.tokenHash) {
          const auth = req.headers.authorization || '';
          const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
          if (!token || hashToken(token) !== dep.tokenHash) {
            res.status(401).json({
              error: 'Invalid or missing Bearer API token.',
              traceId: getTraceId(res),
            });
            return;
          }
        }
      }

      const supplied = Array.isArray(req.body?.values)
        ? (req.body.values as number[])
        : Array.isArray(req.body?.series)
          ? (req.body.series as number[])
          : undefined;
      const resolved = await resolveSeriesForProject(project.id, supplied);
      if (resolved.series.length < 2) {
        res.status(400).json({
          error:
            'No signal window available. Supply { "values": [...] } in request body or ingest samples into the project pipeline first.',
          traceId: getTraceId(res),
        });
        return;
      }

      const pipeline = await getPipeline(project.id);
      const weights = await loadModelWeights(project.id);
      const perSourceSeries = await buildPerSourceSeries(pipeline?.nodesJson || []);
      const execution = executePipelineGraph({
        projectId: project.id,
        projectName: project.name,
        nodes: pipeline?.nodesJson || [],
        edges: pipeline?.edgesJson || [],
        inputSeries: resolved.series,
        perSourceSeries,
        trainedWeights: weights,
        horizonSteps: dep?.horizonSteps || 24,
      });

      const log = await insertTelemetryLog({
        projectId: project.id,
        sourceName: isInternalTest ? 'API Test Console' : 'HTTP REST Inference',
        level: execution.anomalies.length > 0 ? 'WARN' : 'INFO',
        message: `Inference API /predict/${slug} | Horizon: +${execution.horizonSteps} | MAE: ${execution.mae} | Anomalies: ${execution.anomalies.length} | Latency: ${execution.latencyMs} ms`,
        meanValue: Number(
          (resolved.series.reduce((a, b) => a + b, 0) / resolved.series.length).toFixed(2),
        ),
        mae: execution.mae,
        rmse: execution.rmse,
        mape: execution.mape,
        latencyMs: execution.latencyMs,
        withinCi: execution.withinCiPct,
        forecastJson: {
          historical: execution.historical.slice(-24),
          forecast: execution.forecast.slice(0, 12),
          upper: execution.confidenceUpper.slice(0, 12),
          lower: execution.confidenceLower.slice(0, 12),
        },
      });
      broadcastWs('telemetry:log', log);
      broadcastWs('pipeline:execution', execution);

      res.json({
        traceId: getTraceId(res),
        timestamp: execution.timestamp,
        project: project.name,
        horizon_steps: execution.horizonSteps,
        horizon_hours: execution.horizonSteps,
        forecast: execution.forecast,
        confidence_upper: execution.confidenceUpper,
        confidence_lower: execution.confidenceLower,
        mae: execution.mae,
        rmse: execution.rmse,
        mape: execution.mape,
        anomalies: execution.anomalies,
        drift_detected: execution.driftSummary.detected,
        diagnostics: execution.diagnostics || [],
        latency_ms: execution.latencyMs,
      });
    }),
  );

  // Inbound HTTP Webhook Ingest (and Web Serial browser stream bridge)
  app.post(
    '/api/v1/ingest/:slug',
    asyncHandler(async (req: Request, res: Response) => {
      const slug = req.params['slug'];
      const project = await getProjectBySlug(slug);
      if (!project) {
        res.status(404).json({ error: `Project '${slug}' not found`, traceId: getTraceId(res) });
        return;
      }

      const dep = await getDeploymentWithHash(project.id);
      if (
        dep?.tokenHash &&
        req.headers['x-forecastics-internal'] !== 'true' &&
        req.headers['x-foresense-internal'] !== 'true'
      ) {
        const auth = req.headers.authorization || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (!token || hashToken(token) !== dep.tokenHash) {
          res.status(401).json({ error: 'Unauthorized ingest token', traceId: getTraceId(res) });
          return;
        }
      }

      const samples = parseIncomingPayload(
        typeof req.body === 'string' ? req.body : JSON.stringify(req.body),
        'JSON Formatted (Sensor Payload)',
      );
      if (samples.length === 0) {
        res.status(400).json({ error: 'No numeric samples found in payload', traceId: getTraceId(res) });
        return;
      }

      const execution = await runPipelineInferenceAndLog({
        projectId: project.id,
        sourceName: req.body?.sourceName || 'HTTP Webhook / Serial',
        samples,
      });
      res.json({ ingested: samples.length, traceId: getTraceId(res), execution });
    }),
  );

  // Ensure unknown /api routes return structured JSON 404 with traceId
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      error: `API route not found: ${req.method} ${req.originalUrl}`,
      traceId: getTraceId(res),
      code: 'NOT_FOUND',
    });
  });

  // Vite dev middleware or static dist serving
  if (process.env['NODE_ENV'] !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Global Express error middleware (catches async rejections, multer errors, JSON syntax errors)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const traceId = getTraceId(res);
    const eObj = err as { status?: number; statusCode?: number; code?: string; message?: string; stack?: string };
    const status =
      eObj?.code === 'LIMIT_FILE_SIZE'
        ? 413
        : Number.isInteger(eObj?.statusCode)
          ? Number(eObj.statusCode)
          : Number.isInteger(eObj?.status)
            ? Number(eObj.status)
            : 500;
    const message = eObj?.message || 'Internal server error';

    recordTrace({
      traceId,
      level: status >= 500 ? 'ERROR' : 'WARN',
      component: 'api',
      method: req.method,
      path: req.path,
      statusCode: status,
      errorCode: eObj?.code || (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST'),
      message,
      stack: eObj?.stack,
    });

    if (!res.headersSent) {
      res.status(status).json({
        error: message,
        traceId,
        code: eObj?.code || (status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR'),
      });
    }
  });

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  setWebSocketServer(wss);

  const aliveMap = new WeakMap<WebSocket, boolean>();
  wss.on('connection', (ws) => {
    aliveMap.set(ws, true);
    ws.on('pong', () => {
      aliveMap.set(ws, true);
    });
    ws.on('error', (wsErr) => {
      recordTrace({
        level: 'WARN',
        component: 'connector',
        message: `WebSocket client error: ${wsErr.message}`,
      });
    });
    ws.send(JSON.stringify({ event: 'ws:connected', ts: Date.now() }));
  });

  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveMap.get(client) === false) {
        client.terminate();
        continue;
      }
      aliveMap.set(client, false);
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
  }, 30000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  httpServer.on('error', (err) => {
    console.error('HTTP server failed to start:', err);
    recordTrace({
      level: 'ERROR',
      component: 'system',
      errorCode: 'SERVER_LISTEN_ERROR',
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
    process.exit(1);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Forecastics Studio running on http://0.0.0.0:${PORT} (DB: ${repoMode})`);
    recordTrace({
      level: 'INFO',
      component: 'system',
      message: `Forecastics Studio listening on port ${PORT} (repoMode=${repoMode})`,
    });
  });

  const gracefulShutdown = async () => {
    clearInterval(heartbeatInterval);
    await shutdownAllConnectors();
    await closePgPool();
    wss.close();
    httpServer.close(() => process.exit(0));
  };

  process.on('SIGTERM', () => void gracefulShutdown());
  process.on('SIGINT', () => void gracefulShutdown());
  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    recordTrace({
      level: 'ERROR',
      component: 'system',
      errorCode: 'UNHANDLED_REJECTION',
      message: err.message,
      stack: err.stack,
    });
  });
  process.on('uncaughtException', (err) => {
    recordTrace({
      level: 'ERROR',
      component: 'system',
      errorCode: 'UNCAUGHT_EXCEPTION',
      message: err.message,
      stack: err.stack,
    });
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
