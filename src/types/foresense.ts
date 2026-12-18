export type ViewId = 'projects' | 'canvas' | 'datasources' | 'deployment' | 'telemetry' | 'settings';

export type ProjectCategory =
  | 'Climate & Weather'
  | 'Ambient & Environment'
  | 'Agriculture'
  | 'Urban & Smart City'
  | 'Hydrology';

export type ProjectStatus = 'Deployed API' | 'ESP32-S3 Ready' | 'Experiment' | 'Draft';

export type ProtocolType =
  | 'MQTT Broker'
  | 'Modbus RTU/TCP'
  | 'HTTP Webhook'
  | 'Web Serial'
  | 'File / Dataset';

export type PayloadParserType =
  | 'JSON Formatted (Sensor Payload)'
  | 'CSV Delimited (Timestamp, Values)'
  | 'Raw Float32 Binary';

export type TargetMcu = 'ESP32' | 'ESP32-S3';
export type QuantizationMode =
  | 'INT8 Quantized (CMSIS/ESP-DSP)'
  | 'FP16 Half-Precision'
  | 'FP32 Float';
export type DspWindowingMode = 'Hamming' | 'Hann' | 'Blackman' | 'Rectangular';

export interface ProjectRecord {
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
  forecastPreviewJson: {
    historical: number[];
    forecast: number[];
    upper: number[];
    lower: number[];
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineNodeData {
  label: string;
  subtitle?: string;
  blockType: string;
  category: 'sources' | 'preprocessing' | 'forecasting' | 'postprocessing';
  badge?: 'PCU' | 'POU';
  params: Record<string, string | number | boolean>;
  dataSourceId?: number | null;
  waveform?: number[];
  forecastOverlay?: number[];
  upperBound?: number[];
  lowerBound?: number[];
  anomalyIndices?: number[];
  statusText?: string;
}

export interface PipelineNode {
  id: string;
  type?: string;
  position: { x: number; y: number };
  data: PipelineNodeData;
}

export interface PipelineEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  animated?: boolean;
}

export interface PipelineRecord {
  id: number;
  projectId: number;
  nodesJson: PipelineNode[];
  edgesJson: PipelineEdge[];
  updatedAt: string;
}

export interface DataSourceRecord {
  id: number;
  name: string;
  protocolType: ProtocolType;
  endpointUrl: string;
  clientId: string;
  hasUsername: boolean;
  usernameMasked: string;
  hasSecret: boolean;
  channelColumns: string;
  payloadParser: PayloadParserType;
  status: 'Ready' | 'Offline' | 'Streaming';
  rustfsObjectKey: string | null;
  lastLatencyMs: number | null;
  lastMsgRate: number | null;
  rowCount?: number | null;
  updatedAt: string;
}

export interface ModelRecord {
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
  trainedAt: string;
}

export interface DeploymentRecord {
  id: number;
  projectId: number;
  modelId: number | null;
  apiStatus: 'Active' | 'Stopped';
  deployMode: 'HTTP REST Endpoint' | 'MQTT Worker';
  tokenPrefix: string | null;
  mqttBroker: string;
  inputTopic: string;
  outputTopic: string;
  targetMcu: TargetMcu;
  quantization: QuantizationMode;
  enableFastFft: boolean;
  windowing: DspWindowingMode;
  horizonSteps: number;
  updatedAt: string;
}

export interface TelemetryLogRecord {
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
  forecastJson: {
    historical: number[];
    forecast: number[];
    upper: number[];
    lower: number[];
  } | null;
  createdAt: string;
}

export interface AnomalyPoint {
  index: number; // index within historical[]
  value: number;
  score: number;
  detector: string;
  reason: string;
}

export interface ForecastExecutionResult {
  projectId: number;
  projectName: string;
  timestamp: string;
  horizonSteps: number;
  historical: number[];
  processed: number[];
  forecast: number[];
  confidenceUpper: number[];
  confidenceLower: number[];
  mae: number;
  rmse: number;
  mape: number;
  withinCiPct: number;
  latencyMs: number;
  anomalies: AnomalyPoint[];
  driftSummary: {
    detected: boolean;
    cusumMax: number;
    maxModifiedZ: number;
    ewmaAlerts: number;
    thresholdBreaches: number;
    methodSummary: string;
  };
  errorHistogram: Array<{ bin: string; count: number }>;
  horizonConfidence: {
    shortTerm: number;
    midTerm: number;
    longTerm: number;
  };
  nodeWaveforms: Record<
    string,
    {
      waveform: number[];
      forecastOverlay?: number[];
      upperBound?: number[];
      lowerBound?: number[];
      anomalyIndices?: number[];
      statusText?: string;
    }
  >;
  diagnostics?: string[];
}

export interface SystemTraceRecord {
  id: number;
  traceId: string;
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  component: 'api' | 'engine' | 'connector' | 'firmware' | 'storage' | 'db' | 'system';
  message: string;
  method?: string;
  path?: string;
  statusCode?: number;
  durationMs?: number;
  projectId?: number;
  errorCode?: string;
  stack?: string;
  metadata?: Record<string, unknown>;
}

export interface SystemStatusInfo {
  databaseEngine: 'PostgreSQL (Drizzle ORM)' | 'Embedded Server Store (PostgreSQL fallback)';
  postgresConfigured: boolean;
  postgresConnected: boolean;
  objectStorageEngine: 'RustFS S3' | 'Local Artifact Object Store (RustFS fallback)';
  rustfsConfigured: boolean;
  rustfsBucket: string;
  activeMqttStreams: number;
  activeWsClients: number;
  encryptionAlgorithm: 'AES-256-GCM';
  uptimeSeconds?: number;
  memoryRssMb?: number;
  heapUsedMb?: number;
  errorCount?: number;
  warnCount?: number;
  p95ApiMs?: number;
}

export interface DashboardSummary {
  totalProjects: number;
  activeProjects: number;
  draftProjects: number;
  activeDeployments: number;
  esp32Targets: number;
  configuredSources: number;
  activeSources: number;
  offlineSources: number;
}
