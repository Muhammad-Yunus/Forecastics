import type {
  DashboardSummary,
  DataSourceRecord,
  DeploymentRecord,
  ForecastExecutionResult,
  ModelRecord,
  PayloadParserType,
  PipelineEdge,
  PipelineNode,
  PipelineRecord,
  ProjectCategory,
  ProjectRecord,
  ProjectStatus,
  ProtocolType,
  SystemStatusInfo,
  SystemTraceRecord,
  TelemetryLogRecord,
} from '../types/foresense';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    traceId?: string;
  } & T;
  if (!res.ok) {
    const traceId = data.traceId || res.headers.get('X-Request-Id');
    const baseMsg = data.error || `Request failed (${res.status})`;
    throw new Error(traceId ? `${baseMsg} [Trace: ${traceId}]` : baseMsg);
  }
  return data;
}

export const api = {
  getSystemStatus: () =>
    requestJson<{ system: SystemStatusInfo; summary: DashboardSummary }>('/api/system/status'),

  getSystemHealth: () =>
    requestJson<{
      status: string;
      timestamp: string;
      uptimeSeconds: number;
      memory: { rssMb: number; heapUsedMb: number; heapTotalMb: number };
      database: {
        mode: string;
        postgresConfigured: boolean;
        postgresConnected: boolean;
        probeLatencyMs: number;
      };
      objectStorage: { rustfsConfigured: boolean; rustfsConnected: boolean; bucket: string };
      realtime: { activeStreams: number; activeWsClients: number };
      traces: {
        totalTraces: number;
        errorCount: number;
        warnCount: number;
        p95ApiMs: number;
        errorRatePct: number;
      };
    }>('/api/system/health'),

  getSystemTraces: (params?: {
    level?: 'INFO' | 'WARN' | 'ERROR';
    component?: string;
    traceId?: string;
    projectId?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.level) qs.set('level', params.level);
    if (params?.component) qs.set('component', params.component);
    if (params?.traceId) qs.set('traceId', params.traceId);
    if (params?.projectId !== undefined) qs.set('projectId', String(params.projectId));
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return requestJson<{
      traces: SystemTraceRecord[];
      summary: {
        totalTraces: number;
        errorCount: number;
        warnCount: number;
        p95ApiMs: number;
        errorRatePct: number;
      };
    }>(`/api/system/traces${q ? `?${q}` : ''}`);
  },

  clearSystemTraces: () =>
    requestJson<{ cleared: boolean }>('/api/system/traces', { method: 'DELETE' }),

  listProjects: () =>
    requestJson<{ projects: ProjectRecord[]; summary: DashboardSummary }>('/api/projects'),

  createProject: (payload: {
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
  }) =>
    requestJson<{ project: ProjectRecord }>('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  importProject: (payload: unknown) =>
    requestJson<{ project: ProjectRecord }>('/api/projects/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  createProjectFromPreset: (presetId: string, name?: string) =>
    requestJson<{ project: ProjectRecord }>('/api/projects/from-preset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId, ...(name ? { name } : {}) }),
    }),

  syncMissingPresets: () =>
    requestJson<{ createdCount: number; createdProjects: ProjectRecord[]; totalPresets: number }>(
      '/api/projects/sync-presets',
      { method: 'POST' },
    ),

  getProject: (id: number) =>
    requestJson<{
      project: ProjectRecord;
      pipeline: PipelineRecord | null;
      model: ModelRecord | null;
      deployment: DeploymentRecord | null;
      streaming: boolean;
      latestExecution: ForecastExecutionResult | null;
    }>(`/api/projects/${id}`),

  deleteProject: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),

  savePipeline: (id: number, nodesJson: PipelineNode[], edgesJson: PipelineEdge[]) =>
    requestJson<{ pipeline: PipelineRecord }>(`/api/projects/${id}/pipeline`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodesJson, edgesJson }),
    }),

  runPipeline: (id: number, body?: { dataSourceId?: number | null; samples?: number[] }) =>
    requestJson<{ streaming: boolean; execution: ForecastExecutionResult | null }>(
      `/api/projects/${id}/run`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      },
    ),

  stopPipeline: (id: number) =>
    requestJson<{ streaming: boolean }>(`/api/projects/${id}/stop`, { method: 'POST' }),

  trainPipeline: (id: number, body?: { dataSourceId?: number | null; series?: number[] }) =>
    requestJson<{ model: ModelRecord; execution: ForecastExecutionResult | null }>(
      `/api/projects/${id}/train`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      },
    ),

  getLogs: (id: number, level?: 'INFO' | 'WARN' | 'ERROR') =>
    requestJson<{ logs: TelemetryLogRecord[] }>(
      `/api/projects/${id}/logs${level ? `?level=${level}` : ''}`,
    ),

  clearLogs: (id: number) =>
    requestJson<{ cleared: boolean }>(`/api/projects/${id}/logs`, { method: 'DELETE' }),

  listDataSources: () =>
    requestJson<{ dataSources: DataSourceRecord[] }>('/api/datasources'),

  createDataSource: (payload: {
    name: string;
    protocolType: ProtocolType;
    endpointUrl: string;
    clientId?: string;
    username?: string;
    secret?: string;
    channelColumns?: string;
    payloadParser?: PayloadParserType;
  }) =>
    requestJson<{ dataSource: DataSourceRecord }>('/api/datasources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  updateDataSource: (
    id: number,
    payload: Partial<{
      name: string;
      protocolType: ProtocolType;
      endpointUrl: string;
      clientId: string;
      username: string;
      secret: string;
      channelColumns: string;
      payloadParser: PayloadParserType;
    }>,
  ) =>
    requestJson<{ dataSource: DataSourceRecord }>(`/api/datasources/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteDataSource: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/datasources/${id}`, { method: 'DELETE' }),

  testDataSource: (id: number) =>
    requestJson<{
      result: { ok: boolean; latencyMs: number; message: string };
      dataSource: DataSourceRecord | null;
    }>(`/api/datasources/${id}/test`, { method: 'POST' }),

  uploadCsvToSource: async (id: number, file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`/api/datasources/${id}/upload-csv`, {
      method: 'POST',
      body: formData,
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      traceId?: string;
    };
    if (!res.ok) {
      const traceId = data.traceId || res.headers.get('X-Request-Id');
      const baseMsg = data.error || `CSV upload failed (${res.status})`;
      throw new Error(traceId ? `${baseMsg} [Trace: ${traceId}]` : baseMsg);
    }
    return data as {
      dataSource: DataSourceRecord;
      storageEngine: 'rustfs' | 'local';
      columns: string[];
      selectedColumn: string;
      rowCount: number;
      preview: number[];
    };
  },

  getDeployment: (id: number) =>
    requestJson<{
      project: ProjectRecord;
      deployment: DeploymentRecord;
      model: ModelRecord | null;
      footprint: {
        flashUsedKb: number;
        flashTotalKb: number;
        flashPct: number;
        sramUsedKb: number;
        sramTotalKb: number;
        sramPct: number;
        estimatedLatencyMs: number;
        accelerationLabel: string;
      };
      p95Latency: number;
      loggedEventsCount: number;
    }>(`/api/projects/${id}/deployment`),

  updateDeployment: (id: number, patch: Partial<DeploymentRecord>) =>
    requestJson<{
      deployment: DeploymentRecord;
      footprint: {
        flashUsedKb: number;
        flashTotalKb: number;
        flashPct: number;
        sramUsedKb: number;
        sramTotalKb: number;
        sramPct: number;
        estimatedLatencyMs: number;
        accelerationLabel: string;
      };
    }>(`/api/projects/${id}/deployment`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  rotateApiToken: (id: number) =>
    requestJson<{ rawToken: string; deployment: DeploymentRecord }>(
      `/api/projects/${id}/deployment/rotate-token`,
      { method: 'POST' },
    ),

  testInference: (slug: string, values?: number[]) =>
    requestJson<{
      timestamp: string;
      project: string;
      horizon_steps: number;
      horizon_hours: number;
      forecast: number[];
      confidence_upper: number[];
      confidence_lower: number[];
      mae: number;
      rmse: number;
      mape: number;
      latency_ms: number;
    }>(`/api/v1/predict/${slug}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forecastics-test': 'true',
      },
      body: JSON.stringify(values ? { values } : {}),
    }),

  ingestSamples: (slug: string, values: number[], sourceName?: string) =>
    requestJson<{ ingested: number; execution: ForecastExecutionResult | null }>(
      `/api/v1/ingest/${slug}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forecastics-internal': 'true',
        },
        body: JSON.stringify({ values, sourceName }),
      },
    ),
};
