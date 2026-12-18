import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Cpu,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FolderOpen,
  Link2,
  Pencil,
  Plus,
  Radio,
  Search,
  Trash2,
  Usb,
  AlertCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  DataSourceRecord,
  PayloadParserType,
  ProjectRecord,
  ProtocolType,
} from '../types/foresense';

interface DataSourcesViewProps {
  dataSources: DataSourceRecord[];
  projects: ProjectRecord[];
  searchQuery: string;
  onRefresh: () => Promise<void>;
  createModeTrigger: number;
}

const PROTOCOL_FILTERS: Array<{ key: string; label: string }> = [
  { key: 'All', label: 'All' },
  { key: 'MQTT Broker', label: 'MQTT Broker' },
  { key: 'Modbus RTU/TCP', label: 'Modbus RTU/TCP' },
  { key: 'HTTP Webhook', label: 'HTTP Webhook' },
  { key: 'Web Serial', label: 'Web Serial' },
  { key: 'File / Dataset', label: 'File / Dataset' },
];

const ProtocolBadgeIcon: React.FC<{ protocol: ProtocolType }> = ({ protocol }) => {
  switch (protocol) {
    case 'MQTT Broker':
      return (
        <div className="w-8 h-8 rounded-lg bg-[#6D28D9] text-white flex items-center justify-center shrink-0">
          <Radio className="w-4 h-4" />
        </div>
      );
    case 'Modbus RTU/TCP':
      return (
        <div className="w-8 h-8 rounded-lg bg-[#15803D] text-white flex items-center justify-center shrink-0">
          <Cpu className="w-4 h-4" />
        </div>
      );
    case 'HTTP Webhook':
      return (
        <div className="w-8 h-8 rounded-lg bg-[#0D9488] text-white flex items-center justify-center shrink-0">
          <Cloud className="w-4 h-4" />
        </div>
      );
    case 'Web Serial':
      return (
        <div className="w-8 h-8 rounded-lg bg-[#D97706] text-white flex items-center justify-center shrink-0">
          <Usb className="w-4 h-4" />
        </div>
      );
    case 'File / Dataset':
      return (
        <div className="w-8 h-8 rounded-lg bg-[#475569] text-white flex items-center justify-center shrink-0">
          <FileSpreadsheet className="w-4 h-4" />
        </div>
      );
  }
};

export const DataSourcesView: React.FC<DataSourcesViewProps> = ({
  dataSources,
  projects,
  searchQuery,
  onRefresh,
  createModeTrigger,
}) => {
  const [filterProtocol, setFilterProtocol] = useState<string>('All');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  // Inspector form fields
  const [name, setName] = useState('');
  const [protocolType, setProtocolType] = useState<ProtocolType>('MQTT Broker');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [clientId, setClientId] = useState('');
  const [username, setUsername] = useState('');
  const [secret, setSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [channelColumns, setChannelColumns] = useState('timestamp, value');
  const [payloadParser, setPayloadParser] = useState<PayloadParserType>(
    'JSON Formatted (Sensor Payload)',
  );

  const [testBanner, setTestBanner] = useState<{
    ok: boolean;
    message: string;
    latencyMs?: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTargetId, setUploadTargetId] = useState<number | null>(null);
  const [targetProjectSlug, setTargetProjectSlug] = useState<string>('');
  const [serialStreamingId, setSerialStreamingId] = useState<number | null>(null);
  const serialCancelRef = useRef(false);

  useEffect(() => {
    if (!targetProjectSlug && projects.length > 0) {
      setTargetProjectSlug(projects[0].slug);
    }
  }, [projects, targetProjectSlug]);

  const selectedSource = useMemo(
    () => dataSources.find((d) => d.id === selectedId) || null,
    [dataSources, selectedId],
  );

  useEffect(() => {
    if (createModeTrigger > 0) {
      setIsCreating(true);
      setSelectedId(null);
      setName('');
      setProtocolType('MQTT Broker');
      setEndpointUrl('mqtt://broker.example.org:1883 | sensors/temperature');
      setClientId('forecastics_subscriber');
      setUsername('');
      setSecret('');
      setChannelColumns('timestamp, temperature_c');
      setPayloadParser('JSON Formatted (Sensor Payload)');
      setTestBanner(null);
    }
  }, [createModeTrigger]);

  useEffect(() => {
    if (!selectedId && !isCreating && dataSources.length > 0) {
      setSelectedId(dataSources[0].id);
    }
  }, [dataSources, selectedId, isCreating]);

  useEffect(() => {
    if (selectedSource && !isCreating) {
      setName(selectedSource.name);
      setProtocolType(selectedSource.protocolType);
      setEndpointUrl(selectedSource.endpointUrl);
      setClientId(selectedSource.clientId);
      setUsername(selectedSource.usernameMasked);
      setSecret('');
      setChannelColumns(selectedSource.channelColumns);
      setPayloadParser(selectedSource.payloadParser);
      setTestBanner(null);
    }
  }, [selectedSource, isCreating]);

  const filteredSources = useMemo(() => {
    return dataSources.filter((ds) => {
      const matchesProto = filterProtocol === 'All' || ds.protocolType === filterProtocol;
      const matchesSearch =
        !searchQuery.trim() ||
        ds.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        ds.endpointUrl.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesProto && matchesSearch;
    });
  }, [dataSources, filterProtocol, searchQuery]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setTestBanner(null);
    try {
      if (isCreating || !selectedSource) {
        const res = await api.createDataSource({
          name: name.trim(),
          protocolType,
          endpointUrl: endpointUrl.trim(),
          clientId: clientId.trim(),
          username: username.trim(),
          secret,
          channelColumns: channelColumns.trim(),
          payloadParser,
        });
        setIsCreating(false);
        setSelectedId(res.dataSource.id);
      } else {
        await api.updateDataSource(selectedSource.id, {
          name: name.trim(),
          protocolType,
          endpointUrl: endpointUrl.trim(),
          clientId: clientId.trim(),
          username: username.trim(),
          ...(secret ? { secret } : {}),
          channelColumns: channelColumns.trim(),
          payloadParser,
        });
      }
      setSecret('');
      await onRefresh();
      setTestBanner({ ok: true, message: 'Credentials encrypted (AES-256-GCM) and saved.' });
    } catch (err) {
      setTestBanner({ ok: false, message: err instanceof Error ? err.message : 'Save failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async (id: number) => {
    setBusy(true);
    setTestBanner(null);
    try {
      const res = await api.testDataSource(id);
      await onRefresh();
      setTestBanner({
        ok: res.result.ok,
        latencyMs: res.result.latencyMs,
        message: res.result.message,
      });
    } catch (err) {
      setTestBanner({ ok: false, message: err instanceof Error ? err.message : 'Test failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleCsvChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = uploadTargetId ?? selectedSource?.id;
    e.target.value = '';
    if (!file || !targetId) return;
    setBusy(true);
    try {
      const res = await api.uploadCsvToSource(targetId, file);
      await onRefresh();
      setSelectedId(targetId);
      setTestBanner({
        ok: true,
        message: `Stored ${res.rowCount} rows (${res.selectedColumn}) in ${res.storageEngine === 'rustfs' ? 'RustFS S3' : 'Object Store'}`,
      });
    } catch (err) {
      setTestBanner({ ok: false, message: err instanceof Error ? err.message : 'Upload failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    await api.deleteDataSource(id);
    if (selectedId === id) setSelectedId(null);
    await onRefresh();
  };

  const handleStreamWebSerial = async (ds: DataSourceRecord) => {
    const slug = targetProjectSlug || projects[0]?.slug;
    if (!slug) {
      setTestBanner({
        ok: false,
        message: 'Create a project first so serial samples can be routed to its pipeline.',
      });
      return;
    }
    const nav = navigator as Navigator & { serial?: { requestPort: () => Promise<any> } };
    if (!nav.serial) {
      setTestBanner({
        ok: false,
        message: 'Web Serial API requires Chromium over HTTPS or localhost.',
      });
      return;
    }
    const baudMatch = ds.endpointUrl.match(/\b(9600|19200|38400|57600|115200|230400|460800|921600)\b/);
    const baudRate = baudMatch ? Number(baudMatch[1]) : 921600;
    serialCancelRef.current = false;
    setSerialStreamingId(ds.id);
    setTestBanner(null);
    let port: any = null;
    try {
      port = await nav.serial.requestPort();
      await port.open({ baudRate });
      if (!port.readable) {
        throw new Error('Selected serial port has no readable stream');
      }
      setTestBanner({
        ok: true,
        message: `Streaming UART (${baudRate} baud) into project '${slug}'...`,
      });
      const decoder = new TextDecoderStream();
      const pipeClosed = port.readable.pipeTo(decoder.writable).catch(() => undefined);
      const reader = decoder.readable.getReader();
      const batch: number[] = [];
      let totalIngested = 0;
      let reads = 0;
      while (!serialCancelRef.current && reads < 60) {
        const { value, done } = await reader.read();
        if (done) break;
        const nums = String(value)
          .split(/[\s,;]+/)
          .map(Number)
          .filter((n) => Number.isFinite(n));
        batch.push(...nums);
        reads++;
        if (batch.length >= 8) {
          const chunk = batch.splice(0, batch.length);
          await api.ingestSamples(slug, chunk, ds.name);
          totalIngested += chunk.length;
        }
      }
      if (batch.length > 0) {
        await api.ingestSamples(slug, batch, ds.name);
        totalIngested += batch.length;
      }
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
      await pipeClosed;
      await port.close().catch(() => undefined);
      setTestBanner({
        ok: true,
        message: `Web Serial closed cleanly (${totalIngested} samples ingested into ${slug}).`,
      });
    } catch (err) {
      if (port) {
        await port.close().catch(() => undefined);
      }
      setTestBanner({
        ok: false,
        message: err instanceof Error ? err.message : 'Web Serial stream canceled',
      });
    } finally {
      setSerialStreamingId(null);
    }
  };

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden">
      <input
        ref={csvInputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(e) => void handleCsvChosen(e)}
      />

      {/* Left 2-Column Grid Area */}
      <div className="flex-1 min-w-0 overflow-y-auto px-6 py-5 space-y-4">
        {/* Filter Pills */}
        <div className="flex flex-wrap items-center gap-2">
          {PROTOCOL_FILTERS.map((f) => {
            const count =
              f.key === 'All'
                ? dataSources.length
                : dataSources.filter((d) => d.protocolType === f.key).length;
            const active = filterProtocol === f.key;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilterProtocol(f.key)}
                className={`px-3.5 py-1.5 rounded-full text-[12px] font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#15803D] text-white border-[#15803D]'
                    : 'bg-white text-[#334155] border-[#E2E8F0] hover:bg-[#F8FAFC]'
                }`}
              >
                {f.label} ({count})
              </button>
            );
          })}
        </div>

        {/* Cards Grid or Empty State */}
        {filteredSources.length === 0 ? (
          <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-10 text-center mt-4">
            <h3 className="text-[15px] font-semibold text-[#0F172A]">
              No Data Sources Configured
            </h3>
            <p className="text-[13px] text-[#64748B] mt-1 max-w-md mx-auto">
              Add an MQTT Broker, Modbus TCP device, HTTP Webhook, Web Serial UART port, or CSV Dataset in RustFS to stream real signal data.
            </p>
            <button
              type="button"
              onClick={() => {
                setIsCreating(true);
                setSelectedId(null);
              }}
              className="mt-4 h-8 px-4 rounded-md bg-[#15803D] text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              New Connection
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {filteredSources.map((ds) => {
              const isSelected = !isCreating && selectedId === ds.id;
              const isLive = ds.status === 'Ready' || ds.status === 'Streaming';
              return (
                <div
                  key={ds.id}
                  onClick={() => {
                    setIsCreating(false);
                    setSelectedId(ds.id);
                  }}
                  className={`bg-white rounded-[10px] p-4 border transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[#16A34A] ring-1 ring-[#16A34A]'
                      : 'border-[#E2E8F0] hover:border-[#CBD5E1]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ProtocolBadgeIcon protocol={ds.protocolType} />
                      <span className="text-[14px] font-semibold text-[#0F172A] truncate">
                        {ds.name}
                      </span>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap shrink-0 ${
                        isLive
                          ? 'bg-[#E6F4EA] text-[#107C41]'
                          : 'bg-[#F1F5F9] text-[#64748B]'
                      }`}
                    >
                      ● {ds.status}
                    </span>
                  </div>

                  <div className="mt-2.5 font-mono text-[11.5px] text-[#475569] truncate">
                    {ds.endpointUrl || 'Unconfigured endpoint'}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 mt-3">
                    <span className="px-2 py-0.5 rounded bg-[#F1F5F9] text-[#475569] text-[11px] font-medium">
                      {ds.protocolType}
                    </span>
                    {ds.lastLatencyMs !== null && (
                      <span className="px-2 py-0.5 rounded bg-[#F0FDF4] text-[#15803D] text-[11px] font-mono tabular-nums">
                        {ds.lastLatencyMs} ms
                      </span>
                    )}
                    {ds.rowCount !== null && ds.rowCount !== undefined && (
                      <span className="px-2 py-0.5 rounded bg-[#E6F4EA] text-[#107C41] text-[11px] font-mono tabular-nums">
                        {ds.rowCount} rows
                      </span>
                    )}
                  </div>

                  <div
                    className="flex items-center justify-end gap-2 mt-3 pt-2.5 border-t border-[#F1F5F9]"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {ds.protocolType === 'File / Dataset' ? (
                      <button
                        type="button"
                        onClick={() => {
                          setUploadTargetId(ds.id);
                          csvInputRef.current?.click();
                        }}
                        className="h-7 px-2.5 rounded border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[11.5px] font-medium text-[#334155] flex items-center gap-1.5 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Load CSV
                      </button>
                    ) : ds.protocolType === 'Web Serial' ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (serialStreamingId === ds.id) {
                            serialCancelRef.current = true;
                          } else {
                            void handleStreamWebSerial(ds);
                          }
                        }}
                        className={`h-7 px-2.5 rounded border text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer ${
                          serialStreamingId === ds.id
                            ? 'border-[#FECACA] bg-[#FEF2F2] text-[#D13438]'
                            : 'border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#334155]'
                        }`}
                      >
                        <Usb className="w-3.5 h-3.5" />
                        {serialStreamingId === ds.id ? 'Stop UART' : 'Connect Serial'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleTest(ds.id)}
                        className="h-7 px-2.5 rounded border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[11.5px] font-medium text-[#334155] flex items-center gap-1.5 cursor-pointer"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        Test Link
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setIsCreating(false);
                        setSelectedId(ds.id);
                      }}
                      className="h-7 px-2.5 rounded border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[11.5px] font-medium text-[#334155] flex items-center gap-1.5 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Right Sidebar: Connection Inspector & Credentials (360px) */}
      <aside className="w-[360px] shrink-0 bg-white border-l border-[#E2E8F0] flex flex-col min-h-0 overflow-y-auto p-4">
        <div className="flex items-start justify-between gap-2 pb-3 border-b border-[#E2E8F0]">
          <div>
            <h2 className="text-[14px] font-semibold text-[#0F172A]">
              Connection Inspector & Credentials
            </h2>
            <div className="flex items-center gap-2 mt-0.5 text-[11.5px] text-[#64748B]">
              <span>
                {isCreating
                  ? 'New Connection'
                  : selectedSource
                    ? `${selectedSource.name} (${selectedSource.protocolType})`
                    : 'Select or create connection'}
              </span>
              {selectedSource && !isCreating && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium ${
                    selectedSource.status === 'Ready' || selectedSource.status === 'Streaming'
                      ? 'bg-[#E6F4EA] text-[#107C41]'
                      : 'bg-[#F1F5F9] text-[#64748B]'
                  }`}
                >
                  ● {selectedSource.status}
                </span>
              )}
            </div>
          </div>
          {selectedSource && !isCreating && (
            <button
              type="button"
              onClick={() => void handleDelete(selectedSource.id)}
              title="Delete Connection"
              className="p-1.5 rounded border border-[#FECACA] text-[#D13438] hover:bg-[#FEF2F2] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <form onSubmit={handleSave} className="space-y-3 pt-3.5 flex-1">
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334155]">Connection Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., City_Weather_Station_MQTT"
              className="w-full h-8 px-2.5 rounded-md border border-[#CBD5E1] text-[12.5px] focus:outline-none focus:border-[#16A34A]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334155]">Protocol Type</label>
            <select
              value={protocolType}
              onChange={(e) => setProtocolType(e.target.value as ProtocolType)}
              className="w-full h-8 px-2.5 rounded-md border border-[#CBD5E1] text-[12.5px] bg-white focus:outline-none focus:border-[#16A34A]"
            >
              <option value="MQTT Broker">MQTT Broker</option>
              <option value="Modbus RTU/TCP">Modbus RTU/TCP</option>
              <option value="HTTP Webhook">HTTP Webhook</option>
              <option value="Web Serial">Web Serial</option>
              <option value="File / Dataset">File / Dataset</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334155]">
              {protocolType === 'MQTT Broker'
                ? 'MQTT Broker URL | Topic'
                : protocolType === 'Modbus RTU/TCP'
                  ? 'Host:Port | Unit ID | Register'
                  : 'Endpoint / Resource Path'}
            </label>
            <input
              type="text"
              value={endpointUrl}
              onChange={(e) => setEndpointUrl(e.target.value)}
              placeholder={
                protocolType === 'MQTT Broker'
                  ? 'mqtt://test.mosquitto.org:1883 | weather/station/temperature'
                  : protocolType === 'Modbus RTU/TCP'
                    ? '192.168.10.45:502 | Unit ID: 1 | 0x4001'
                    : '/api/v1/ingest/my-project'
              }
              className="w-full h-8 px-2.5 rounded-md border border-[#CBD5E1] font-mono text-[11.5px] focus:outline-none focus:border-[#16A34A]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334155]">Client ID</label>
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="weather_forecast_stream_subscriber"
              className="w-full h-8 px-2.5 rounded-md border border-[#CBD5E1] font-mono text-[11.5px] focus:outline-none focus:border-[#16A34A]"
            />
          </div>

          <div className="space-y-1">
            <div className="text-[12px] font-medium text-[#334155]">Encrypted Credentials</div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="text-[10.5px] text-[#64748B] mb-0.5">Username</div>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="operator"
                  className="w-full h-8 px-2.5 rounded-md border border-[#CBD5E1] font-mono text-[11.5px]"
                />
              </div>
              <div>
                <div className="text-[10.5px] text-[#64748B] mb-0.5">
                  Password / Secret (AES-256)
                </div>
                <div className="relative">
                  <input
                    type={showSecret ? 'text' : 'password'}
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder={selectedSource?.hasSecret ? '********' : 'secret'}
                    className="w-full h-8 pl-2.5 pr-7 rounded-md border border-[#CBD5E1] font-mono text-[11.5px]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((s) => !s)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] cursor-pointer"
                  >
                    {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334155]">Channel Columns</label>
            <input
              type="text"
              value={channelColumns}
              onChange={(e) => setChannelColumns(e.target.value)}
              placeholder="cols: timestamp, temperature_c, humidity"
              className="w-full h-8 px-2.5 rounded-md border border-[#CBD5E1] font-mono text-[11.5px]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334155]">Payload Parser</label>
            <select
              value={payloadParser}
              onChange={(e) => setPayloadParser(e.target.value as PayloadParserType)}
              className="w-full h-8 px-2.5 rounded-md border border-[#CBD5E1] text-[12px] bg-white"
            >
              <option value="JSON Formatted (Sensor Payload)">JSON Formatted (Sensor Payload)</option>
              <option value="CSV Delimited (Timestamp, Values)">
                CSV Delimited (Timestamp, Values)
              </option>
              <option value="Raw Float32 Binary">Raw Float32 Binary</option>
            </select>
          </div>

          {protocolType === 'File / Dataset' && selectedSource && !isCreating && (
            <button
              type="button"
              onClick={() => {
                setUploadTargetId(selectedSource.id);
                csvInputRef.current?.click();
              }}
              className="w-full h-8 rounded-md border border-[#16A34A] bg-[#F0FDF4] text-[#15803D] text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Upload .csv Dataset to RustFS
            </button>
          )}

          {protocolType === 'Web Serial' && selectedSource && !isCreating && (
            <div className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 space-y-2">
              <div className="text-[11px] font-medium text-[#334155]">
                Target Pipeline for UART Stream
              </div>
              <select
                value={targetProjectSlug}
                onChange={(e) => setTargetProjectSlug(e.target.value)}
                className="w-full h-7 px-2 rounded border border-[#CBD5E1] bg-white text-[11.5px]"
              >
                {projects.length === 0 && <option value="">No project available</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.slug}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  if (serialStreamingId === selectedSource.id) {
                    serialCancelRef.current = true;
                  } else {
                    void handleStreamWebSerial(selectedSource);
                  }
                }}
                className={`w-full h-8 rounded-md border text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
                  serialStreamingId === selectedSource.id
                    ? 'border-[#FECACA] bg-[#FEF2F2] text-[#D13438]'
                    : 'border-[#16A34A] bg-[#F0FDF4] text-[#15803D]'
                }`}
              >
                <Usb className="w-3.5 h-3.5" />
                {serialStreamingId === selectedSource.id
                  ? 'Stop UART Stream'
                  : 'Connect Browser Web Serial'}
              </button>
            </div>
          )}

          {protocolType === 'HTTP Webhook' && (
            <div className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 space-y-1 text-[11px] text-[#475569]">
              <div className="font-semibold text-[#0F172A]">HTTP Poller or Inbound Webhook</div>
              <div>
                Use an <code className="font-mono">https://</code> JSON URL to poll live arrays automatically, or POST telemetry to:
              </div>
              <code className="block font-mono text-[10.5px] bg-white border border-[#E2E8F0] rounded px-2 py-1 text-[#15803D] break-all">
                {`${window.location.origin}/api/v1/ingest/${targetProjectSlug || '<project-slug>'}`}
              </code>
            </div>
          )}

          {testBanner && (
            <div
              className={`p-2.5 rounded-md border text-[12px] flex items-start gap-2 ${
                testBanner.ok
                  ? 'bg-[#E6F4EA] border-[#B7E1C4] text-[#107C41]'
                  : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
              }`}
            >
              {testBanner.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div>
                <div>{testBanner.message}</div>
                {testBanner.latencyMs !== undefined && testBanner.ok && (
                  <div className="font-mono text-[11px] mt-0.5 tabular-nums">
                    Verified | Latency: {testBanner.latencyMs} ms
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            {selectedSource && !isCreating && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleTest(selectedSource.id)}
                className="h-8 px-3 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0F172A] cursor-pointer"
              >
                Test Connection
              </button>
            )}
            <button
              type="submit"
              disabled={busy}
              className="h-8 px-3.5 rounded-md bg-[#15803D] hover:bg-[#166534] text-white text-[12px] font-medium cursor-pointer"
            >
              {busy ? 'Saving...' : isCreating ? 'Create Connection' : 'Save Credentials'}
            </button>
          </div>
        </form>
      </aside>
    </div>
  );
};

export const DataSourcesHeaderControls: React.FC<{
  searchQuery: string;
  onSearchChange: (v: string) => void;
  onNewConnection: () => void;
}> = ({ searchQuery, onSearchChange, onNewConnection }) => (
  <div className="flex items-center gap-2">
    <div className="relative hidden md:block">
      <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="text"
        value={searchQuery}
        onChange={(e) => onSearchChange(e.target.value)}
        placeholder="Search connections..."
        className="h-8 pl-8 pr-3 w-52 rounded-md border border-[#CBD5E1] bg-white text-[12px] text-[#0F172A] placeholder-[#94A3B8] focus:outline-none focus:border-[#16A34A]"
      />
    </div>
    <button
      type="button"
      onClick={onNewConnection}
      className="h-8 px-3 rounded-md bg-[#15803D] hover:bg-[#166534] text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
    >
      <Plus className="w-3.5 h-3.5" />
      New Connection
    </button>
  </div>
);
