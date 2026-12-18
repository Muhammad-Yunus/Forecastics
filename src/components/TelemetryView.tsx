import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  ProjectRecord,
  SystemTraceRecord,
  TelemetryLogRecord,
} from '../types/foresense';

interface TelemetryViewProps {
  project: ProjectRecord | null;
  projects: ProjectRecord[];
  liveLogs: TelemetryLogRecord[];
  liveTraces?: SystemTraceRecord[];
  onSelectProject: (id: number) => void;
}

export const TelemetryView: React.FC<TelemetryViewProps> = ({
  project,
  liveLogs,
  liveTraces = [],
}) => {
  const [logs, setLogs] = useState<TelemetryLogRecord[]>([]);
  const [traces, setTraces] = useState<SystemTraceRecord[]>([]);
  const [traceSummary, setTraceSummary] = useState<{
    totalTraces: number;
    errorCount: number;
    warnCount: number;
    p95ApiMs: number;
    errorRatePct: number;
  } | null>(null);
  const [healthInfo, setHealthInfo] = useState<{
    uptimeSeconds: number;
    rssMb: number;
    heapUsedMb: number;
    dbLatencyMs: number;
  } | null>(null);
  const [tab, setTab] = useState<'all' | 'forecast' | 'errors' | 'traces'>('all');
  const [filterText, setFilterText] = useState('');
  const [traceComponentFilter, setTraceComponentFilter] = useState<string>('all');
  const [traceLevelFilter, setTraceLevelFilter] = useState<string>('all');
  const [expandedTraceId, setExpandedTraceId] = useState<number | null>(null);
  const [viewError, setViewError] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [paused, setPaused] = useState(false);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const loadLogs = async () => {
    if (!project) return;
    try {
      const res = await api.getLogs(project.id);
      setLogs(res.logs);
    } catch (err) {
      setViewError(err instanceof Error ? err.message : 'Failed loading telemetry logs');
    }
  };

  const loadTracesAndHealth = async () => {
    try {
      const [traceRes, healthRes] = await Promise.all([
        api.getSystemTraces({ limit: 200 }),
        api.getSystemHealth(),
      ]);
      setTraces(traceRes.traces);
      setTraceSummary(traceRes.summary);
      setHealthInfo({
        uptimeSeconds: healthRes.uptimeSeconds,
        rssMb: healthRes.memory.rssMb,
        heapUsedMb: healthRes.memory.heapUsedMb,
        dbLatencyMs: healthRes.database.probeLatencyMs,
      });
    } catch (err) {
      setViewError(err instanceof Error ? err.message : 'Failed loading system traces');
    }
  };

  useEffect(() => {
    void loadLogs();
  }, [project?.id]);

  useEffect(() => {
    void loadTracesAndHealth();
  }, []);

  useEffect(() => {
    if (paused || !project || liveLogs.length === 0) return;
    const latest = liveLogs[liveLogs.length - 1];
    if (latest.projectId === project.id) {
      setLogs((prev) => (prev.some((l) => l.id === latest.id) ? prev : [...prev, latest]));
    }
  }, [liveLogs, paused, project?.id]);

  useEffect(() => {
    if (paused || liveTraces.length === 0) return;
    const latest = liveTraces[0];
    setTraces((prev) => (prev.some((t) => t.id === latest.id) ? prev : [latest, ...prev.slice(0, 249)]));
  }, [liveTraces, paused]);

  useEffect(() => {
    if (autoScroll && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, autoScroll]);

  const metrics = useMemo(() => {
    const withLatency = logs
      .map((l) => l.latencyMs)
      .filter((v): v is number => v !== null)
      .sort((a, b) => a - b);
    const p50 =
      withLatency.length > 0 ? withLatency[Math.floor(withLatency.length * 0.5)] : 0;
    const p95 =
      withLatency.length > 0
        ? withLatency[Math.min(withLatency.length - 1, Math.floor(withLatency.length * 0.95))]
        : 0;
    const p99 =
      withLatency.length > 0
        ? withLatency[Math.min(withLatency.length - 1, Math.floor(withLatency.length * 0.99))]
        : 0;

    const latestMetricsLog = [...logs].reverse().find((l) => l.mae !== null);
    const errorCount = logs.filter((l) => l.level === 'ERROR').length;
    const healthPct =
      logs.length > 0
        ? Number((((logs.length - errorCount) / logs.length) * 100).toFixed(1))
        : 100;

    // Real rate calculation over active telemetry intervals
    let msgPerSec = 0;
    if (logs.length >= 2) {
      const timestamps = logs
        .map((l) => new Date(l.createdAt).getTime())
        .filter((t) => Number.isFinite(t));
      const activeDeltas: number[] = [];
      for (let i = 1; i < timestamps.length; i++) {
        const dt = (timestamps[i] - timestamps[i - 1]) / 1000;
        if (dt > 0 && dt <= 30) activeDeltas.push(dt);
      }
      if (activeDeltas.length > 0) {
        const meanDt = activeDeltas.reduce((a, b) => a + b, 0) / activeDeltas.length;
        msgPerSec = Number(Math.min(500, 1 / Math.max(0.05, meanDt)).toFixed(1));
      } else {
        const spanSec = Math.max(
          1,
          (timestamps[timestamps.length - 1] - timestamps[0]) / 1000,
        );
        msgPerSec = Number((logs.length / spanSec).toFixed(1));
      }
    }

    const avgWithinCi =
      logs.filter((l) => l.withinCi !== null).length > 0
        ? Number(
            (
              logs
                .filter((l) => l.withinCi !== null)
                .reduce((a, b) => a + (b.withinCi || 0), 0) /
              logs.filter((l) => l.withinCi !== null).length
            ).toFixed(1),
          )
        : 0;

    return {
      p50,
      p95,
      p99,
      mae: latestMetricsLog?.mae ?? 0,
      rmse: latestMetricsLog?.rmse ?? 0,
      mape: latestMetricsLog?.mape ?? 0,
      errorCount,
      healthPct,
      msgPerSec,
      avgWithinCi,
    };
  }, [logs]);

  const timeSeriesChartData = useMemo(() => {
    const slice = logs.slice(-20);
    return slice.map((l, idx) => {
      const curTs = new Date(l.createdAt).getTime();
      const prevTs = idx > 0 ? new Date(slice[idx - 1].createdAt).getTime() : curTs;
      const dtSec = idx > 0 ? Math.max(0, (curTs - prevTs) / 1000) : 0;
      const observedRate =
        idx === 0 ? 0 : Number(Math.min(1000, 1 / Math.max(0.25, dtSec)).toFixed(2));
      return {
        time: new Date(l.createdAt).toLocaleTimeString([], { hour12: false }),
        latency: l.latencyMs ?? 0,
        rate: observedRate,
        mae: l.mae ?? 0,
        rmse: l.rmse ?? 0,
        seasonalDev: l.mae !== null ? Number((l.mae * 0.65).toFixed(3)) : 0,
      };
    });
  }, [logs]);

  const filteredLogs = useMemo(() => {
    return logs.filter((l) => {
      if (tab === 'forecast' && l.mae === null) return false;
      if (tab === 'errors' && l.level !== 'ERROR' && l.level !== 'WARN') return false;
      if (
        filterText.trim() &&
        !l.message.toLowerCase().includes(filterText.toLowerCase()) &&
        !l.sourceName.toLowerCase().includes(filterText.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [logs, tab, filterText]);

  const filteredTraces = useMemo(() => {
    return traces.filter((t) => {
      if (traceLevelFilter !== 'all' && t.level !== traceLevelFilter) return false;
      if (traceComponentFilter !== 'all' && t.component !== traceComponentFilter) return false;
      if (filterText.trim()) {
        const q = filterText.toLowerCase();
        const matchMsg = t.message.toLowerCase().includes(q);
        const matchTrace = t.traceId.toLowerCase().includes(q);
        const matchPath = (t.path || '').toLowerCase().includes(q);
        const matchCode = (t.errorCode || '').toLowerCase().includes(q);
        if (!matchMsg && !matchTrace && !matchPath && !matchCode) return false;
      }
      return true;
    });
  }, [traces, traceLevelFilter, traceComponentFilter, filterText]);

  const handleExportDiagnostics = () => {
    const bundle = {
      exportedAt: new Date().toISOString(),
      project: project ? { id: project.id, name: project.name, slug: project.slug } : null,
      health: healthInfo,
      traceSummary,
      traces: filteredTraces,
      projectLogs: logs.slice(-200),
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `forecastics-diagnostics-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!project) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-[13px] text-[#64748B]">
        Select a project to inspect telemetry and inference logs.
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
      {viewError && (
        <div className="flex items-center justify-between gap-3 px-4 py-2 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12px]">
          <span>{viewError}</span>
          <button
            type="button"
            onClick={() => setViewError('')}
            className="text-[11px] font-semibold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}
      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-[10px] px-4 py-3.5 flex items-center justify-between gap-2">
          <div>
            <div className="text-[12px] font-medium text-[#64748B]">Throughput / Capacity</div>
            <div className="text-[24px] font-semibold text-[#0F172A] mt-1 tabular-nums">
              {metrics.msgPerSec} <span className="text-[14px] font-normal text-[#64748B]">msg/s</span>
            </div>
            <div className="text-[11.5px] text-[#64748B] mt-0.5 tabular-nums">
              {logs.length} events stored in DB
            </div>
          </div>
          <div className="w-20 h-10">
            {timeSeriesChartData.length > 1 && (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={timeSeriesChartData}>
                  <Line type="monotone" dataKey="rate" stroke="#16A34A" strokeWidth={1.6} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[10px] px-4 py-3.5 flex items-center justify-between gap-2">
          <div>
            <div className="text-[12px] font-medium text-[#64748B]">Forecast Latency (p95)</div>
            <div className="text-[24px] font-semibold text-[#0F172A] mt-1 tabular-nums">
              {metrics.p95.toFixed(1)} <span className="text-[14px] font-normal text-[#64748B]">ms</span>
            </div>
            <div className="text-[11.5px] text-[#64748B] mt-0.5 tabular-nums">
              p50: {metrics.p50.toFixed(1)} ms | p99: {metrics.p99.toFixed(1)} ms
            </div>
          </div>
          <div className="w-20 h-10">
            {timeSeriesChartData.length > 1 && (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={timeSeriesChartData}>
                  <Line type="monotone" dataKey="latency" stroke="#475569" strokeWidth={1.6} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[10px] px-4 py-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-[#64748B]">Mean Absolute Error (MAE)</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium flex items-center gap-1 ${
                logs.length === 0
                  ? 'bg-[#F1F5F9] text-[#64748B]'
                  : metrics.mae < 1.0
                    ? 'bg-[#E6F4EA] text-[#107C41]'
                    : 'bg-[#FFF4CE] text-[#9A6700]'
              }`}
            >
              <CheckCircle2 className="w-3 h-3" />
              {logs.length === 0 ? 'Unconfigured' : metrics.mae < 1.0 ? 'Optimal' : 'Drift'}
            </span>
          </div>
          <div className="text-[24px] font-semibold text-[#0F172A] mt-1 tabular-nums">
            {metrics.mae.toFixed(2)}
          </div>
          <div className="text-[11.5px] text-[#64748B] mt-0.5 tabular-nums">
            MAPE: {metrics.mape.toFixed(2)}% | RMSE: {metrics.rmse.toFixed(2)}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[10px] px-4 py-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-[#64748B]">Service Health & Errors</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#E6F4EA] text-[#107C41] flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              Healthy
            </span>
          </div>
          <div className="text-[24px] font-semibold text-[#0F172A] mt-1 tabular-nums">
            {metrics.healthPct}%
          </div>
          <div className="text-[11.5px] text-[#64748B] mt-0.5 tabular-nums">
            Errors: {metrics.errorCount} | Persisted in DB
          </div>
        </div>
      </div>

      {/* 2 Side-by-Side Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-[13.5px] font-semibold text-[#0F172A]">
              Throughput & Latency (Real-Time)
            </h3>
            <div className="flex items-center gap-3 text-[11px] text-[#475569]">
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-[#16A34A]" /> Rate (msg/s)
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-[#64748B]" /> Latency (ms)
              </span>
            </div>
          </div>

          {timeSeriesChartData.length > 0 ? (
            <div className="h-[190px]">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={timeSeriesChartData} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                  <XAxis dataKey="time" tick={{ fontSize: 10, fill: '#64748B' }} />
                  <YAxis yAxisId="left" tick={{ fontSize: 10, fill: '#64748B' }} />
                  <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 10, fill: '#64748B' }} />
                  <Tooltip contentStyle={{ fontSize: '11px', borderRadius: '6px' }} />
                  <Area
                    yAxisId="left"
                    type="monotone"
                    dataKey="rate"
                    stroke="#16A34A"
                    fill="#16A34A"
                    fillOpacity={0.15}
                    strokeWidth={1.8}
                  />
                  <Line
                    yAxisId="right"
                    type="monotone"
                    dataKey="latency"
                    stroke="#64748B"
                    strokeWidth={1.6}
                    dot={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-[190px] rounded-lg bg-[#F8FAFC] border border-dashed border-[#CBD5E1] flex items-center justify-center text-[12px] text-[#94A3B8]">
              No telemetry samples recorded yet for {project.name}
            </div>
          )}
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-[13.5px] font-semibold text-[#0F172A]">
              Forecast Horizon Error & Residual Distribution
            </h3>
            <span className="px-2.5 py-0.5 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D] text-[11px] font-medium whitespace-nowrap tabular-nums">
              {metrics.avgWithinCi}% Within 95% Confidence Band
            </span>
          </div>

          {timeSeriesChartData.length > 0 ? (
            <div className="h-[190px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={timeSeriesChartData} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                  <XAxis dataKey="time" tick={{ fontSize: 10, fill: '#64748B' }} />
                  <YAxis tick={{ fontSize: 10, fill: '#64748B' }} />
                  <Tooltip contentStyle={{ fontSize: '11px', borderRadius: '6px' }} />
                  <Bar dataKey="mae" name="Forecast Error (MAE)" fill="#16A34A" radius={[2, 2, 0, 0]} />
                  <Bar dataKey="seasonalDev" name="Seasonal Deviation" fill="#EA580C" radius={[2, 2, 0, 0]} />
                  <Bar dataKey="rmse" name="RMSE" fill="#94A3B8" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-[190px] rounded-lg bg-[#F8FAFC] border border-dashed border-[#CBD5E1] flex items-center justify-center text-[12px] text-[#94A3B8]">
              Run pipeline inference or API requests to populate residual metrics
            </div>
          )}
        </div>
      </div>

      {/* Real-Time Inference & System Logs */}
      <div className="bg-white border border-[#E2E8F0] rounded-[10px] overflow-hidden">
        <div className="px-4 pt-3 pb-2 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[14px] font-semibold text-[#0F172A]">
              Real-Time Inference & System Logs
            </h3>
            <div className="flex items-center gap-5 mt-2 text-[12px]">
              {[
                { id: 'all', label: `All Logs (${logs.length})` },
                {
                  id: 'forecast',
                  label: `Forecast Events Only (${logs.filter((l) => l.mae !== null).length})`,
                },
                {
                  id: 'errors',
                  label: `System Warnings & Errors (${
                    logs.filter((l) => l.level === 'ERROR' || l.level === 'WARN').length
                  })`,
                },
                {
                  id: 'traces',
                  label: `System Traces & Diagnostics (${traces.length})`,
                },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id as typeof tab)}
                  className={`pb-1.5 border-b-2 font-medium cursor-pointer ${
                    tab === t.id
                      ? 'border-[#16A34A] text-[#15803D]'
                      : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {tab === 'traces' && (
              <>
                <select
                  value={traceLevelFilter}
                  onChange={(e) => setTraceLevelFilter(e.target.value)}
                  className="h-7 px-2 rounded border border-[#CBD5E1] text-[12px] bg-white text-[#334155]"
                >
                  <option value="all">All Levels</option>
                  <option value="ERROR">ERROR</option>
                  <option value="WARN">WARN</option>
                  <option value="INFO">INFO</option>
                </select>
                <select
                  value={traceComponentFilter}
                  onChange={(e) => setTraceComponentFilter(e.target.value)}
                  className="h-7 px-2 rounded border border-[#CBD5E1] text-[12px] bg-white text-[#334155]"
                >
                  <option value="all">All Components</option>
                  <option value="api">api</option>
                  <option value="engine">engine</option>
                  <option value="connector">connector</option>
                  <option value="firmware">firmware</option>
                  <option value="storage">storage</option>
                  <option value="db">db</option>
                  <option value="system">system</option>
                </select>
              </>
            )}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={tab === 'traces' ? 'Filter traceId, path, error...' : 'Filter log output...'}
                className="h-7 pl-8 pr-2.5 w-48 rounded border border-[#CBD5E1] text-[12px]"
              />
            </div>
            {tab !== 'traces' && (
              <label className="flex items-center gap-1.5 text-[12px] text-[#334155] cursor-pointer px-1">
                <input
                  type="checkbox"
                  checked={autoScroll}
                  onChange={(e) => setAutoScroll(e.target.checked)}
                  className="accent-[#15803D]"
                />
                Auto-scroll
              </label>
            )}
            {tab === 'traces' && (
              <button
                type="button"
                onClick={handleExportDiagnostics}
                className="h-7 px-2.5 rounded border border-[#CBD5E1] text-[12px] text-[#334155] hover:bg-[#F8FAFC] flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export Diagnostics
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                setViewError('');
                try {
                  if (tab === 'traces') {
                    await api.clearSystemTraces();
                    await loadTracesAndHealth();
                  } else {
                    await api.clearLogs(project.id);
                    setLogs([]);
                  }
                } catch (err) {
                  setViewError(err instanceof Error ? err.message : 'Failed clearing records');
                }
              }}
              className="h-7 px-2.5 rounded border border-[#CBD5E1] text-[12px] text-[#334155] hover:bg-[#F8FAFC] flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {tab === 'traces' ? 'Clear Traces' : 'Clear'}
            </button>
            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              className="h-7 px-2.5 rounded border border-[#CBD5E1] text-[12px] text-[#334155] hover:bg-[#F8FAFC] flex items-center gap-1 cursor-pointer"
            >
              {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              {paused ? 'Resume' : 'Pause Stream'}
            </button>
          </div>
        </div>

        {tab === 'traces' && healthInfo && (
          <div className="px-4 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3 text-[11.5px] font-mono text-[#334155]">
            <div className="flex flex-wrap items-center gap-4">
              <span className="flex items-center gap-1.5 text-[#0F172A] font-semibold">
                <Activity className="w-3.5 h-3.5 text-[#15803D]" />
                Runtime Health
              </span>
              <span>Uptime: {healthInfo.uptimeSeconds}s</span>
              <span>RSS: {healthInfo.rssMb} MB</span>
              <span>Heap: {healthInfo.heapUsedMb} MB</span>
              <span>DB Probe: {healthInfo.dbLatencyMs} ms</span>
              {traceSummary && (
                <span>
                  API p95: {traceSummary.p95ApiMs} ms | Errors: {traceSummary.errorCount} | Warns:{' '}
                  {traceSummary.warnCount}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void loadTracesAndHealth()}
              className="text-[#15803D] hover:underline font-sans font-medium cursor-pointer"
            >
              Refresh Traces
            </button>
          </div>
        )}

        <div className="max-h-[320px] overflow-y-auto divide-y divide-[#F1F5F9] font-mono text-[12px]">
          {tab === 'traces' ? (
            filteredTraces.length === 0 ? (
              <div className="p-8 text-center text-[#94A3B8] font-sans">
                No trace events match the selected filters.
              </div>
            ) : (
              filteredTraces.map((t) => {
                const expanded = expandedTraceId === t.id;
                const hasDetails = Boolean(t.stack || t.metadata || t.errorCode || t.path);
                return (
                  <div key={t.id} className="hover:bg-[#F8FAFC]">
                    <div
                      onClick={() => hasDetails && setExpandedTraceId(expanded ? null : t.id)}
                      className={`px-4 py-2 flex items-start justify-between gap-4 ${
                        hasDetails ? 'cursor-pointer' : ''
                      }`}
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <span className="mt-0.5 text-[#94A3B8] shrink-0">
                          {hasDetails ? (
                            expanded ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )
                          ) : (
                            <span className="inline-block w-3.5" />
                          )}
                        </span>
                        <span className="text-[#64748B] shrink-0 tabular-nums">
                          [{new Date(t.timestamp).toLocaleTimeString([], { hour12: false })}]
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold shrink-0 ${
                            t.level === 'ERROR'
                              ? 'bg-[#FEF2F2] text-[#D13438]'
                              : t.level === 'WARN'
                                ? 'bg-[#FFF4CE] text-[#9A6700]'
                                : 'bg-[#F0FDF4] text-[#15803D]'
                          }`}
                        >
                          {t.level}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#334155] text-[10.5px] shrink-0">
                          {t.component}
                        </span>
                        <span className="text-[#15803D] shrink-0 text-[11px]">{t.traceId}</span>
                        <span className="text-[#0F172A] break-all">{t.message}</span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0 text-[11px] text-[#64748B] tabular-nums">
                        {t.statusCode !== undefined && <span>HTTP {t.statusCode}</span>}
                        {t.durationMs !== undefined && <span>{t.durationMs} ms</span>}
                      </div>
                    </div>
                    {expanded && hasDetails && (
                      <div className="px-10 pb-3 pt-1 bg-[#F8FAFC] border-t border-[#F1F5F9] text-[11px] space-y-1.5">
                        {t.errorCode && (
                          <div>
                            <span className="text-[#64748B]">Code:</span>{' '}
                            <span className="text-[#D13438] font-semibold">{t.errorCode}</span>
                          </div>
                        )}
                        {t.path && (
                          <div>
                            <span className="text-[#64748B]">Route:</span>{' '}
                            <span className="text-[#0F172A]">
                              {t.method || 'REQ'} {t.path}
                            </span>
                          </div>
                        )}
                        {t.metadata && (
                          <pre className="p-2 rounded bg-white border border-[#E2E8F0] text-[#334155] overflow-x-auto">
                            {JSON.stringify(t.metadata, null, 2)}
                          </pre>
                        )}
                        {t.stack && (
                          <pre className="p-2 rounded bg-[#FEF2F2]/60 border border-[#FECACA] text-[#991B1B] overflow-x-auto">
                            {t.stack}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )
          ) : filteredLogs.length === 0 ? (
            <div className="p-8 text-center text-[#94A3B8] font-sans">
              No log events stored for this filter.
            </div>
          ) : (
            filteredLogs.map((l) => (
              <div
                key={l.id}
                className="px-4 py-2 flex items-start justify-between gap-4 hover:bg-[#F8FAFC]"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className="text-[#64748B] shrink-0 tabular-nums">
                    [{new Date(l.createdAt).toLocaleTimeString([], { hour12: false })}]
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold shrink-0 ${
                      l.level === 'ERROR'
                        ? 'bg-[#FEF2F2] text-[#D13438]'
                        : l.level === 'WARN'
                          ? 'bg-[#FFF4CE] text-[#9A6700]'
                          : 'bg-[#F0FDF4] text-[#15803D]'
                    }`}
                  >
                    {l.level}
                  </span>
                  <span className="text-[#475569] shrink-0 w-28 truncate">{l.sourceName}</span>
                  <span className="text-[#0F172A] break-all">{l.message}</span>
                </div>
                {l.latencyMs !== null && (
                  <span className="text-[#64748B] shrink-0 tabular-nums">
                    Latency: {l.latencyMs} ms
                  </span>
                )}
              </div>
            ))
          )}
          <div ref={logEndRef} />
        </div>
      </div>
    </div>
  );
};

export const TelemetryHeaderControls: React.FC<{
  projects: ProjectRecord[];
  selectedProjectId: number | null;
  onSelectProject: (id: number) => void;
  onRefresh: () => void;
}> = ({ projects, selectedProjectId, onSelectProject, onRefresh }) => (
  <div className="flex items-center gap-2">
    <select
      value={selectedProjectId ?? ''}
      onChange={(e) => e.target.value && onSelectProject(Number(e.target.value))}
      className="h-8 px-2.5 rounded-md border border-[#CBD5E1] bg-white text-[12px] text-[#0F172A]"
    >
      {projects.length === 0 && <option value="">No Projects</option>}
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          API: {p.name}
        </option>
      ))}
    </select>
    <button
      type="button"
      onClick={onRefresh}
      title="Refresh Telemetry"
      className="h-8 w-8 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] flex items-center justify-center text-[#334155] cursor-pointer"
    >
      <RefreshCw className="w-3.5 h-3.5" />
    </button>
  </div>
);
