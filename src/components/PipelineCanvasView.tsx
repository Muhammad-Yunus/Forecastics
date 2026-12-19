import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addEdge,
  Background,
  BackgroundVariant,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useReactFlow,
  ReactFlowProvider,
  type Connection,
  type Edge,
  type Node,
} from '@xyflow/react';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Maximize2,
  Minus,
  Play,
  Plus,
  Save,
  Search,
  Sparkles,
  Square,
  Trash2,
  Grid,
  X,
  PlugZap,
} from 'lucide-react';
import { NODE_CATALOG, type NodeBlockSpec } from '../data/nodeCatalog';
import { api } from '../lib/api';
import type {
  AnomalyPoint,
  DataSourceRecord,
  ForecastExecutionResult,
  ModelRecord,
  PipelineEdge,
  PipelineNode,
  PipelineNodeData,
  ProjectRecord,
  TelemetryLogRecord,
} from '../types/foresense';
import { BlockIcon, SignalFlowNode } from './SignalFlowNode';

interface PipelineCanvasViewProps {
  project: ProjectRecord | null;
  projects: ProjectRecord[];
  dataSources: DataSourceRecord[];
  latestExecution: ForecastExecutionResult | null;
  liveLogs: TelemetryLogRecord[];
  onSelectProject: (projectId: number) => void;
  onRefreshProjects: () => Promise<void>;
  onNavigateDataSources: () => void;
}

const nodeTypes = { signalNode: SignalFlowNode };

const CATEGORY_SECTIONS: Array<{
  key: NodeBlockSpec['category'];
  title: string;
}> = [
  { key: 'sources', title: 'SOURCES' },
  { key: 'preprocessing', title: 'PREPROCESSING & FILTERING' },
  { key: 'forecasting', title: 'FORECASTING & ML' },
  { key: 'postprocessing', title: 'POST-PROCESSING & EVAL' },
];

const CanvasInner: React.FC<PipelineCanvasViewProps & {
  nodes: Node[];
  edges: Edge[];
  setNodes: React.Dispatch<React.SetStateAction<Node[]>>;
  setEdges: React.Dispatch<React.SetStateAction<Edge[]>>;
  onNodesChange: any;
  onEdgesChange: any;
  streaming: boolean;
  setStreaming: React.Dispatch<React.SetStateAction<boolean>>;
  execution: ForecastExecutionResult | null;
  setExecution: React.Dispatch<React.SetStateAction<ForecastExecutionResult | null>>;
  model: ModelRecord | null;
  setModel: React.Dispatch<React.SetStateAction<ModelRecord | null>>;
  logs: TelemetryLogRecord[];
  setLogs: React.Dispatch<React.SetStateAction<TelemetryLogRecord[]>>;
  selectedNodeId: string | null;
  setSelectedNodeId: React.Dispatch<React.SetStateAction<string | null>>;
  boundSourceId: number | null;
  setBoundSourceId: React.Dispatch<React.SetStateAction<number | null>>;
}> = ({
  project,
  dataSources,
  nodes,
  edges,
  setNodes,
  setEdges,
  onNodesChange,
  onEdgesChange,
  streaming,
  setStreaming,
  execution,
  setExecution,
  setModel,
  logs,
  setLogs,
  selectedNodeId,
  setSelectedNodeId,
  boundSourceId,
  setBoundSourceId,
  onRefreshProjects,
  onNavigateDataSources,
}) => {
  const reactFlow = useReactFlow();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const [libSearch, setLibSearch] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [showGrid, setShowGrid] = useState(true);
  const [rightTab, setRightTab] = useState<'preview' | 'properties'>('preview');
  const [bottomTab, setBottomTab] = useState<'system' | 'stream' | 'horizon'>('system');
  const [autoScroll, setAutoScroll] = useState(true);
  const [cmdInput, setCmdInput] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [busyAction, setBusyAction] = useState<'save' | 'train' | 'run' | null>(null);
  const [manualInputText, setManualInputText] = useState('');
  const [showBottomDrawer, setShowBottomDrawer] = useState(true);

  useEffect(() => {
    if (autoScroll && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, autoScroll]);

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      if (connection.source === connection.target) {
        setStatusMessage('Blocked self-loop: pipeline graph must remain a DAG.');
        return;
      }
      // Check if connection.source is reachable from connection.target via existing edges (cycle check)
      const visited = new Set<string>([connection.target]);
      const queue: string[] = [connection.target];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur === connection.source) {
          setStatusMessage('Blocked cyclic edge: pipelines must remain a directed acyclic graph (DAG).');
          return;
        }
        for (const e of edges) {
          if (e.source === cur && !visited.has(e.target)) {
            visited.add(e.target);
            queue.push(e.target);
          }
        }
      }
      setStatusMessage('');
      setEdges((eds) => addEdge({ ...connection, animated: streaming }, eds));
    },
    [edges, setEdges, streaming],
  );

  const addBlockAtPosition = useCallback(
    (spec: NodeBlockSpec, position: { x: number; y: number }) => {
      const id = `node_${spec.blockType}_${Date.now().toString(36)}`;
      const newNode: Node = {
        id,
        type: 'signalNode',
        position,
        data: {
          label: spec.label,
          subtitle: spec.defaultSubtitle,
          blockType: spec.blockType,
          category: spec.category,
          badge: spec.badge,
          params: { ...spec.defaultParams },
          dataSourceId: spec.category === 'sources' ? boundSourceId : null,
        } satisfies PipelineNodeData as unknown as Record<string, unknown>,
      };
      setNodes((nds) => [...nds, newNode]);
      setSelectedNodeId(id);
    },
    [boundSourceId, setNodes, setSelectedNodeId],
  );

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const raw =
        event.dataTransfer.getData('application/forecastics-block') ||
        event.dataTransfer.getData('application/foresense-block');
      if (!raw || !wrapperRef.current) return;
      const spec = JSON.parse(raw) as NodeBlockSpec;
      const pos = reactFlow.screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });
      addBlockAtPosition(spec, pos);
    },
    [reactFlow, addBlockAtPosition],
  );

  const handleSave = async () => {
    if (!project) return;
    setBusyAction('save');
    setStatusMessage('');
    try {
      await api.savePipeline(
        project.id,
        nodes as unknown as PipelineNode[],
        edges as unknown as PipelineEdge[],
      );
      setStatusMessage('Pipeline graph saved to database.');
      await onRefreshProjects();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRun = async () => {
    if (!project) return;
    setBusyAction('run');
    setStatusMessage('');
    try {
      await api.savePipeline(
        project.id,
        nodes as unknown as PipelineNode[],
        edges as unknown as PipelineEdge[],
      );
      const parsedSamples = manualInputText
        .split(/[\s,;]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));

      const res = await api.runPipeline(project.id, {
        dataSourceId: boundSourceId,
        samples: parsedSamples.length >= 2 ? parsedSamples : undefined,
      });
      setStreaming(res.streaming);
      if (res.execution) setExecution(res.execution);
      const updatedLogs = await api.getLogs(project.id);
      setLogs(updatedLogs.logs);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Execution failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTrain = async () => {
    if (!project) return;
    setBusyAction('train');
    setStatusMessage('');
    try {
      await api.savePipeline(
        project.id,
        nodes as unknown as PipelineNode[],
        edges as unknown as PipelineEdge[],
      );
      const parsedSamples = manualInputText
        .split(/[\s,;]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));

      const res = await api.trainPipeline(project.id, {
        dataSourceId: boundSourceId,
        series: parsedSamples.length >= 12 ? parsedSamples : undefined,
      });
      setModel(res.model);
      if (res.execution) setExecution(res.execution);
      const updatedLogs = await api.getLogs(project.id);
      setLogs(updatedLogs.logs);
      setStatusMessage(
        `Trained ${res.model.version} (Acc: ${res.model.accuracyPct}%, MAE: ${res.model.mae})`,
      );
      await onRefreshProjects();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Training failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStop = async () => {
    if (!project) return;
    try {
      await api.stopPipeline(project.id);
      setStreaming(false);
      const updatedLogs = await api.getLogs(project.id);
      setLogs(updatedLogs.logs);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to stop pipeline');
    }
  };

  const handleCommandSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = cmdInput.trim().toUpperCase();
    setCmdInput('');
    if (!cmd || !project) return;
    try {
      if (cmd === 'CLEAR') {
        await api.clearLogs(project.id);
        setLogs([]);
      } else if (cmd === 'RUN') {
        await handleRun();
      } else if (cmd === 'TRAIN') {
        await handleTrain();
      } else if (cmd === 'STOP') {
        await handleStop();
      } else if (cmd === 'STATUS') {
        const updatedLogs = await api.getLogs(project.id);
        setLogs(updatedLogs.logs);
        setStatusMessage(
          `Nodes: ${nodes.length} | Edges: ${edges.length} | Streaming: ${streaming ? 'Active' : 'Idle'}`,
        );
      } else {
        setStatusMessage(`Unknown command '${cmd}'. Supported: STATUS, RUN, TRAIN, STOP, CLEAR`);
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Command execution failed');
    }
  };

  const handleExportLogs = () => {
    const content = logs
      .map(
        (l) =>
          `[${new Date(l.createdAt).toLocaleTimeString()}] [${l.level}] [${l.sourceName}] ${l.message}`,
      )
      .join('\n');
    const blob = new Blob([content || 'No logs recorded.'], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project?.slug || 'forecastics'}-logs.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleWebSerialStream = async () => {
    if (!project) return;
    const nav = navigator as Navigator & { serial?: { requestPort: () => Promise<any> } };
    if (!nav.serial) {
      setStatusMessage('Web Serial API requires a Chromium browser over HTTPS or localhost.');
      return;
    }
    let port: any = null;
    let reader: ReadableStreamDefaultReader<string> | null = null;
    let pipeDone: Promise<void> | null = null;
    try {
      port = await nav.serial.requestPort();
      await port.open({ baudRate: 921600 });
      setStatusMessage('Web Serial port opened — reading numeric lines...');
      if (!port.readable) {
        throw new Error('Serial port is not readable');
      }
      const decoder = new TextDecoderStream();
      pipeDone = port.readable.pipeTo(decoder.writable).catch(() => undefined);
      reader = decoder.readable.getReader();
      const batch: number[] = [];
      let reads = 0;
      while (reads < 30 && reader) {
        const { value, done } = await reader.read();
        if (done) break;
        const nums = String(value)
          .split(/[\s,;]+/)
          .map(Number)
          .filter((n) => Number.isFinite(n));
        batch.push(...nums);
        reads++;
        if (batch.length >= 16) {
          await api.ingestSamples(project.slug, batch.splice(0, batch.length), 'Web Serial UART');
        }
      }
      if (batch.length > 0) {
        await api.ingestSamples(project.slug, batch, 'Web Serial UART');
      }
      setStatusMessage('Web Serial capture complete.');
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Web Serial canceled');
    } finally {
      if (reader) {
        await reader.cancel().catch(() => undefined);
        try {
          reader.releaseLock();
        } catch {
          // already released
        }
      }
      if (pipeDone) {
        await pipeDone.catch(() => undefined);
      }
      if (port) {
        await port.close().catch(() => undefined);
      }
    }
  };

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) || null,
    [nodes, selectedNodeId],
  );

  const selectedData = selectedNode?.data as unknown as PipelineNodeData | undefined;

  const updateSelectedNodeParam = (key: string, value: string | number | boolean) => {
    if (!selectedNode) return;
    setNodes((nds) =>
      nds.map((n) => {
        if (n.id !== selectedNode.id) return n;
        const d = n.data as unknown as PipelineNodeData;
        return {
          ...n,
          data: {
            ...d,
            params: { ...d.params, [key]: value },
          } as unknown as Record<string, unknown>,
        };
      }),
    );
  };

  const updateSelectedNodeLabel = (label: string) => {
    if (!selectedNode) return;
    setNodes((nds) =>
      nds.map((n) => {
        if (n.id !== selectedNode.id) return n;
        const d = n.data as unknown as PipelineNodeData;
        return { ...n, data: { ...d, label } as unknown as Record<string, unknown> };
      }),
    );
  };

  const deleteSelectedNode = () => {
    if (!selectedNode) return;
    setNodes((nds) => nds.filter((n) => n.id !== selectedNode.id));
    setEdges((eds) =>
      eds.filter((e) => e.source !== selectedNode.id && e.target !== selectedNode.id),
    );
    setSelectedNodeId(null);
  };

  const updateNodeDataSource = useCallback(
    (nodeId: string | null, sourceId: number | null) => {
      setBoundSourceId(sourceId);
      setNodes((nds) => {
        const targetId =
          nodeId && nds.some((n) => n.id === nodeId && (n.data as unknown as PipelineNodeData)?.category === 'sources')
            ? nodeId
            : nds.find((n) => (n.data as unknown as PipelineNodeData)?.category === 'sources')?.id;
        if (!targetId) return nds;
        return nds.map((n) => {
          if (n.id !== targetId) return n;
          const d = n.data as unknown as PipelineNodeData;
          const matchedSource = dataSources.find((ds) => ds.id === sourceId);
          return {
            ...n,
            data: {
              ...d,
              dataSourceId: sourceId,
              subtitle: matchedSource ? matchedSource.name : d.subtitle,
            } as unknown as Record<string, unknown>,
          };
        });
      });
    },
    [dataSources, setBoundSourceId, setNodes],
  );

  // Chart series for Right Panel "Real-Time Signal & Forecast"
  const forecastChartData = useMemo(() => {
    if (!execution) return [];
    const hist = execution.historical;
    const fc = execution.forecast;
    const up = execution.confidenceUpper;
    const lo = execution.confidenceLower;
    const anomalyMap = new Map<number, AnomalyPoint>();
    for (const a of execution.anomalies || []) {
      anomalyMap.set(a.index, a);
    }
    const rows: Array<{
      step: string;
      historical?: number;
      anomalyValue?: number;
      anomalyReason?: string;
      forecast?: number;
      ciBand?: [number, number];
    }> = [];

    hist.forEach((v, i) => {
      const anom = anomalyMap.get(i);
      const lag = hist.length - 1 - i;
      rows.push({
        step: lag === 0 ? '0' : `-${lag}`,
        historical: v,
        ...(anom ? { anomalyValue: v, anomalyReason: `${anom.detector}: ${anom.reason}` } : {}),
        ...(lag === 0 && fc.length > 0 ? { forecast: v, ciBand: [v, v] } : {}),
      });
    });

    fc.forEach((v, i) => {
      rows.push({
        step: `+${i + 1}`,
        forecast: v,
        ciBand: [lo[i] ?? v, up[i] ?? v],
      });
    });
    return rows;
  }, [execution]);

  const boundSource = useMemo(
    () => dataSources.find((d) => d.id === boundSourceId) || null,
    [dataSources, boundSourceId],
  );

  if (!project) {
    return (
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-8 text-center max-w-md">
          <h3 className="text-[16px] font-semibold text-[#0F172A]">No Project Selected</h3>
          <p className="text-[13px] text-[#64748B] mt-1.5">
            Create or open a project from the Projects dashboard to design and run a forecasting pipeline.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Toolbar strip inside Canvas Workspace */}
      <div className="h-11 shrink-0 bg-white border-b border-[#E2E8F0] px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-[#64748B] font-medium">Data Source:</span>
          <select
            value={boundSourceId ?? ''}
            onChange={(e) => {
              const val = e.target.value ? Number(e.target.value) : null;
              updateNodeDataSource(selectedNodeId, val);
            }}
            className="h-7 px-2.5 rounded-md border border-[#CBD5E1] bg-white text-[12px] text-[#0F172A] focus:outline-none focus:border-[#16A34A]"
          >
            <option value="">Select real source (CSV / MQTT / Modbus)...</option>
            {dataSources.map((ds) => (
              <option key={ds.id} value={ds.id}>
                {ds.name} ({ds.protocolType})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onNavigateDataSources}
            className="text-[11px] font-medium text-[#15803D] hover:underline cursor-pointer whitespace-nowrap"
          >
            Manage Sources
          </button>
          <button
            type="button"
            onClick={() => void handleWebSerialStream()}
            className="h-7 px-2.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[11px] font-medium text-[#334155] cursor-pointer whitespace-nowrap"
          >
            Read Web Serial
          </button>
        </div>

        <div className="flex items-center gap-2">
          {statusMessage && (
            <span className="text-[11.5px] text-[#15803D] bg-[#F0FDF4] border border-[#BBF7D0] px-2.5 py-1 rounded-md max-w-xs truncate">
              {statusMessage}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={busyAction !== null}
            className="h-8 px-3 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0F172A] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            {busyAction === 'save' ? 'Saving...' : 'Save'}
          </button>
          <button
            type="button"
            onClick={() => void handleTrain()}
            disabled={busyAction !== null}
            className="h-8 px-3 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0F172A] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#15803D]" />
            {busyAction === 'train' ? 'Training...' : 'Train'}
          </button>
          {streaming ? (
            <button
              type="button"
              onClick={() => void handleStop()}
              className="h-8 px-3.5 rounded-md bg-[#D13438] hover:bg-[#B91C1C] text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Square className="w-3 h-3 fill-current" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleRun()}
              disabled={busyAction !== null}
              className="h-8 px-3.5 rounded-md bg-[#15803D] hover:bg-[#166534] text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {busyAction === 'run' ? 'Running...' : 'Run Pipeline'}
            </button>
          )}
        </div>
      </div>

      {/* 3-Column Studio Body */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* LEFT: Node Library (250px) */}
        <aside className="w-[250px] shrink-0 bg-white border-r border-[#E2E8F0] flex flex-col min-h-0">
          <div className="px-3.5 py-2.5 border-b border-[#E2E8F0] flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wider text-[#64748B]">
              NODE LIBRARY
            </span>
            <span className="px-2 py-0.5 rounded-full bg-[#F0FDF4] text-[#15803D] text-[11px] font-medium tabular-nums">
              {NODE_CATALOG.length} Blocks
            </span>
          </div>

          <div className="p-2.5 border-b border-[#F1F5F9]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={libSearch}
                onChange={(e) => setLibSearch(e.target.value)}
                placeholder="Search DSP & ML blocks..."
                className="w-full h-8 pl-8 pr-2.5 rounded-md border border-[#CBD5E1] text-[12px] text-[#0F172A] placeholder-[#94A3B8] focus:outline-none focus:border-[#16A34A]"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-2 py-2 space-y-2">
            {CATEGORY_SECTIONS.map((sec) => {
              const items = NODE_CATALOG.filter(
                (b) =>
                  b.category === sec.key &&
                  (!libSearch.trim() ||
                    b.label.toLowerCase().includes(libSearch.toLowerCase()) ||
                    b.blockType.toLowerCase().includes(libSearch.toLowerCase())),
              );
              const isCollapsed = collapsedGroups[sec.key];
              return (
                <div key={sec.key}>
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups((prev) => ({ ...prev, [sec.key]: !prev[sec.key] }))
                    }
                    className="w-full flex items-center justify-between px-1.5 py-1 text-[11px] font-semibold text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  >
                    <span className="flex items-center gap-1">
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                      {sec.title}
                    </span>
                    <span className="tabular-nums text-[10.5px] text-[#94A3B8]">{items.length}</span>
                  </button>

                  {!isCollapsed && (
                    <div className="mt-1 space-y-0.5">
                      {items.map((item) => (
                        <div
                          key={item.blockType}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData(
                              'application/forecastics-block',
                              JSON.stringify(item),
                            );
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onClick={() =>
                            addBlockAtPosition(item, {
                              x: 180 + (nodes.length % 4) * 55,
                              y: 90 + (nodes.length % 3) * 65,
                            })
                          }
                          title="Drag onto canvas or click to insert"
                          className="group flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-[12px] text-[#334155] hover:bg-[#F8FAFC] hover:text-[#15803D] cursor-grab active:cursor-grabbing select-none transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <BlockIcon
                              category={item.category}
                              blockType={item.blockType}
                              variant="catalog"
                            />
                            <span className="truncate">{item.label}</span>
                          </span>
                          {item.badge && (
                            <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#64748B] text-[9.5px] font-semibold shrink-0">
                              {item.badge}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>

        {/* CENTER: Canvas + Bottom Telemetry Drawer */}
        <div className="flex-1 min-w-0 flex flex-col min-h-0">
          <div
            ref={wrapperRef}
            className="flex-1 min-h-0 relative bg-white"
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
            }}
            onDrop={onDrop}
          >
            <ReactFlow
              className="light"
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodeClick={(_, node) => {
                setSelectedNodeId(node.id);
                setRightTab('properties');
                const nd = node.data as unknown as PipelineNodeData;
                if (nd?.category === 'sources' && nd.dataSourceId !== undefined) {
                  setBoundSourceId(nd.dataSourceId ?? null);
                }
              }}
              onPaneClick={() => setSelectedNodeId(null)}
              fitView
              proOptions={{ hideAttribution: true }}
            >
              {showGrid && (
                <Background
                  variant={BackgroundVariant.Dots}
                  gap={24}
                  size={2.6}
                  color="#94A3B8"
                  bgColor="#FFFFFF"
                />
              )}
            </ReactFlow>

            {/* Floating Bottom-Left Zoom Controls */}
            <div className="absolute bottom-3 left-3 flex items-center bg-white border border-[#CBD5E1] rounded-lg shadow-xs overflow-hidden z-10">
              <button
                type="button"
                onClick={() => reactFlow.zoomIn()}
                title="Zoom In"
                className="p-2 hover:bg-[#F8FAFC] text-[#334155] border-r border-[#E2E8F0] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => reactFlow.zoomOut()}
                title="Zoom Out"
                className="p-2 hover:bg-[#F8FAFC] text-[#334155] border-r border-[#E2E8F0] cursor-pointer"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => reactFlow.fitView({ padding: 0.2 })}
                title="Fit View"
                className="p-2 hover:bg-[#F8FAFC] text-[#334155] border-r border-[#E2E8F0] cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setShowGrid((g) => !g)}
                title="Toggle Grid"
                className={`p-2 cursor-pointer ${
                  showGrid ? 'bg-[#F0FDF4] text-[#15803D]' : 'hover:bg-[#F8FAFC] text-[#334155]'
                }`}
              >
                <Grid className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Floating Bottom-Right Active Source Chip */}
            <div className="absolute bottom-3 right-3 flex items-center gap-2 z-10">
              {!showBottomDrawer && (
                <button
                  type="button"
                  onClick={() => setShowBottomDrawer(true)}
                  className="h-8 px-3 rounded-lg bg-white border border-[#CBD5E1] text-[12px] font-medium text-[#334155] shadow-xs cursor-pointer"
                >
                  Show Event Log
                </button>
              )}
              <div className="h-8 px-3 rounded-lg bg-white border border-[#CBD5E1] text-[12px] font-mono text-[#15803D] flex items-center gap-2 shadow-xs">
                <PlugZap className="w-3.5 h-3.5" />
                <span>
                  {boundSource
                    ? `${boundSource.protocolType}: ${boundSource.name}`
                    : 'No Data Source Bound'}
                </span>
              </div>
            </div>
          </div>

          {/* BOTTOM: Telemetry & Event Log */}
          {showBottomDrawer && (
            <div className="h-[205px] shrink-0 bg-white border-t border-[#E2E8F0] flex flex-col">
              <div className="px-4 py-1.5 border-b border-[#E2E8F0] flex items-center justify-between">
                <div className="flex items-center gap-5">
                  <span className="text-[12px] font-semibold text-[#0F172A]">
                    Telemetry & Event Log
                  </span>
                  <div className="flex items-center gap-4 text-[12px]">
                    {[
                      { id: 'system', label: 'System Log' },
                      { id: 'stream', label: 'Stream Monitor' },
                      { id: 'horizon', label: `Forecast Horizon [${execution?.horizonSteps ?? 24}h]` },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setBottomTab(tab.id as typeof bottomTab)}
                        className={`py-1 border-b-2 font-medium cursor-pointer transition-colors ${
                          bottomTab === tab.id
                            ? 'border-[#16A34A] text-[#15803D]'
                            : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowBottomDrawer(false)}
                  className="text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  aria-label="Collapse Log"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Log Scroll Area */}
              <div className="flex-1 overflow-y-auto px-4 py-2 font-mono text-[11.5px] leading-relaxed text-[#334155] bg-[#FCFDFF]">
                {bottomTab === 'horizon' ? (
                  execution && execution.forecast.length > 0 ? (
                    <div className="space-y-1">
                      <div>
                        Horizon Steps: +{execution.horizonSteps} | MAE: {execution.mae} | RMSE:{' '}
                        {execution.rmse} | MAPE: {execution.mape}% | Within 95% CI:{' '}
                        {execution.withinCiPct}%
                      </div>
                      <div className="text-[#15803D] break-all">
                        Forecast[]: [{execution.forecast.map((v) => v.toFixed(2)).join(', ')}]
                      </div>
                      <div className="text-[#64748B] break-all">
                        95% CI Upper: [{execution.confidenceUpper.map((v) => v.toFixed(2)).join(', ')}]
                      </div>
                      <div className="text-[#64748B] break-all">
                        95% CI Lower: [{execution.confidenceLower.map((v) => v.toFixed(2)).join(', ')}]
                      </div>
                    </div>
                  ) : (
                    <div className="text-[#94A3B8]">
                      No forecast horizon computed yet. Connect a data source or enter numeric samples to run the pipeline.
                    </div>
                  )
                ) : logs.length === 0 ? (
                  <div className="text-[#94A3B8]">
                    No telemetry events logged for this project yet. Click Run Pipeline or Train to execute real inference.
                  </div>
                ) : (
                  logs
                    .filter((l) => (bottomTab === 'stream' ? l.mae !== null : true))
                    .map((l) => (
                      <div key={l.id} className="whitespace-pre-wrap">
                        <span className="text-[#64748B]">
                          [{new Date(l.createdAt).toLocaleTimeString()}]
                        </span>{' '}
                        <span
                          className={
                            l.level === 'ERROR'
                              ? 'text-[#D13438] font-semibold'
                              : l.level === 'WARN'
                                ? 'text-[#9A6700] font-semibold'
                                : 'text-[#15803D]'
                          }
                        >
                          [{l.sourceName}]
                        </span>{' '}
                        <span>{l.message}</span>
                      </div>
                    ))
                )}
                <div ref={logEndRef} />
              </div>

              {/* Command Input Footer */}
              <form
                onSubmit={handleCommandSubmit}
                className="px-4 py-1.5 border-t border-[#E2E8F0] bg-white flex items-center gap-2"
              >
                <input
                  type="text"
                  value={cmdInput}
                  onChange={(e) => setCmdInput(e.target.value)}
                  placeholder="Send pipeline command... (STATUS, RUN, TRAIN, STOP, CLEAR)"
                  className="flex-1 h-7 px-2.5 rounded border border-[#CBD5E1] font-mono text-[11.5px] text-[#0F172A] placeholder-[#94A3B8] focus:outline-none focus:border-[#16A34A]"
                />
                <button
                  type="button"
                  onClick={async () => {
                    if (!project) return;
                    try {
                      await api.clearLogs(project.id);
                      setLogs([]);
                    } catch (err) {
                      setStatusMessage(err instanceof Error ? err.message : 'Failed clearing logs');
                    }
                  }}
                  className="h-7 px-2.5 rounded border border-[#CBD5E1] text-[11.5px] font-medium text-[#334155] hover:bg-[#F8FAFC] cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={handleExportLogs}
                  className="h-7 px-2.5 rounded border border-[#CBD5E1] text-[11.5px] font-medium text-[#334155] hover:bg-[#F8FAFC] flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  Export Log
                </button>
                <label className="flex items-center gap-1.5 text-[11.5px] text-[#475569] cursor-pointer select-none pl-1">
                  <input
                    type="checkbox"
                    checked={autoScroll}
                    onChange={(e) => setAutoScroll(e.target.checked)}
                    className="accent-[#15803D]"
                  />
                  auto-scroll
                </label>
              </form>
            </div>
          )}
        </div>

        {/* RIGHT: Live Preview & Forecast Inspector (340px) */}
        <aside className="w-[340px] shrink-0 bg-white border-l border-[#E2E8F0] flex flex-col min-h-0">
          <div className="px-4 pt-3 pb-2 border-b border-[#E2E8F0] flex items-center justify-between">
            <span className="text-[13px] font-semibold text-[#0F172A]">
              Live Preview & Forecast Inspector
            </span>
          </div>

          <div className="px-4 border-b border-[#E2E8F0] flex items-center gap-5 text-[12px]">
            <button
              type="button"
              onClick={() => setRightTab('preview')}
              className={`py-2 border-b-2 font-medium cursor-pointer ${
                rightTab === 'preview'
                  ? 'border-[#16A34A] text-[#15803D]'
                  : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              Live Forecast Preview
            </button>
            <button
              type="button"
              onClick={() => setRightTab('properties')}
              className={`py-2 border-b-2 font-medium cursor-pointer ${
                rightTab === 'properties'
                  ? 'border-[#16A34A] text-[#15803D]'
                  : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              Node Properties
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
            {rightTab === 'preview' ? (
              <>
                {/* Chart 1: Real-Time Signal & Forecast */}
                <div className="border border-[#E2E8F0] rounded-lg p-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[12px] font-semibold text-[#0F172A]">
                      Real-Time Signal & Forecast
                    </span>
                    <span className="text-[11px] font-mono text-[#15803D]">
                      {execution ? `LIVE · +${execution.horizonSteps}` : 'IDLE'}
                    </span>
                  </div>

                  {forecastChartData.length > 0 ? (
                    <div className="h-[155px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={forecastChartData} margin={{ top: 5, right: 6, left: -22, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                          <XAxis dataKey="step" tick={{ fontSize: 10, fill: '#64748B' }} interval="preserveStartEnd" />
                          <YAxis tick={{ fontSize: 10, fill: '#64748B' }} domain={['auto', 'auto']} />
                          <Tooltip contentStyle={{ fontSize: '11px', borderRadius: '6px' }} />
                          <ReferenceLine x="0" stroke="#94A3B8" strokeDasharray="3 3" />
                          <Area
                            type="monotone"
                            dataKey="ciBand"
                            stroke="none"
                            fill="#16A34A"
                            fillOpacity={0.15}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="historical"
                            stroke="#C85247"
                            strokeWidth={1.8}
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="forecast"
                            stroke="#16A34A"
                            strokeWidth={1.8}
                            strokeDasharray="4 3"
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="anomalyValue"
                            stroke="none"
                            dot={{ r: 3.8, fill: '#D13438', stroke: '#FFFFFF', strokeWidth: 1.2 }}
                            activeDot={{ r: 5, fill: '#D13438' }}
                            isAnimationActive={false}
                          />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="h-[140px] rounded bg-[#F8FAFC] border border-dashed border-[#CBD5E1] flex flex-col items-center justify-center text-center px-4">
                      <span className="text-[12px] font-medium text-[#475569]">
                        No Active Signal Window
                      </span>
                      <span className="text-[11px] text-[#94A3B8] mt-1">
                        Bind an MQTT/CSV/Modbus source or ingest samples below to compute forecasts.
                      </span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-3 mt-2 text-[11px] text-[#475569]">
                    <span className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-[#C85247]" />
                      Historical
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-[#16A34A]" />
                      Forecasted ({execution?.horizonSteps ?? 24} Horizon)
                    </span>
                    {(execution?.anomalies?.length ?? 0) > 0 && (
                      <span className="flex items-center gap-1.5 text-[#D13438] font-medium">
                        <span className="w-2 h-2 rounded-full bg-[#D13438]" />
                        Anomaly ({execution?.anomalies.length})
                      </span>
                    )}
                  </div>
                </div>

                {/* Chart 2: Forecast Error Distribution */}
                <div className="border border-[#E2E8F0] rounded-lg p-3">
                  <div className="text-[12px] font-semibold text-[#0F172A] mb-1">
                    Forecast Error Distribution (MAE / RMSE)
                  </div>
                  {execution && execution.errorHistogram.length > 0 ? (
                    <div className="h-[110px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={execution.errorHistogram} margin={{ top: 6, right: 4, left: -26, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                          <XAxis dataKey="bin" tick={{ fontSize: 9, fill: '#64748B' }} />
                          <YAxis tick={{ fontSize: 9, fill: '#64748B' }} />
                          <Bar dataKey="count" fill="#64748B" radius={[2, 2, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="h-[88px] rounded bg-[#F8FAFC] flex items-center justify-center text-[11px] text-[#94A3B8]">
                      Residual histogram populates after 12+ samples
                    </div>
                  )}
                </div>

                {/* Horizon Confidence Bars & Summary Metrics */}
                <div className="border border-[#E2E8F0] rounded-lg p-3 space-y-2.5">
                  <div className="text-[12px] font-semibold text-[#0F172A]">
                    Horizon Forecast Probability
                  </div>

                  {[
                    {
                      label: 'Short-Term (+6h)',
                      val: execution?.horizonConfidence.shortTerm ?? 0,
                    },
                    {
                      label: 'Mid-Term (+12h)',
                      val: execution?.horizonConfidence.midTerm ?? 0,
                    },
                    {
                      label: 'Long-Term (+24h)',
                      val: execution?.horizonConfidence.longTerm ?? 0,
                    },
                  ].map((item) => (
                    <div key={item.label} className="space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-[#334155]">{item.label}</span>
                        <span className="font-mono font-medium text-[#0F172A] tabular-nums">
                          {item.val}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[#E2E8F0] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#15803D]"
                          style={{ width: `${item.val}%` }}
                        />
                      </div>
                    </div>
                  ))}

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#F1F5F9]">
                    <div>
                      <div className="text-[10.5px] text-[#64748B]">Residual (MAE)</div>
                      <div className="text-[13px] font-semibold font-mono text-[#0F172A] tabular-nums">
                        {execution ? execution.mae : '0.00'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10.5px] text-[#64748B]">RMSE</div>
                      <div className="text-[13px] font-semibold font-mono text-[#0F172A] tabular-nums">
                        {execution ? execution.rmse : '0.00'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10.5px] text-[#64748B]">MAPE</div>
                      <div className="text-[13px] font-semibold font-mono text-[#0F172A] tabular-nums">
                        {execution ? `${execution.mape}%` : '0.0%'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Anomaly & Drift Telemetry */}
                <div className="border border-[#E2E8F0] rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[#0F172A]">
                      Anomaly & Drift Telemetry
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium ${
                        !execution
                          ? 'bg-[#F1F5F9] text-[#64748B]'
                          : execution.driftSummary?.detected || (execution.anomalies?.length ?? 0) > 0
                            ? 'bg-[#FEF2F2] text-[#D13438]'
                            : 'bg-[#E6F4EA] text-[#107C41]'
                      }`}
                    >
                      {!execution
                        ? 'Idle'
                        : execution.driftSummary?.detected || (execution.anomalies?.length ?? 0) > 0
                          ? `${execution.anomalies.length} Flagged`
                          : 'Stationary'}
                    </span>
                  </div>

                  {execution && execution.driftSummary ? (
                    <>
                      <div className="grid grid-cols-2 gap-2 text-[11px] bg-[#F8FAFC] rounded p-2 border border-[#F1F5F9]">
                        <div>
                          <span className="text-[#64748B]">Mod Z (MAD): </span>
                          <span className="font-mono font-medium text-[#0F172A] tabular-nums">
                            {execution.driftSummary.maxModifiedZ.toFixed(2)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#64748B]">CUSUM Max: </span>
                          <span className="font-mono font-medium text-[#0F172A] tabular-nums">
                            {execution.driftSummary.cusumMax.toFixed(2)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#64748B]">EWMA Alerts: </span>
                          <span className="font-mono font-medium text-[#0F172A] tabular-nums">
                            {execution.driftSummary.ewmaAlerts}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#64748B]">Threshold: </span>
                          <span className="font-mono font-medium text-[#0F172A] tabular-nums">
                            {execution.driftSummary.thresholdBreaches}
                          </span>
                        </div>
                      </div>
                      <div className="text-[11px] text-[#475569] leading-snug">
                        {execution.driftSummary.methodSummary}
                      </div>
                      {execution.anomalies.length > 0 && (
                        <div className="max-h-28 overflow-y-auto space-y-1 pt-1 border-t border-[#F1F5F9]">
                          {execution.anomalies.slice(0, 8).map((a) => (
                            <div
                              key={`${a.detector}-${a.index}`}
                              className="flex items-start justify-between gap-2 text-[10.5px] font-mono bg-[#FEF2F2]/60 border border-[#FECACA]/70 rounded px-2 py-1"
                            >
                              <div className="min-w-0">
                                <span className="text-[#D13438] font-semibold">#{a.index}</span>{' '}
                                <span className="text-[#0F172A]">val={a.value}</span>{' '}
                                <span className="text-[#64748B]">({a.detector})</span>
                                <div className="text-[10px] text-[#64748B] truncate">{a.reason}</div>
                              </div>
                              <span className="text-[#D13438] shrink-0 tabular-nums">
                                s={a.score}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-[11px] text-[#94A3B8]">
                      Connect MAD/CUSUM Drift, EWMA Detector, or Threshold Alert blocks to compute statistical anomaly diagnostics.
                    </div>
                  )}
                </div>

                {execution?.diagnostics && execution.diagnostics.length > 0 && (
                  <div className="border border-[#FDE68A] bg-[#FFFBEB] rounded-lg p-3 space-y-1">
                    <div className="text-[11.5px] font-semibold text-[#92400E]">
                      Pipeline Graph Diagnostics
                    </div>
                    {execution.diagnostics.map((d, idx) => (
                      <div key={idx} className="text-[11px] text-[#92400E] leading-snug">
                        • {d}
                      </div>
                    ))}
                  </div>
                )}

                {/* Quick Real Vector Ingest for Immediate Pipeline Testing */}
                <div className="border border-[#E2E8F0] rounded-lg p-3 space-y-2">
                  <div className="text-[11.5px] font-semibold text-[#0F172A]">
                    Direct Signal Window Input (Optional)
                  </div>
                  <textarea
                    rows={2}
                    value={manualInputText}
                    onChange={(e) => setManualInputText(e.target.value)}
                    placeholder="Paste comma-separated numeric samples (e.g. 22.1, 22.4, 23.0, ...) or bind a CSV/MQTT source above"
                    className="w-full rounded border border-[#CBD5E1] p-2 font-mono text-[11px] bg-[#F8FAFC] focus:outline-none focus:border-[#16A34A]"
                  />
                </div>
              </>
            ) : selectedNode && selectedData ? (
              (() => {
                const catalogSpec = NODE_CATALOG.find(
                  (spec) => spec.blockType === selectedData.blockType,
                );
                const mergedParams: Record<string, unknown> = {
                  ...(catalogSpec?.defaultParams || {}),
                  ...(selectedData.params || {}),
                };
                const enumOptions: Record<string, string[]> = {
                  method: ['gaussian', 'conformal'],
                  metric: ['euclidean', 'manhattan'],
                  horizonMode: ['clamped', 'direct_offset'],
                  activation: ['tanh', 'relu'],
                  mode: ['inverse_rmse', 'equal'],
                };
                return (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold text-[#64748B] uppercase">
                          {selectedData.category}
                        </div>
                        <div className="text-[13px] font-semibold text-[#0F172A] truncate">
                          {selectedData.blockType}
                        </div>
                        {catalogSpec?.defaultSubtitle && (
                          <div className="text-[10.5px] text-[#15803D] font-medium mt-0.5 leading-snug">
                            {catalogSpec.defaultSubtitle}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={deleteSelectedNode}
                        className="p-1.5 shrink-0 rounded border border-[#FECACA] text-[#D13438] hover:bg-[#FEF2F2] cursor-pointer"
                        title="Delete Node"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11.5px] font-medium text-[#334155]">Node Label</label>
                      <input
                        type="text"
                        value={selectedData.label}
                        onChange={(e) => updateSelectedNodeLabel(e.target.value)}
                        className="w-full h-8 px-2.5 rounded border border-[#CBD5E1] text-[12px]"
                      />
                    </div>

                    {selectedData.category === 'sources' && (
                      <div className="space-y-1">
                        <label className="text-[11.5px] font-medium text-[#334155]">
                          Bound Data Source
                        </label>
                        <select
                          value={selectedData.dataSourceId ?? ''}
                          onChange={(e) => {
                            const val = e.target.value ? Number(e.target.value) : null;
                            updateNodeDataSource(selectedNode.id, val);
                          }}
                          className="w-full h-8 px-2 rounded border border-[#CBD5E1] text-[12px]"
                        >
                          <option value="">Select source...</option>
                          {dataSources.map((ds) => (
                            <option key={ds.id} value={ds.id}>
                              {ds.name} ({ds.protocolType})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="pt-2 border-t border-[#E2E8F0] space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div className="text-[11.5px] font-semibold text-[#0F172A]">
                          DSP / Model Parameters
                        </div>
                        <span className="text-[10.5px] font-mono text-[#64748B]">
                          {Object.keys(mergedParams).length} params
                        </span>
                      </div>
                      {Object.entries(mergedParams).map(([k, val]) => {
                        const options = enumOptions[k];
                        return (
                          <div key={k} className="space-y-1">
                            <label className="text-[11px] font-mono text-[#475569]">{k}</label>
                            {options ? (
                              <select
                                value={String(val)}
                                onChange={(e) => updateSelectedNodeParam(k, e.target.value)}
                                className="w-full h-8 px-2 rounded border border-[#CBD5E1] bg-white font-mono text-[12px]"
                              >
                                {options.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            ) : typeof val === 'boolean' ? (
                              <input
                                type="checkbox"
                                checked={val}
                                onChange={(e) => updateSelectedNodeParam(k, e.target.checked)}
                                className="ml-2 accent-[#15803D]"
                              />
                            ) : (
                              <input
                                type={typeof val === 'number' ? 'number' : 'text'}
                                step="any"
                                value={String(val)}
                                onChange={(e) =>
                                  updateSelectedNodeParam(
                                    k,
                                    typeof val === 'number' ? Number(e.target.value) : e.target.value,
                                  )
                                }
                                className="w-full h-8 px-2.5 rounded border border-[#CBD5E1] font-mono text-[12px]"
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="text-center py-10 px-4 text-[12px] text-[#64748B]">
                Select any node on the pipeline canvas to inspect and tune its DSP or forecasting parameters.
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};

export const PipelineCanvasView: React.FC<PipelineCanvasViewProps> = (props) => {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [streaming, setStreaming] = useState(false);
  const [execution, setExecution] = useState<ForecastExecutionResult | null>(
    props.latestExecution,
  );
  const [model, setModel] = useState<ModelRecord | null>(null);
  const [logs, setLogs] = useState<TelemetryLogRecord[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [boundSourceId, setBoundSourceId] = useState<number | null>(null);

  useEffect(() => {
    if (!props.project) return;
    let active = true;
    void (async () => {
      const [detail, logRes] = await Promise.all([
        api.getProject(props.project!.id),
        api.getLogs(props.project!.id),
      ]);
      if (!active) return;
      const loadedNodes = (detail.pipeline?.nodesJson || []).map((n) => ({
        ...n,
        type: 'signalNode',
      })) as unknown as Node[];
      const loadedEdges = (detail.pipeline?.edgesJson || []) as unknown as Edge[];
      setNodes(loadedNodes);
      setEdges(loadedEdges);
      setStreaming(detail.streaming);
      setModel(detail.model);
      setExecution(detail.latestExecution);
      setLogs(logRes.logs);
      const srcNode = detail.pipeline?.nodesJson.find((n) => n.data?.dataSourceId);
      setBoundSourceId(srcNode?.data?.dataSourceId ?? null);
    })();
    return () => {
      active = false;
    };
  }, [props.project?.id, setNodes, setEdges]);

  // Accept incoming WebSocket execution events for the active project
  useEffect(() => {
    if (!props.latestExecution || !props.project) return;
    if (props.latestExecution.projectId !== props.project.id) return;
    setExecution(props.latestExecution);
  }, [props.latestExecution, props.project?.id]);

  // Sync execution waveforms & anomaly indices into all canvas nodes immediately
  useEffect(() => {
    if (!execution || !props.project) return;
    if (execution.projectId !== props.project.id) return;
    const wfMap = execution.nodeWaveforms;
    setNodes((nds) =>
      nds.map((n) => {
        const wf = wfMap[n.id];
        if (!wf) return n;
        const d = n.data as unknown as PipelineNodeData;
        return {
          ...n,
          data: {
            ...d,
            waveform: wf.waveform,
            forecastOverlay: wf.forecastOverlay,
            upperBound: wf.upperBound,
            lowerBound: wf.lowerBound,
            anomalyIndices: wf.anomalyIndices,
            statusText: wf.statusText,
          } as unknown as Record<string, unknown>,
        };
      }),
    );
  }, [execution, props.project?.id, setNodes]);

  useEffect(() => {
    if (!props.project || props.liveLogs.length === 0) return;
    const latest = props.liveLogs[props.liveLogs.length - 1];
    if (latest.projectId === props.project.id) {
      setLogs((prev) => (prev.some((p) => p.id === latest.id) ? prev : [...prev, latest]));
    }
  }, [props.liveLogs, props.project?.id]);

  return (
    <ReactFlowProvider>
      <CanvasInner
        {...props}
        nodes={nodes}
        edges={edges}
        setNodes={setNodes}
        setEdges={setEdges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        streaming={streaming}
        setStreaming={setStreaming}
        execution={execution}
        setExecution={setExecution}
        model={model}
        setModel={setModel}
        logs={logs}
        setLogs={setLogs}
        selectedNodeId={selectedNodeId}
        setSelectedNodeId={setSelectedNodeId}
        boundSourceId={boundSourceId}
        setBoundSourceId={setBoundSourceId}
      />
    </ReactFlowProvider>
  );
};
