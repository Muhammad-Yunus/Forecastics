import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  category: text('category').notNull().default('Climate & Weather'),
  status: text('status').notNull().default('Draft'),
  samplingRateHz: doublePrecision('sampling_rate_hz').notNull().default(1),
  windowSize: integer('window_size').notNull().default(168),
  windowUnit: text('window_unit').notNull().default('hrs'),
  modelSummary: text('model_summary').notNull().default('Unconfigured'),
  sourceLabel: text('source_label').notNull().default('Unbound'),
  sparklineJson: jsonb('sparkline_json').$type<number[] | null>().default(null),
  forecastPreviewJson: jsonb('forecast_preview_json')
    .$type<{
      historical: number[];
      forecast: number[];
      upper: number[];
      lower: number[];
    } | null>()
    .default(null),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const pipelines = pgTable('pipelines', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  nodesJson: jsonb('nodes_json').$type<unknown[]>().notNull().default([]),
  edgesJson: jsonb('edges_json').$type<unknown[]>().notNull().default([]),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const dataSources = pgTable('data_sources', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  protocolType: text('protocol_type').notNull(),
  endpointUrl: text('endpoint_url').notNull(),
  clientId: text('client_id').notNull().default(''),
  usernameEnc: text('username_enc').notNull().default(''),
  secretEnc: text('secret_enc').notNull().default(''),
  channelColumns: text('channel_columns').notNull().default('timestamp, value'),
  payloadParser: text('payload_parser').notNull().default('JSON Formatted (Sensor Payload)'),
  status: text('status').notNull().default('Offline'),
  rustfsObjectKey: text('rustfs_object_key'),
  lastLatencyMs: doublePrecision('last_latency_ms'),
  lastMsgRate: doublePrecision('last_msg_rate'),
  rowCount: integer('row_count'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const models = pgTable('models', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  version: text('version').notNull(),
  rustfsWeightsKey: text('rustfs_weights_key').notNull(),
  rustfsFirmwareKey: text('rustfs_firmware_key'),
  mae: doublePrecision('mae').notNull(),
  rmse: doublePrecision('rmse').notNull(),
  mape: doublePrecision('mape').notNull(),
  accuracyPct: doublePrecision('accuracy_pct').notNull(),
  horizonSteps: integer('horizon_steps').notNull().default(24),
  modelParamsJson: jsonb('model_params_json').$type<Record<string, unknown>>().notNull().default({}),
  trainedAt: timestamp('trained_at').defaultNow().notNull(),
});

export const deployments = pgTable('deployments', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  modelId: integer('model_id').references(() => models.id, { onDelete: 'set null' }),
  apiStatus: text('api_status').notNull().default('Stopped'),
  deployMode: text('deploy_mode').notNull().default('HTTP REST Endpoint'),
  tokenHash: text('token_hash'),
  tokenPrefix: text('token_prefix'),
  mqttBroker: text('mqtt_broker').notNull().default(''),
  inputTopic: text('input_topic').notNull().default(''),
  outputTopic: text('output_topic').notNull().default(''),
  targetMcu: text('target_mcu').notNull().default('ESP32-S3'),
  quantization: text('quantization').notNull().default('INT8 Quantized (CMSIS/ESP-DSP)'),
  enableFastFft: boolean('enable_fast_fft').notNull().default(true),
  windowing: text('windowing').notNull().default('Hamming'),
  horizonSteps: integer('horizon_steps').notNull().default(24),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const telemetryLogs = pgTable('telemetry_logs', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  sourceName: text('source_name').notNull(),
  level: text('level').notNull().default('INFO'),
  message: text('message').notNull(),
  meanValue: doublePrecision('mean_value'),
  mae: doublePrecision('mae'),
  rmse: doublePrecision('rmse'),
  mape: doublePrecision('mape'),
  latencyMs: doublePrecision('latency_ms'),
  withinCi: doublePrecision('within_ci'),
  forecastJson: jsonb('forecast_json').$type<{
    historical: number[];
    forecast: number[];
    upper: number[];
    lower: number[];
  } | null>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});
