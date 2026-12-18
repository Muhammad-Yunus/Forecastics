import { and, desc, eq, sql } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DashboardSummary,
  DataSourceRecord,
  DeploymentRecord,
  ModelRecord,
  PayloadParserType,
  PipelineEdge,
  PipelineNode,
  PipelineRecord,
  ProjectCategory,
  ProjectRecord,
  ProjectStatus,
  ProtocolType,
  TelemetryLogRecord,
} from '../../src/types/foresense.ts';
import { decryptSecret, encryptSecret, maskSecret } from '../utils/crypto.ts';
import { checkPostgresConnection, getDb } from './index.ts';
import {
  dataSources,
  deployments,
  models,
  pipelines,
  projects,
  telemetryLogs,
} from './schema.ts';

interface FileStoreShape {
  catalogInitialized?: boolean;
  seq: {
    projects: number;
    pipelines: number;
    dataSources: number;
    models: number;
    deployments: number;
    telemetryLogs: number;
  };
  projects: Array<{
    id: number;
    slug: string;
    name: string;
    category: ProjectCategory;
    status: ProjectStatus;
    samplingRateHz: number;
    windowSize: number;
    windowUnit: string;
    modelSummary: string;
    sourceLabel: string;
    sparklineJson: number[] | null;
    forecastPreviewJson: ProjectRecord['forecastPreviewJson'];
    createdAt: string;
    updatedAt: string;
  }>;
  pipelines: Array<{
    id: number;
    projectId: number;
    nodesJson: PipelineNode[];
    edgesJson: PipelineEdge[];
    updatedAt: string;
  }>;
  dataSources: Array<{
    id: number;
    name: string;
    protocolType: ProtocolType;
    endpointUrl: string;
    clientId: string;
    usernameEnc: string;
    secretEnc: string;
    channelColumns: string;
    payloadParser: PayloadParserType;
    status: 'Ready' | 'Offline' | 'Streaming';
    rustfsObjectKey: string | null;
    lastLatencyMs: number | null;
    lastMsgRate: number | null;
    rowCount: number | null;
    updatedAt: string;
  }>;
  models: Array<{
    id: number;
    projectId: number;
    version: string;
    rustfsWeightsKey: string;
    rustfsFirmwareKey: string | null;
    mae: number;
    rmse: number;
    mape: number;
    accuracyPct: number;
    horizonSteps: number;
    modelParamsJson: Record<string, unknown>;
    trainedAt: string;
  }>;
  deployments: Array<{
    id: number;
    projectId: number;
    modelId: number | null;
    apiStatus: 'Active' | 'Stopped';
    deployMode: 'HTTP REST Endpoint' | 'MQTT Worker';
    tokenHash: string | null;
    tokenPrefix: string | null;
    mqttBroker: string;
    inputTopic: string;
    outputTopic: string;
    targetMcu: 'ESP32' | 'ESP32-S3';
    quantization: DeploymentRecord['quantization'];
    enableFastFft: boolean;
    windowing: DeploymentRecord['windowing'];
    horizonSteps: number;
    updatedAt: string;
  }>;
  telemetryLogs: Array<{
    id: number;
    projectId: number;
    sourceName: string;
    level: 'INFO' | 'WARN' | 'ERROR';
    message: string;
    meanValue: number | null;
    mae: number | null;
    rmse: number | null;
    mape: number | null;
    latencyMs: number | null;
    withinCi: number | null;
    forecastJson: TelemetryLogRecord['forecastJson'];
    createdAt: string;
  }>;
}

const storeDir = path.resolve(process.cwd(), '.foresense');
const storePath = path.join(storeDir, 'store.json');

const EMPTY_STORE: FileStoreShape = {
  seq: {
    projects: 0,
    pipelines: 0,
    dataSources: 0,
    models: 0,
    deployments: 0,
    telemetryLogs: 0,
  },
  projects: [],
  pipelines: [],
  dataSources: [],
  models: [],
  deployments: [],
  telemetryLogs: [],
};

let memoryStore: FileStoreShape | null = null;
let usePostgres = false;

export async function initRepository(): Promise<'postgres' | 'file'> {
  const connected = await checkPostgresConnection();
  usePostgres = connected;
  if (!connected) {
    loadFileStore();
  }
  return connected ? 'postgres' : 'file';
}

export async function isCatalogInitialized(): Promise<boolean> {
  if (usePostgres) {
    const db = getDb()!;
    const [row] = await db.select({ total: sql<number>`count(*)::int` }).from(projects);
    return (row?.total ?? 0) > 0;
  }
  const s = loadFileStore();
  return Boolean(s.catalogInitialized || s.projects.length > 0);
}

export async function markCatalogInitialized(): Promise<void> {
  if (usePostgres) return;
  const s = loadFileStore();
  s.catalogInitialized = true;
  saveFileStore(s);
}

function loadFileStore(): FileStoreShape {
  if (memoryStore) return memoryStore;
  try {
    fs.mkdirSync(storeDir, { recursive: true });
    if (fs.existsSync(storePath)) {
      const raw = fs.readFileSync(storePath, 'utf8');
      const parsed = JSON.parse(raw) as FileStoreShape;
      memoryStore = {
        ...EMPTY_STORE,
        ...parsed,
        seq: { ...EMPTY_STORE.seq, ...(parsed.seq || {}) },
      };
      return memoryStore;
    }
  } catch (err) {
    console.warn('Initializing fresh server-side store:', err instanceof Error ? err.message : err);
  }
  memoryStore = structuredClone(EMPTY_STORE);
  saveFileStore(memoryStore);
  return memoryStore;
}

function saveFileStore(store: FileStoreShape): void {
  try {
    fs.mkdirSync(storeDir, { recursive: true });
    const tmp = `${storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, storePath);
  } catch (err) {
    console.error('Failed persisting server-side store:', err);
  }
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || `project-${Date.now()}`
  );
}

function mapDataSource(row: {
  id: number;
  name: string;
  protocolType: string;
  endpointUrl: string;
  clientId: string;
  usernameEnc: string;
  secretEnc: string;
  channelColumns: string;
  payloadParser: string;
  status: string;
  rustfsObjectKey: string | null;
  lastLatencyMs: number | null;
  lastMsgRate: number | null;
  rowCount: number | null;
  updatedAt: Date | string;
}): DataSourceRecord {
  const plainUser = decryptSecret(row.usernameEnc);
  return {
    id: row.id,
    name: row.name,
    protocolType: row.protocolType as ProtocolType,
    endpointUrl: row.endpointUrl,
    clientId: row.clientId,
    hasUsername: Boolean(row.usernameEnc),
    usernameMasked: plainUser || (row.usernameEnc ? maskSecret('user') : ''),
    hasSecret: Boolean(row.secretEnc),
    channelColumns: row.channelColumns,
    payloadParser: row.payloadParser as PayloadParserType,
    status: row.status as DataSourceRecord['status'],
    rustfsObjectKey: row.rustfsObjectKey,
    lastLatencyMs: row.lastLatencyMs,
    lastMsgRate: row.lastMsgRate,
    rowCount: row.rowCount,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt,
  };
}

export async function getDashboardSummary(): Promise<DashboardSummary> {
  if (usePostgres) {
    const db = getDb()!;
    const [projStats] = await db
      .select({
        total: sql<number>`count(*)::int`,
        drafts: sql<number>`count(*) filter (where ${projects.status} = 'Draft')::int`,
        esp32: sql<number>`count(*) filter (where ${projects.status} = 'ESP32-S3 Ready')::int`,
      })
      .from(projects);
    const [depStats] = await db
      .select({
        activeDeployments: sql<number>`count(*) filter (where ${deployments.apiStatus} = 'Active')::int`,
      })
      .from(deployments);
    const [srcStats] = await db
      .select({
        configured: sql<number>`count(*)::int`,
        active: sql<number>`count(*) filter (where ${dataSources.status} in ('Ready', 'Streaming'))::int`,
      })
      .from(dataSources);

    const total = projStats?.total ?? 0;
    const drafts = projStats?.drafts ?? 0;
    const configured = srcStats?.configured ?? 0;
    const active = srcStats?.active ?? 0;

    return {
      totalProjects: total,
      activeProjects: total - drafts,
      draftProjects: drafts,
      activeDeployments: depStats?.activeDeployments ?? 0,
      esp32Targets: projStats?.esp32 ?? 0,
      configuredSources: configured,
      activeSources: active,
      offlineSources: configured - active,
    };
  }

  const s = loadFileStore();
  const total = s.projects.length;
  const drafts = s.projects.filter((p) => p.status === 'Draft').length;
  const esp32 = s.projects.filter((p) => p.status === 'ESP32-S3 Ready').length;
  const activeDeployments = s.deployments.filter((d) => d.apiStatus === 'Active').length;
  const configured = s.dataSources.length;
  const active = s.dataSources.filter((d) => d.status === 'Ready' || d.status === 'Streaming').length;

  return {
    totalProjects: total,
    activeProjects: total - drafts,
    draftProjects: drafts,
    activeDeployments,
    esp32Targets: esp32,
    configuredSources: configured,
    activeSources: active,
    offlineSources: configured - active,
  };
}

export async function listProjects(): Promise<ProjectRecord[]> {
  if (usePostgres) {
    const db = getDb()!;
    const rows = await db.select().from(projects).orderBy(desc(projects.updatedAt));
    return rows.map((r) => ({
      ...r,
      category: r.category as ProjectCategory,
      status: r.status as ProjectStatus,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }
  const s = loadFileStore();
  return [...s.projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getProjectById(id: number): Promise<ProjectRecord | null> {
  if (usePostgres) {
    const db = getDb()!;
    const [row] = await db.select().from(projects).where(eq(projects.id, id));
    if (!row) return null;
    return {
      ...row,
      category: row.category as ProjectCategory,
      status: row.status as ProjectStatus,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
  const s = loadFileStore();
  return s.projects.find((p) => p.id === id) ?? null;
}

export async function getProjectBySlug(slug: string): Promise<ProjectRecord | null> {
  if (usePostgres) {
    const db = getDb()!;
    const [row] = await db.select().from(projects).where(eq(projects.slug, slug));
    if (!row) return null;
    return {
      ...row,
      category: row.category as ProjectCategory,
      status: row.status as ProjectStatus,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
  const s = loadFileStore();
  return s.projects.find((p) => p.slug === slug) ?? null;
}

export async function createProject(input: {
  name: string;
  category: ProjectCategory;
  status?: ProjectStatus;
  samplingRateHz?: number;
  windowSize?: number;
  windowUnit?: string;
  modelSummary?: string;
  sourceLabel?: string;
  nodesJson?: PipelineNode[];
  edgesJson?: PipelineEdge[];
}): Promise<ProjectRecord> {
  const baseSlug = slugify(input.name);
  const now = new Date();

  if (usePostgres) {
    const db = getDb()!;
    const existingSlug = await db.select().from(projects).where(eq(projects.slug, baseSlug));
    const slug = existingSlug.length ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;

    const [created] = await db
      .insert(projects)
      .values({
        slug,
        name: input.name,
        category: input.category,
        status: input.status ?? 'Draft',
        samplingRateHz: input.samplingRateHz ?? 1,
        windowSize: input.windowSize ?? 168,
        windowUnit: input.windowUnit ?? 'hrs',
        modelSummary: input.modelSummary ?? 'Unconfigured',
        sourceLabel: input.sourceLabel ?? 'Unbound',
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await db.insert(pipelines).values({
      projectId: created.id,
      nodesJson: input.nodesJson ?? [],
      edgesJson: input.edgesJson ?? [],
      updatedAt: now,
    });

    await db.insert(deployments).values({
      projectId: created.id,
      apiStatus: 'Stopped',
      deployMode: 'HTTP REST Endpoint',
      mqttBroker: '',
      inputTopic: '',
      outputTopic: `forecast/${slug}/output`,
      targetMcu: 'ESP32-S3',
      quantization: 'INT8 Quantized (CMSIS/ESP-DSP)',
      enableFastFft: true,
      windowing: 'Hamming',
      horizonSteps: 24,
      updatedAt: now,
    });

    return {
      ...created,
      category: created.category as ProjectCategory,
      status: created.status as ProjectStatus,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    };
  }

  const s = loadFileStore();
  const slug = s.projects.some((p) => p.slug === baseSlug)
    ? `${baseSlug}-${Date.now().toString(36)}`
    : baseSlug;
  const id = ++s.seq.projects;
  const project: FileStoreShape['projects'][number] = {
    id,
    slug,
    name: input.name,
    category: input.category,
    status: input.status ?? 'Draft',
    samplingRateHz: input.samplingRateHz ?? 1,
    windowSize: input.windowSize ?? 168,
    windowUnit: input.windowUnit ?? 'hrs',
    modelSummary: input.modelSummary ?? 'Unconfigured',
    sourceLabel: input.sourceLabel ?? 'Unbound',
    sparklineJson: null,
    forecastPreviewJson: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  s.projects.push(project);
  s.pipelines.push({
    id: ++s.seq.pipelines,
    projectId: id,
    nodesJson: input.nodesJson ?? [],
    edgesJson: input.edgesJson ?? [],
    updatedAt: now.toISOString(),
  });
  s.deployments.push({
    id: ++s.seq.deployments,
    projectId: id,
    modelId: null,
    apiStatus: 'Stopped',
    deployMode: 'HTTP REST Endpoint',
    tokenHash: null,
    tokenPrefix: null,
    mqttBroker: '',
    inputTopic: '',
    outputTopic: `forecast/${slug}/output`,
    targetMcu: 'ESP32-S3',
    quantization: 'INT8 Quantized (CMSIS/ESP-DSP)',
    enableFastFft: true,
    windowing: 'Hamming',
    horizonSteps: 24,
    updatedAt: now.toISOString(),
  });
  saveFileStore(s);
  return project;
}

export async function updateProject(
  id: number,
  patch: Partial<{
    name: string;
    category: ProjectCategory;
    status: ProjectStatus;
    samplingRateHz: number;
    windowSize: number;
    windowUnit: string;
    modelSummary: string;
    sourceLabel: string;
    sparklineJson: number[] | null;
    forecastPreviewJson: ProjectRecord['forecastPreviewJson'];
  }>,
): Promise<ProjectRecord | null> {
  const now = new Date();
  if (usePostgres) {
    const db = getDb()!;
    const [updated] = await db
      .update(projects)
      .set({ ...patch, updatedAt: now })
      .where(eq(projects.id, id))
      .returning();
    if (!updated) return null;
    return {
      ...updated,
      category: updated.category as ProjectCategory,
      status: updated.status as ProjectStatus,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }
  const s = loadFileStore();
  const idx = s.projects.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  s.projects[idx] = {
    ...s.projects[idx],
    ...patch,
    updatedAt: now.toISOString(),
  };
  saveFileStore(s);
  return s.projects[idx];
}

export async function deleteProject(id: number): Promise<boolean> {
  if (usePostgres) {
    const db = getDb()!;
    const deleted = await db.delete(projects).where(eq(projects.id, id)).returning();
    return deleted.length > 0;
  }
  const s = loadFileStore();
  const before = s.projects.length;
  s.projects = s.projects.filter((p) => p.id !== id);
  if (s.projects.length === before) return false;
  s.pipelines = s.pipelines.filter((p) => p.projectId !== id);
  s.models = s.models.filter((m) => m.projectId !== id);
  s.deployments = s.deployments.filter((d) => d.projectId !== id);
  s.telemetryLogs = s.telemetryLogs.filter((t) => t.projectId !== id);
  saveFileStore(s);
  return true;
}

export async function getPipeline(projectId: number): Promise<PipelineRecord | null> {
  if (usePostgres) {
    const db = getDb()!;
    const [row] = await db.select().from(pipelines).where(eq(pipelines.projectId, projectId));
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.projectId,
      nodesJson: (row.nodesJson || []) as PipelineNode[],
      edgesJson: (row.edgesJson || []) as PipelineEdge[],
      updatedAt: row.updatedAt.toISOString(),
    };
  }
  const s = loadFileStore();
  return s.pipelines.find((p) => p.projectId === projectId) ?? null;
}

export async function savePipeline(
  projectId: number,
  nodesJson: PipelineNode[],
  edgesJson: PipelineEdge[],
): Promise<PipelineRecord> {
  const now = new Date();

  const sourceNode = nodesJson.find((n) => n.data?.category === 'sources');
  const modelNode = nodesJson.find((n) => n.data?.category === 'forecasting');
  const windowNode = nodesJson.find((n) => n.data?.blockType === 'sliding_window');

  const modelSummary = modelNode ? modelNode.data.label : 'Unconfigured';
  const sourceLabel = sourceNode ? sourceNode.data.label : 'Unbound';
  const windowSize = Number(windowNode?.data?.params?.windowSize || 168);

  if (usePostgres) {
    const db = getDb()!;
    const [existing] = await db.select().from(pipelines).where(eq(pipelines.projectId, projectId));
    let saved;
    if (existing) {
      [saved] = await db
        .update(pipelines)
        .set({ nodesJson, edgesJson, updatedAt: now })
        .where(eq(pipelines.projectId, projectId))
        .returning();
    } else {
      [saved] = await db
        .insert(pipelines)
        .values({ projectId, nodesJson, edgesJson, updatedAt: now })
        .returning();
    }
    await db
      .update(projects)
      .set({ modelSummary, sourceLabel, windowSize, updatedAt: now })
      .where(eq(projects.id, projectId));

    return {
      id: saved.id,
      projectId: saved.projectId,
      nodesJson: saved.nodesJson as PipelineNode[],
      edgesJson: saved.edgesJson as PipelineEdge[],
      updatedAt: saved.updatedAt.toISOString(),
    };
  }

  const s = loadFileStore();
  const idx = s.pipelines.findIndex((p) => p.projectId === projectId);
  let saved: FileStoreShape['pipelines'][number];
  if (idx >= 0) {
    s.pipelines[idx] = {
      ...s.pipelines[idx],
      nodesJson,
      edgesJson,
      updatedAt: now.toISOString(),
    };
    saved = s.pipelines[idx];
  } else {
    saved = {
      id: ++s.seq.pipelines,
      projectId,
      nodesJson,
      edgesJson,
      updatedAt: now.toISOString(),
    };
    s.pipelines.push(saved);
  }
  const pIdx = s.projects.findIndex((p) => p.id === projectId);
  if (pIdx >= 0) {
    s.projects[pIdx] = {
      ...s.projects[pIdx],
      modelSummary,
      sourceLabel,
      windowSize,
      updatedAt: now.toISOString(),
    };
  }
  saveFileStore(s);
  return saved;
}

export async function listDataSources(): Promise<DataSourceRecord[]> {
  if (usePostgres) {
    const db = getDb()!;
    const rows = await db.select().from(dataSources).orderBy(desc(dataSources.updatedAt));
    return rows.map(mapDataSource);
  }
  const s = loadFileStore();
  return [...s.dataSources]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(mapDataSource);
}

export async function getDataSourceRawById(id: number): Promise<{
  record: DataSourceRecord;
  usernamePlain: string;
  secretPlain: string;
} | null> {
  if (usePostgres) {
    const db = getDb()!;
    const [row] = await db.select().from(dataSources).where(eq(dataSources.id, id));
    if (!row) return null;
    return {
      record: mapDataSource(row),
      usernamePlain: decryptSecret(row.usernameEnc),
      secretPlain: decryptSecret(row.secretEnc),
    };
  }
  const s = loadFileStore();
  const row = s.dataSources.find((d) => d.id === id);
  if (!row) return null;
  return {
    record: mapDataSource(row),
    usernamePlain: decryptSecret(row.usernameEnc),
    secretPlain: decryptSecret(row.secretEnc),
  };
}

export async function createDataSource(input: {
  name: string;
  protocolType: ProtocolType;
  endpointUrl: string;
  clientId?: string;
  username?: string;
  secret?: string;
  channelColumns?: string;
  payloadParser?: PayloadParserType;
  status?: 'Ready' | 'Offline' | 'Streaming';
  rustfsObjectKey?: string | null;
  rowCount?: number | null;
}): Promise<DataSourceRecord> {
  const now = new Date();
  const usernameEnc = encryptSecret(input.username || '');
  const secretEnc = encryptSecret(input.secret || '');

  if (usePostgres) {
    const db = getDb()!;
    const [created] = await db
      .insert(dataSources)
      .values({
        name: input.name,
        protocolType: input.protocolType,
        endpointUrl: input.endpointUrl,
        clientId: input.clientId || '',
        usernameEnc,
        secretEnc,
        channelColumns: input.channelColumns || 'timestamp, value',
        payloadParser: input.payloadParser || 'JSON Formatted (Sensor Payload)',
        status: input.status || 'Offline',
        rustfsObjectKey: input.rustfsObjectKey ?? null,
        rowCount: input.rowCount ?? null,
        updatedAt: now,
      })
      .returning();
    return mapDataSource(created);
  }

  const s = loadFileStore();
  const created: FileStoreShape['dataSources'][number] = {
    id: ++s.seq.dataSources,
    name: input.name,
    protocolType: input.protocolType,
    endpointUrl: input.endpointUrl,
    clientId: input.clientId || '',
    usernameEnc,
    secretEnc,
    channelColumns: input.channelColumns || 'timestamp, value',
    payloadParser: input.payloadParser || 'JSON Formatted (Sensor Payload)',
    status: input.status || 'Offline',
    rustfsObjectKey: input.rustfsObjectKey ?? null,
    lastLatencyMs: null,
    lastMsgRate: null,
    rowCount: input.rowCount ?? null,
    updatedAt: now.toISOString(),
  };
  s.dataSources.push(created);
  saveFileStore(s);
  return mapDataSource(created);
}

export async function updateDataSource(
  id: number,
  patch: Partial<{
    name: string;
    protocolType: ProtocolType;
    endpointUrl: string;
    clientId: string;
    username: string;
    secret: string;
    channelColumns: string;
    payloadParser: PayloadParserType;
    status: 'Ready' | 'Offline' | 'Streaming';
    rustfsObjectKey: string | null;
    lastLatencyMs: number | null;
    lastMsgRate: number | null;
    rowCount: number | null;
  }>,
): Promise<DataSourceRecord | null> {
  const now = new Date();
  const { username, secret, ...rest } = patch;
  const encPatch: Record<string, unknown> = { ...rest, updatedAt: now };
  if (username !== undefined) encPatch['usernameEnc'] = encryptSecret(username);
  if (secret !== undefined && secret !== '') encPatch['secretEnc'] = encryptSecret(secret);

  if (usePostgres) {
    const db = getDb()!;
    const [updated] = await db
      .update(dataSources)
      .set(encPatch)
      .where(eq(dataSources.id, id))
      .returning();
    return updated ? mapDataSource(updated) : null;
  }

  const s = loadFileStore();
  const idx = s.dataSources.findIndex((d) => d.id === id);
  if (idx === -1) return null;
  const cur = s.dataSources[idx];
  s.dataSources[idx] = {
    ...cur,
    ...rest,
    usernameEnc: username !== undefined ? encryptSecret(username) : cur.usernameEnc,
    secretEnc: secret !== undefined && secret !== '' ? encryptSecret(secret) : cur.secretEnc,
    updatedAt: now.toISOString(),
  };
  saveFileStore(s);
  return mapDataSource(s.dataSources[idx]);
}

export async function deleteDataSource(id: number): Promise<boolean> {
  if (usePostgres) {
    const db = getDb()!;
    const deleted = await db.delete(dataSources).where(eq(dataSources.id, id)).returning();
    return deleted.length > 0;
  }
  const s = loadFileStore();
  const before = s.dataSources.length;
  s.dataSources = s.dataSources.filter((d) => d.id !== id);
  saveFileStore(s);
  return s.dataSources.length < before;
}

export async function getLatestModel(projectId: number): Promise<ModelRecord | null> {
  if (usePostgres) {
    const db = getDb()!;
    const [row] = await db
      .select()
      .from(models)
      .where(eq(models.projectId, projectId))
      .orderBy(desc(models.trainedAt))
      .limit(1);
    if (!row) return null;
    return {
      ...row,
      trainedAt: row.trainedAt.toISOString(),
    };
  }
  const s = loadFileStore();
  const matches = s.models
    .filter((m) => m.projectId === projectId)
    .sort((a, b) => b.trainedAt.localeCompare(a.trainedAt));
  return matches[0] ?? null;
}

export async function createModel(input: {
  projectId: number;
  version: string;
  rustfsWeightsKey: string;
  rustfsFirmwareKey?: string | null;
  mae: number;
  rmse: number;
  mape: number;
  accuracyPct: number;
  horizonSteps: number;
  modelParamsJson: Record<string, unknown>;
}): Promise<ModelRecord> {
  const now = new Date();
  if (usePostgres) {
    const db = getDb()!;
    const [created] = await db
      .insert(models)
      .values({
        ...input,
        rustfsFirmwareKey: input.rustfsFirmwareKey ?? null,
        trainedAt: now,
      })
      .returning();
    await db
      .update(deployments)
      .set({ modelId: created.id, horizonSteps: input.horizonSteps, updatedAt: now })
      .where(eq(deployments.projectId, input.projectId));
    return { ...created, trainedAt: created.trainedAt.toISOString() };
  }

  const s = loadFileStore();
  const created: FileStoreShape['models'][number] = {
    id: ++s.seq.models,
    projectId: input.projectId,
    version: input.version,
    rustfsWeightsKey: input.rustfsWeightsKey,
    rustfsFirmwareKey: input.rustfsFirmwareKey ?? null,
    mae: input.mae,
    rmse: input.rmse,
    mape: input.mape,
    accuracyPct: input.accuracyPct,
    horizonSteps: input.horizonSteps,
    modelParamsJson: input.modelParamsJson,
    trainedAt: now.toISOString(),
  };
  s.models.push(created);
  const depIdx = s.deployments.findIndex((d) => d.projectId === input.projectId);
  if (depIdx >= 0) {
    s.deployments[depIdx].modelId = created.id;
    s.deployments[depIdx].horizonSteps = input.horizonSteps;
    s.deployments[depIdx].updatedAt = now.toISOString();
  }
  saveFileStore(s);
  return created;
}

export async function updateModelFirmwareKey(modelId: number, firmwareKey: string): Promise<void> {
  if (usePostgres) {
    const db = getDb()!;
    await db.update(models).set({ rustfsFirmwareKey: firmwareKey }).where(eq(models.id, modelId));
    return;
  }
  const s = loadFileStore();
  const m = s.models.find((item) => item.id === modelId);
  if (m) {
    m.rustfsFirmwareKey = firmwareKey;
    saveFileStore(s);
  }
}

export async function getDeploymentWithHash(projectId: number): Promise<
  (DeploymentRecord & { tokenHash: string | null }) | null
> {
  if (usePostgres) {
    const db = getDb()!;
    const [row] = await db.select().from(deployments).where(eq(deployments.projectId, projectId));
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.projectId,
      modelId: row.modelId,
      apiStatus: row.apiStatus as DeploymentRecord['apiStatus'],
      deployMode: row.deployMode as DeploymentRecord['deployMode'],
      tokenPrefix: row.tokenPrefix,
      tokenHash: row.tokenHash,
      mqttBroker: row.mqttBroker,
      inputTopic: row.inputTopic,
      outputTopic: row.outputTopic,
      targetMcu: row.targetMcu as DeploymentRecord['targetMcu'],
      quantization: row.quantization as DeploymentRecord['quantization'],
      enableFastFft: row.enableFastFft,
      windowing: row.windowing as DeploymentRecord['windowing'],
      horizonSteps: row.horizonSteps,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
  const s = loadFileStore();
  return s.deployments.find((d) => d.projectId === projectId) ?? null;
}

export async function getDeployment(projectId: number): Promise<DeploymentRecord | null> {
  const row = await getDeploymentWithHash(projectId);
  if (!row) return null;
  const { tokenHash: _omit, ...safe } = row;
  return safe;
}

export async function upsertDeployment(
  projectId: number,
  patch: Partial<{
    modelId: number | null;
    apiStatus: 'Active' | 'Stopped';
    deployMode: 'HTTP REST Endpoint' | 'MQTT Worker';
    tokenHash: string | null;
    tokenPrefix: string | null;
    mqttBroker: string;
    inputTopic: string;
    outputTopic: string;
    targetMcu: 'ESP32' | 'ESP32-S3';
    quantization: DeploymentRecord['quantization'];
    enableFastFft: boolean;
    windowing: DeploymentRecord['windowing'];
    horizonSteps: number;
  }>,
): Promise<DeploymentRecord> {
  const now = new Date();
  if (usePostgres) {
    const db = getDb()!;
    const [existing] = await db
      .select()
      .from(deployments)
      .where(eq(deployments.projectId, projectId));
    let row;
    if (existing) {
      [row] = await db
        .update(deployments)
        .set({ ...patch, updatedAt: now })
        .where(eq(deployments.projectId, projectId))
        .returning();
    } else {
      [row] = await db
        .insert(deployments)
        .values({ projectId, ...patch, updatedAt: now })
        .returning();
    }
    const { tokenHash: _omit, ...safe } = row;
    return {
      ...safe,
      apiStatus: safe.apiStatus as DeploymentRecord['apiStatus'],
      deployMode: safe.deployMode as DeploymentRecord['deployMode'],
      targetMcu: safe.targetMcu as DeploymentRecord['targetMcu'],
      quantization: safe.quantization as DeploymentRecord['quantization'],
      windowing: safe.windowing as DeploymentRecord['windowing'],
      updatedAt: safe.updatedAt.toISOString(),
    };
  }

  const s = loadFileStore();
  const idx = s.deployments.findIndex((d) => d.projectId === projectId);
  if (idx >= 0) {
    s.deployments[idx] = { ...s.deployments[idx], ...patch, updatedAt: now.toISOString() };
  } else {
    s.deployments.push({
      id: ++s.seq.deployments,
      projectId,
      modelId: patch.modelId ?? null,
      apiStatus: patch.apiStatus ?? 'Stopped',
      deployMode: patch.deployMode ?? 'HTTP REST Endpoint',
      tokenHash: patch.tokenHash ?? null,
      tokenPrefix: patch.tokenPrefix ?? null,
      mqttBroker: patch.mqttBroker ?? '',
      inputTopic: patch.inputTopic ?? '',
      outputTopic: patch.outputTopic ?? '',
      targetMcu: patch.targetMcu ?? 'ESP32-S3',
      quantization: patch.quantization ?? 'INT8 Quantized (CMSIS/ESP-DSP)',
      enableFastFft: patch.enableFastFft ?? true,
      windowing: patch.windowing ?? 'Hamming',
      horizonSteps: patch.horizonSteps ?? 24,
      updatedAt: now.toISOString(),
    });
  }
  saveFileStore(s);
  return (await getDeployment(projectId))!;
}

export async function listTelemetryLogs(
  projectId: number,
  options?: { level?: 'INFO' | 'WARN' | 'ERROR'; limit?: number },
): Promise<TelemetryLogRecord[]> {
  const limit = options?.limit ?? 100;
  if (usePostgres) {
    const db = getDb()!;
    const cond = options?.level
      ? and(eq(telemetryLogs.projectId, projectId), eq(telemetryLogs.level, options.level))
      : eq(telemetryLogs.projectId, projectId);
    const rows = await db
      .select()
      .from(telemetryLogs)
      .where(cond)
      .orderBy(desc(telemetryLogs.createdAt))
      .limit(limit);
    return rows.reverse().map((r) => ({
      ...r,
      level: r.level as TelemetryLogRecord['level'],
      createdAt: r.createdAt.toISOString(),
    }));
  }

  const s = loadFileStore();
  let rows = s.telemetryLogs.filter((t) => t.projectId === projectId);
  if (options?.level) {
    rows = rows.filter((t) => t.level === options.level);
  }
  return rows.slice(-limit);
}

export async function insertTelemetryLog(input: {
  projectId: number;
  sourceName: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
  meanValue?: number | null;
  mae?: number | null;
  rmse?: number | null;
  mape?: number | null;
  latencyMs?: number | null;
  withinCi?: number | null;
  forecastJson?: TelemetryLogRecord['forecastJson'];
}): Promise<TelemetryLogRecord> {
  const now = new Date();
  if (usePostgres) {
    const db = getDb()!;
    const [created] = await db
      .insert(telemetryLogs)
      .values({
        projectId: input.projectId,
        sourceName: input.sourceName,
        level: input.level,
        message: input.message,
        meanValue: input.meanValue ?? null,
        mae: input.mae ?? null,
        rmse: input.rmse ?? null,
        mape: input.mape ?? null,
        latencyMs: input.latencyMs ?? null,
        withinCi: input.withinCi ?? null,
        forecastJson: input.forecastJson ?? null,
        createdAt: now,
      })
      .returning();
    return {
      ...created,
      level: created.level as TelemetryLogRecord['level'],
      createdAt: created.createdAt.toISOString(),
    };
  }

  const s = loadFileStore();
  const created: FileStoreShape['telemetryLogs'][number] = {
    id: ++s.seq.telemetryLogs,
    projectId: input.projectId,
    sourceName: input.sourceName,
    level: input.level,
    message: input.message,
    meanValue: input.meanValue ?? null,
    mae: input.mae ?? null,
    rmse: input.rmse ?? null,
    mape: input.mape ?? null,
    latencyMs: input.latencyMs ?? null,
    withinCi: input.withinCi ?? null,
    forecastJson: input.forecastJson ?? null,
    createdAt: now.toISOString(),
  };
  s.telemetryLogs.push(created);
  if (s.telemetryLogs.length > 1000) {
    s.telemetryLogs = s.telemetryLogs.slice(-1000);
  }
  saveFileStore(s);
  return created;
}

export async function clearTelemetryLogs(projectId: number): Promise<void> {
  if (usePostgres) {
    const db = getDb()!;
    await db.delete(telemetryLogs).where(eq(telemetryLogs.projectId, projectId));
    return;
  }
  const s = loadFileStore();
  s.telemetryLogs = s.telemetryLogs.filter((t) => t.projectId !== projectId);
  saveFileStore(s);
}
