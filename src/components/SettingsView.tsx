import React from 'react';
import { Activity, CheckCircle2, Database, HardDrive, Lock, Radio, Usb } from 'lucide-react';
import type { SystemStatusInfo } from '../types/foresense';

interface SettingsViewProps {
  systemStatus: SystemStatusInfo | null;
  onRefresh: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ systemStatus, onRefresh }) => {
  const webSerialSupported = typeof navigator !== 'undefined' && 'serial' in navigator;

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5">
      <div className="max-w-4xl space-y-4">
        <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-5 flex items-center justify-between">
          <div>
            <h2 className="text-[16px] font-semibold text-[#0F172A]">
              Infrastructure & Runtime Diagnostics
            </h2>
            <p className="text-[12.5px] text-[#64748B] mt-0.5">
              Zero browser storage policy enforced. All pipelines, credentials, and artifacts persist exclusively on the server.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="h-8 px-3.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium cursor-pointer"
          >
            Refresh Status
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[13.5px] font-semibold text-[#0F172A]">
                <Database className="w-4 h-4 text-[#15803D]" />
                Relational Database (Drizzle ORM)
              </span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#E6F4EA] text-[#107C41] flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" />
                Active
              </span>
            </div>
            <div className="font-mono text-[12px] text-[#334155]">
              {systemStatus?.databaseEngine || 'Checking...'}
            </div>
            <div className="text-[11.5px] text-[#64748B]">
              Configure <code className="font-mono">PGHOST</code>, <code className="font-mono">PGPORT</code>, <code className="font-mono">PGUSER</code>, <code className="font-mono">PGPASSWORD</code>, and <code className="font-mono">PGDATABASE</code> in <code className="font-mono">.env</code> or run <code className="font-mono">docker compose up -d</code> to attach external PostgreSQL 16.
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[13.5px] font-semibold text-[#0F172A]">
                <HardDrive className="w-4 h-4 text-[#15803D]" />
                Binary & Artifact Storage (RustFS S3)
              </span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#E6F4EA] text-[#107C41] flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" />
                Ready
              </span>
            </div>
            <div className="font-mono text-[12px] text-[#334155]">
              {systemStatus?.objectStorageEngine || 'Checking...'} ({systemStatus?.rustfsBucket})
            </div>
            <div className="text-[11.5px] text-[#64748B]">
              Stores uploaded CSV datasets, trained weight snapshots, and compiled ESP32 C++ firmware archives.
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-4 space-y-2">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#0F172A]">
              <Lock className="w-4 h-4 text-[#15803D]" />
              Credential & Token Security
            </div>
            <div className="font-mono text-[12px] text-[#334155]">
              Secrets: {systemStatus?.encryptionAlgorithm || 'AES-256-GCM'} | Tokens: SHA-256
            </div>
            <div className="text-[11.5px] text-[#64748B]">
              Data source passwords are encrypted at rest; API Bearer tokens are one-way SHA-256 hashed.
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-4 space-y-2">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#0F172A]">
              <Radio className="w-4 h-4 text-[#15803D]" />
              Realtime Telemetry & Web Serial
            </div>
            <div className="font-mono text-[12px] text-[#334155] tabular-nums">
              WS Clients: {systemStatus?.activeWsClients ?? 0} | Active Streams:{' '}
              {systemStatus?.activeMqttStreams ?? 0}
            </div>
            <div className="text-[11.5px] text-[#64748B] flex items-center gap-1.5">
              <Usb className="w-3.5 h-3.5" />
              Browser Web Serial API: {webSerialSupported ? 'Supported' : 'Requires Chromium HTTPS'}
            </div>
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-[13.5px] font-semibold text-[#0F172A]">
              <Activity className="w-4 h-4 text-[#15803D]" />
              Process Metrics &amp; Trace Telemetry
            </span>
            <span className="text-[11px] font-mono text-[#64748B]">
              Correlated via X-Request-Id &amp; .foresense/traces.jsonl
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3 pt-1">
            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-3 py-2">
              <div className="text-[10.5px] text-[#64748B]">Uptime</div>
              <div className="font-mono text-[14px] font-semibold text-[#0F172A] tabular-nums">
                {systemStatus?.uptimeSeconds ?? 0}s
              </div>
            </div>
            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-3 py-2">
              <div className="text-[10.5px] text-[#64748B]">Process RSS</div>
              <div className="font-mono text-[14px] font-semibold text-[#0F172A] tabular-nums">
                {systemStatus?.memoryRssMb ?? 0} MB
              </div>
            </div>
            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-3 py-2">
              <div className="text-[10.5px] text-[#64748B]">Heap Used</div>
              <div className="font-mono text-[14px] font-semibold text-[#0F172A] tabular-nums">
                {systemStatus?.heapUsedMb ?? 0} MB
              </div>
            </div>
            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-3 py-2">
              <div className="text-[10.5px] text-[#64748B]">API p95</div>
              <div className="font-mono text-[14px] font-semibold text-[#0F172A] tabular-nums">
                {systemStatus?.p95ApiMs ?? 0} ms
              </div>
            </div>
            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-3 py-2">
              <div className="text-[10.5px] text-[#64748B]">Trace Errors</div>
              <div className="font-mono text-[14px] font-semibold text-[#D13438] tabular-nums">
                {systemStatus?.errorCount ?? 0}
              </div>
            </div>
            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-3 py-2">
              <div className="text-[10.5px] text-[#64748B]">Trace Warnings</div>
              <div className="font-mono text-[14px] font-semibold text-[#9A6700] tabular-nums">
                {systemStatus?.warnCount ?? 0}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
