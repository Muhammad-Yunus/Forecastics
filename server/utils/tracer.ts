import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type TraceLevel = 'INFO' | 'WARN' | 'ERROR';
export type TraceComponent =
  | 'api'
  | 'engine'
  | 'connector'
  | 'firmware'
  | 'storage'
  | 'db'
  | 'system';

export interface SystemTraceRecord {
  id: number;
  traceId: string;
  timestamp: string;
  level: TraceLevel;
  component: TraceComponent;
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

const MAX_TRACES_IN_MEMORY = 500;
const traceDir = path.resolve(process.cwd(), '.foresense');
const traceFile = path.join(traceDir, 'traces.jsonl');
const MAX_TRACE_FILE_BYTES = 1024 * 1024;

let seqId = 1;
let traces: SystemTraceRecord[] = [];
let loadedFromDisk = false;
let traceBroadcaster: ((trace: SystemTraceRecord) => void) | null = null;

export function setTraceBroadcaster(fn: (trace: SystemTraceRecord) => void): void {
  traceBroadcaster = fn;
}

export function generateTraceId(): string {
  return `tr_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function loadExistingTraces(): void {
  if (loadedFromDisk) return;
  loadedFromDisk = true;
  try {
    if (!fs.existsSync(traceFile)) return;
    const raw = fs.readFileSync(traceFile, 'utf8');
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-MAX_TRACES_IN_MEMORY);
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as SystemTraceRecord;
        traces.push(parsed);
        if (parsed.id >= seqId) seqId = parsed.id + 1;
      } catch {
        // skip corrupted line
      }
    }
  } catch {
    // ignore read failures at boot
  }
}

function persistTraceLine(rec: SystemTraceRecord): void {
  try {
    fs.mkdirSync(traceDir, { recursive: true });
    if (fs.existsSync(traceFile)) {
      const stat = fs.statSync(traceFile);
      if (stat.size > MAX_TRACE_FILE_BYTES) {
        const keep = traces.slice(-200).map((t) => JSON.stringify(t)).join('\n') + '\n';
        fs.writeFileSync(traceFile, keep, 'utf8');
      }
    }
    fs.appendFileSync(traceFile, `${JSON.stringify(rec)}\n`, 'utf8');
  } catch {
    // non-fatal disk persistence failure
  }
}

export function recordTrace(input: {
  traceId?: string;
  level: TraceLevel;
  component: TraceComponent;
  message: string;
  method?: string;
  path?: string;
  statusCode?: number;
  durationMs?: number;
  projectId?: number;
  errorCode?: string;
  stack?: string;
  metadata?: Record<string, unknown>;
}): SystemTraceRecord {
  loadExistingTraces();
  const rec: SystemTraceRecord = {
    id: seqId++,
    traceId: input.traceId || generateTraceId(),
    timestamp: new Date().toISOString(),
    level: input.level,
    component: input.component,
    message: input.message,
    ...(input.method ? { method: input.method } : {}),
    ...(input.path ? { path: input.path } : {}),
    ...(input.statusCode !== undefined ? { statusCode: input.statusCode } : {}),
    ...(input.durationMs !== undefined ? { durationMs: Number(input.durationMs.toFixed(2)) } : {}),
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    ...(input.errorCode ? { errorCode: input.errorCode } : {}),
    ...(input.stack ? { stack: input.stack.split('\n').slice(0, 8).join('\n') } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };

  traces.push(rec);
  if (traces.length > MAX_TRACES_IN_MEMORY) {
    traces = traces.slice(-MAX_TRACES_IN_MEMORY);
  }

  if (rec.level === 'ERROR' || rec.level === 'WARN' || rec.component !== 'api') {
    persistTraceLine(rec);
  }

  if (rec.level === 'ERROR') {
    console.error(`[${rec.traceId}] [${rec.component.toUpperCase()}] ${rec.message}`);
  } else if (rec.level === 'WARN') {
    console.warn(`[${rec.traceId}] [${rec.component.toUpperCase()}] ${rec.message}`);
  }

  if (traceBroadcaster) {
    try {
      traceBroadcaster(rec);
    } catch {
      // ignore ws broadcast error
    }
  }
  return rec;
}

export function listTraces(filter?: {
  level?: TraceLevel;
  component?: TraceComponent;
  traceId?: string;
  projectId?: number;
  limit?: number;
}): SystemTraceRecord[] {
  loadExistingTraces();
  let rows = [...traces];
  if (filter?.level) {
    rows = rows.filter((t) => t.level === filter.level);
  }
  if (filter?.component) {
    rows = rows.filter((t) => t.component === filter.component);
  }
  if (filter?.traceId) {
    const q = filter.traceId.toLowerCase();
    rows = rows.filter((t) => t.traceId.toLowerCase().includes(q));
  }
  if (filter?.projectId !== undefined) {
    rows = rows.filter((t) => t.projectId === filter.projectId);
  }
  const lim = Math.max(1, Math.min(500, filter?.limit ?? 150));
  return rows.slice(-lim).reverse();
}

export function clearTraces(): void {
  traces = [];
  loadedFromDisk = true;
  try {
    if (fs.existsSync(traceFile)) {
      fs.unlinkSync(traceFile);
    }
  } catch {
    // ignore
  }
}

export function getTraceSummary() {
  loadExistingTraces();
  const total = traces.length;
  const errors = traces.filter((t) => t.level === 'ERROR').length;
  const warnings = traces.filter((t) => t.level === 'WARN').length;
  const apiDurations = traces
    .filter((t) => t.component === 'api' && t.durationMs !== undefined)
    .map((t) => t.durationMs as number)
    .sort((a, b) => a - b);
  const p95ApiMs =
    apiDurations.length > 0
      ? apiDurations[Math.min(apiDurations.length - 1, Math.floor(apiDurations.length * 0.95))]
      : 0;
  return {
    totalTraces: total,
    errorCount: errors,
    warnCount: warnings,
    p95ApiMs: Number(p95ApiMs.toFixed(2)),
    errorRatePct: total > 0 ? Number(((errors / total) * 100).toFixed(2)) : 0,
  };
}
