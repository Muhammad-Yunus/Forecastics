import React, { useEffect, useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
} from '@fluentui/react-components';
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileJson,
  Play,
  RefreshCw,
  Usb,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  DeploymentRecord,
  DspWindowingMode,
  ModelRecord,
  ProjectRecord,
  QuantizationMode,
  TargetMcu,
} from '../types/foresense';

interface DeploymentViewProps {
  project: ProjectRecord | null;
  onRefreshProjects: () => Promise<void>;
}

export const DeploymentView: React.FC<DeploymentViewProps> = ({
  project,
  onRefreshProjects,
}) => {
  const [deployment, setDeployment] = useState<DeploymentRecord | null>(null);
  const [model, setModel] = useState<ModelRecord | null>(null);
  const [footprint, setFootprint] = useState<{
    flashUsedKb: number;
    flashTotalKb: number;
    flashPct: number;
    sramUsedKb: number;
    sramTotalKb: number;
    sramPct: number;
    estimatedLatencyMs: number;
    accelerationLabel: string;
  } | null>(null);
  const [p95Latency, setP95Latency] = useState(0);
  const [loggedEventsCount, setLoggedEventsCount] = useState(0);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [testPayloadJson, setTestPayloadJson] = useState<string>('');
  const [testSeriesInput, setTestSeriesInput] = useState('');
  const [testError, setTestError] = useState('');
  const [busy, setBusy] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [serialStatus, setSerialStatus] = useState('Ready');

  const loadDeployment = async () => {
    if (!project) return;
    const res = await api.getDeployment(project.id);
    setDeployment(res.deployment);
    setModel(res.model);
    setFootprint(res.footprint);
    setP95Latency(res.p95Latency);
    setLoggedEventsCount(res.loggedEventsCount);
  };

  useEffect(() => {
    setRevealedToken(null);
    setTestPayloadJson('');
    setTestError('');
    void loadDeployment();
  }, [project?.id]);

  if (!project || !deployment) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-[13px] text-[#64748B]">
        {project ? 'Loading deployment configuration...' : 'Select a project to configure API & Edge Firmware deployment.'}
      </div>
    );
  }

  const endpointUrl = `${window.location.origin}/api/v1/predict/${project.slug}`;

  const patchDep = async (patch: Partial<DeploymentRecord>) => {
    const res = await api.updateDeployment(project.id, patch);
    setDeployment(res.deployment);
    setFootprint(res.footprint);
    await onRefreshProjects();
  };

  const handleRotateToken = async () => {
    const res = await api.rotateApiToken(project.id);
    setDeployment(res.deployment);
    setRevealedToken(res.rawToken);
  };

  const handleTestInference = async () => {
    setBusy(true);
    setTestError('');
    try {
      const parsedNums = testSeriesInput
        .split(/[\s,;]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));
      const res = await api.testInference(
        project.slug,
        parsedNums.length >= 2 ? parsedNums : undefined,
      );
      setTestPayloadJson(JSON.stringify(res, null, 2));
      await loadDeployment();
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Test inference failed');
    } finally {
      setBusy(false);
    }
  };

  const handleExportManifest = async () => {
    const res = await fetch(`/api/projects/${project.id}/firmware/manifest`);
    const data = await res.json();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.slug}-firmware-manifest.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFlashWebSerial = async () => {
    const nav = navigator as Navigator & { serial?: { requestPort: () => Promise<any> } };
    if (!nav.serial) {
      setSerialStatus('Web Serial requires Chromium over HTTPS/localhost');
      return;
    }
    try {
      setSerialStatus('Selecting COM/USB port...');
      const port = await nav.serial.requestPort();
      await port.open({ baudRate: 921600 });
      setSerialStatus('Connected — transferring firmware manifest...');
      const manifestRes = await fetch(`/api/projects/${project.id}/firmware/manifest`);
      const manifestText = await manifestRes.text();
      const writer = port.writable?.getWriter();
      if (!writer) {
        throw new Error('Serial port is not writable');
      }
      await writer.write(new TextEncoder().encode(`FORECASTICS_MANIFEST:${manifestText}\n`));
      writer.releaseLock();
      await port.close();
      setSerialStatus('Manifest synced over Serial (921600 baud)');
    } catch (err) {
      setSerialStatus(err instanceof Error ? err.message : 'Web Serial canceled');
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
        {/* LEFT CARD: Deploy as Real-Time API Service */}
        <section className="bg-white border border-[#E2E8F0] rounded-[10px] p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div>
              <h2 className="text-[16px] font-semibold text-[#0F172A]">
                Deploy as Real-Time API Service
              </h2>
              <p className="text-[12.5px] text-[#64748B] mt-0.5">
                Authenticated real-time DSP & forecasting inference microservice
              </p>
            </div>

            {/* Segmented Toggle */}
            <div className="grid grid-cols-2 p-1 bg-[#F1F5F9] rounded-lg border border-[#E2E8F0]">
              {(['HTTP REST Endpoint', 'MQTT Worker'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => void patchDep({ deployMode: mode })}
                  className={`py-1.5 rounded-md text-[12.5px] font-medium transition-colors cursor-pointer ${
                    deployment.deployMode === mode
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>

            {/* Endpoint URL */}
            <div className="space-y-1">
              <label className="text-[12px] font-medium text-[#334155]">Endpoint URL (POST)</label>
              <div className="flex items-center gap-1.5">
                <input
                  readOnly
                  value={endpointUrl}
                  className="flex-1 h-9 px-3 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] font-mono text-[12px] text-[#0F172A]"
                />
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(endpointUrl);
                    setCopiedUrl(true);
                    setTimeout(() => setCopiedUrl(false), 1500);
                  }}
                  className="h-9 px-2.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#334155] cursor-pointer"
                  title="Copy Endpoint URL"
                >
                  {copiedUrl ? <Check className="w-4 h-4 text-[#107C41]" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* API Authentication Token */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[12px] font-medium text-[#334155]">
                  API Authentication Token (SHA-256 Hashed)
                </label>
                <button
                  type="button"
                  onClick={() => void handleRotateToken()}
                  className="text-[12px] font-medium text-[#15803D] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  Rotate API Token
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  readOnly
                  value={
                    revealedToken
                      ? revealedToken
                      : deployment.tokenPrefix
                        ? `${deployment.tokenPrefix}••••••••••••••••••••••••`
                        : 'No token issued yet — click Rotate API Token'
                  }
                  className="flex-1 h-9 px-3 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] font-mono text-[12px] text-[#0F172A]"
                />
                {revealedToken && (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(revealedToken);
                      setCopiedToken(true);
                      setTimeout(() => setCopiedToken(false), 1500);
                    }}
                    className="h-9 px-2.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] cursor-pointer"
                  >
                    {copiedToken ? <Check className="w-4 h-4 text-[#107C41]" /> : <Copy className="w-4 h-4" />}
                  </button>
                )}
              </div>
              <div className="text-[11px] text-[#64748B]">
                {revealedToken
                  ? 'Copy this Bearer token now — only its SHA-256 hash is stored on the server.'
                  : 'Click "Rotate API Token" to issue a fresh Bearer token for external cURL calls.'}
              </div>
            </div>

            {/* MQTT Broker Topic Routing */}
            <div className="space-y-2">
              <div className="text-[12px] font-medium text-[#334155]">
                MQTT Broker Topic Routing
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[12px] text-[#64748B] w-14 shrink-0">Broker:</span>
                <input
                  type="text"
                  value={deployment.mqttBroker}
                  onChange={(e) => setDeployment({ ...deployment, mqttBroker: e.target.value })}
                  onBlur={() => void patchDep({ mqttBroker: deployment.mqttBroker })}
                  placeholder="mqtt://broker.example.org:1883"
                  className="flex-1 h-8 px-2.5 rounded-md border border-[#CBD5E1] font-mono text-[12px]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11.5px] text-[#64748B] shrink-0">Input:</span>
                  <input
                    type="text"
                    value={deployment.inputTopic}
                    onChange={(e) => setDeployment({ ...deployment, inputTopic: e.target.value })}
                    onBlur={() => void patchDep({ inputTopic: deployment.inputTopic })}
                    placeholder="sensors/input"
                    className="w-full h-8 px-2 rounded-md border border-[#CBD5E1] font-mono text-[11.5px]"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11.5px] text-[#64748B] shrink-0">Output:</span>
                  <input
                    type="text"
                    value={deployment.outputTopic}
                    onChange={(e) => setDeployment({ ...deployment, outputTopic: e.target.value })}
                    onBlur={() => void patchDep({ outputTopic: deployment.outputTopic })}
                    placeholder={`forecast/${project.slug}/output`}
                    className="w-full h-8 px-2 rounded-md border border-[#CBD5E1] font-mono text-[11.5px]"
                  />
                </div>
              </div>
            </div>

            {/* Real-Time Forecast JSON Payload */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[#334155]">
                  Real-Time Forecast JSON Payload
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTestInference()}
                  className="h-7 px-2.5 rounded-md border border-[#BBF7D0] bg-[#F0FDF4] hover:bg-[#DCFCE7] text-[#15803D] text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3 h-3" />
                  {busy ? 'Running...' : 'Send Test Inference Request'}
                </button>
              </div>

              <input
                type="text"
                value={testSeriesInput}
                onChange={(e) => setTestSeriesInput(e.target.value)}
                placeholder="Optional test values (e.g. 24.1, 24.3, 24.0, 23.9, 24.2, 24.5) — uses active pipeline buffer if blank"
                className="w-full h-7 px-2.5 rounded border border-[#CBD5E1] font-mono text-[11px] bg-white"
              />

              {testError && (
                <div className="p-2 rounded bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[11.5px]">
                  {testError}
                </div>
              )}

              <pre className="bg-[#1E293B] text-[#E2E8F0] rounded-lg p-3.5 font-mono text-[11.5px] leading-relaxed overflow-x-auto max-h-[195px]">
                {testPayloadJson ||
                  `// Click "Send Test Inference Request" to execute POST /api/v1/predict/${project.slug}`}
              </pre>
            </div>
          </div>

          {/* Bottom Bar */}
          <div className="pt-3 border-t border-[#E2E8F0] space-y-2.5">
            <div className="flex items-center justify-between text-[12px]">
              <span
                className={`flex items-center gap-1.5 font-medium ${
                  deployment.apiStatus === 'Active' ? 'text-[#107C41]' : 'text-[#64748B]'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    deployment.apiStatus === 'Active' ? 'bg-[#107C41]' : 'bg-[#94A3B8]'
                  }`}
                />
                {deployment.apiStatus === 'Active' ? 'Service Active' : 'Service Stopped'}
              </span>
              <span className="text-[#64748B] font-mono tabular-nums">
                p95 Latency: {p95Latency.toFixed(1)} ms | Logged Events: {loggedEventsCount}
              </span>
            </div>

            <div className="flex items-center gap-2.5">
              {deployment.apiStatus === 'Active' ? (
                <button
                  type="button"
                  onClick={() => void patchDep({ apiStatus: 'Stopped' })}
                  className="h-9 px-4 rounded-md bg-[#D13438] hover:bg-[#B91C1C] text-white text-[12.5px] font-medium cursor-pointer"
                >
                  Stop API Service
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void patchDep({ apiStatus: 'Active' })}
                  className="h-9 px-4 rounded-md bg-[#15803D] hover:bg-[#166534] text-white text-[12.5px] font-medium cursor-pointer"
                >
                  Start API Service
                </button>
              )}
              <button
                type="button"
                onClick={() => setDocsOpen(true)}
                className="h-9 px-4 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-[12.5px] font-medium cursor-pointer"
              >
                View API Docs
              </button>
            </div>
          </div>
        </section>

        {/* RIGHT CARD: Deploy as Edge Firmware (ESP32 / ESP32-S3) */}
        <section className="bg-white border border-[#E2E8F0] rounded-[10px] p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div>
              <h2 className="text-[16px] font-semibold text-[#0F172A]">
                Deploy as Edge Firmware (ESP32 / ESP32-S3)
              </h2>
              <p className="text-[12.5px] text-[#64748B] mt-0.5">
                Compile calibrated weights & C++ DSP pipeline for microcontroller edge execution
              </p>
            </div>

            {/* Target MCU Selector */}
            <div className="space-y-2">
              <label className="text-[12px] font-medium text-[#334155]">
                Target MCU Selection
              </label>
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    {
                      id: 'ESP32' as TargetMcu,
                      sub: '(Xtensa LX6)',
                      desc: 'Standard dual-core, 240MHz',
                    },
                    {
                      id: 'ESP32-S3' as TargetMcu,
                      sub: '(Vector ESP-DSP / ESP-NN)',
                      desc: 'AI Vector Instructions, 240MHz',
                    },
                  ] as const
                ).map((mcu) => {
                  const selected = deployment.targetMcu === mcu.id;
                  return (
                    <button
                      key={mcu.id}
                      type="button"
                      onClick={() => void patchDep({ targetMcu: mcu.id })}
                      className={`p-3.5 rounded-lg border text-left transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#16A34A] bg-[#F0FDF4] ring-1 ring-[#16A34A]'
                          : 'border-[#E2E8F0] bg-white hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[14px] font-semibold text-[#0F172A]">{mcu.id}</span>
                        {selected ? (
                          <CheckCircle2 className="w-4 h-4 text-[#16A34A]" />
                        ) : (
                          <Cpu className="w-4 h-4 text-[#94A3B8]" />
                        )}
                      </div>
                      <div className="text-[11.5px] text-[#334155] mt-0.5">{mcu.sub}</div>
                      <div className="text-[11px] text-[#64748B] mt-2">{mcu.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Optimization & DSP Options */}
            <div className="border border-[#E2E8F0] rounded-lg p-3.5 space-y-3">
              <div className="text-[12px] font-semibold text-[#0F172A]">
                Optimization & DSP Options
              </div>

              <div className="grid grid-cols-[120px_1fr] items-center gap-3">
                <span className="text-[12px] text-[#475569]">Quantization:</span>
                <select
                  value={deployment.quantization}
                  onChange={(e) =>
                    void patchDep({ quantization: e.target.value as QuantizationMode })
                  }
                  className="h-8 px-2.5 rounded border border-[#CBD5E1] text-[12px] bg-white"
                >
                  <option value="INT8 Quantized (CMSIS/ESP-DSP)">
                    INT8 Quantized (CMSIS/ESP-DSP)
                  </option>
                  <option value="FP16 Half-Precision">FP16 Half-Precision</option>
                  <option value="FP32 Float">FP32 Float</option>
                </select>
              </div>

              <div className="grid grid-cols-[120px_1fr] items-center gap-3">
                <span />
                <label className="flex items-center gap-2 text-[12px] text-[#0F172A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deployment.enableFastFft}
                    onChange={(e) => void patchDep({ enableFastFft: e.target.checked })}
                    className="accent-[#15803D]"
                  />
                  Enable ESP-DSP Fast FFT (128-pt / 187-pt)
                </label>
              </div>

              <div className="grid grid-cols-[120px_1fr] items-center gap-3">
                <span className="text-[12px] text-[#475569]">DSP Windowing:</span>
                <select
                  value={deployment.windowing}
                  onChange={(e) =>
                    void patchDep({ windowing: e.target.value as DspWindowingMode })
                  }
                  className="h-8 px-2.5 rounded border border-[#CBD5E1] text-[12px] bg-white"
                >
                  <option value="Hamming">Hamming</option>
                  <option value="Hann">Hann</option>
                  <option value="Blackman">Blackman</option>
                  <option value="Rectangular">Rectangular</option>
                </select>
              </div>

              <div className="grid grid-cols-[120px_1fr] items-center gap-3">
                <span className="text-[12px] text-[#475569]">Forecast Window:</span>
                <div className="flex items-center gap-2 text-[12px]">
                  <span className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] font-mono tabular-nums">
                    {project.windowSize} {project.windowUnit}
                  </span>
                  <span className="text-[#64748B]">→</span>
                  <span className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] font-mono tabular-nums">
                    {deployment.horizonSteps} steps Horizon
                  </span>
                </div>
              </div>
            </div>

            {/* Flash & SRAM Progress */}
            {footprint ? (
              <div className="space-y-3 pt-1">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-medium text-[#334155]">Estimated Flash Memory Usage</span>
                    <span className="font-mono text-[#475569] tabular-nums">
                      {footprint.flashUsedKb} KB / {Math.round(footprint.flashTotalKb / 1024)} MB (
                      {footprint.flashPct}%)
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[#E2E8F0] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#15803D]"
                      style={{ width: `${Math.min(100, footprint.flashPct)}%` }}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-medium text-[#334155]">Estimated SRAM Memory Usage</span>
                    <span className="font-mono text-[#475569] tabular-nums">
                      {footprint.sramUsedKb} KB / {footprint.sramTotalKb} KB ({footprint.sramPct}%)
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[#E2E8F0] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#15803D]"
                      style={{ width: `${Math.min(100, footprint.sramPct)}%` }}
                    />
                  </div>
                </div>

                <div className="text-[12px] text-[#334155]">
                  <span className="font-medium">Estimated MCU Inference Latency:</span>{' '}
                  <span className="font-mono tabular-nums">{footprint.estimatedLatencyMs} ms</span> (
                  {footprint.accelerationLabel})
                </div>
              </div>
            ) : (
              <div className="text-[12px] text-[#64748B] py-2">
                Calculating MCU memory footprint...
              </div>
            )}
          </div>

          {/* Bottom Edge Actions */}
          <div className="pt-3 border-t border-[#E2E8F0] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <a
                  href={`/api/projects/${project.id}/firmware/zip`}
                  download
                  className="h-9 px-3.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-[12px] font-medium inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download C++ Library .zip
                </a>
                <button
                  type="button"
                  onClick={() => void handleExportManifest()}
                  className="h-9 px-3.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileJson className="w-3.5 h-3.5" />
                  Export Firmware Manifest
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleFlashWebSerial()}
                className="h-9 px-4 rounded-md bg-[#15803D] hover:bg-[#166534] text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Usb className="w-3.5 h-3.5" />
                Flash via Web Serial
              </button>
            </div>
            <div className="flex items-center justify-between text-[11.5px] text-[#64748B]">
              <span>
                Web Serial target: {deployment.targetMcu} | Baud: 921600 | Model:{' '}
                {model ? `${model.version} (${model.accuracyPct}% Acc)` : 'Untrained'}
              </span>
              <span className="text-[#107C41] font-medium">● {serialStatus}</span>
            </div>
          </div>
        </section>
      </div>

      {/* API Docs Modal */}
      <Dialog open={docsOpen} onOpenChange={(_, d) => setDocsOpen(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Forecastics Real-Time Inference API Docs</DialogTitle>
            <DialogContent className="space-y-3 pt-2">
              <div className="text-[12.5px] text-[#334155]">
                Send HTTP POST requests with a Bearer API token and numeric observation window:
              </div>
              <pre className="bg-[#1E293B] text-[#E2E8F0] rounded-lg p-3 font-mono text-[11px] overflow-x-auto">
{`curl -X POST "${endpointUrl}" \\
  -H "Authorization: Bearer <YOUR_SF_LIVE_TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"values": [24.1, 24.3, 24.0, 23.8, 24.2, 24.5, 24.8]}'`}
              </pre>
              <div className="text-[12px] text-[#64748B]">
                Inbound Webhook Ingestion: <code className="font-mono">POST /api/v1/ingest/{project.slug}</code>
              </div>
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" onClick={() => setDocsOpen(false)}>
                Close
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
