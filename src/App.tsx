import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createLightTheme,
  FluentProvider,
  type BrandVariants,
} from '@fluentui/react-components';
import { AppShell } from './components/AppShell';
import { DataSourcesHeaderControls, DataSourcesView } from './components/DataSourcesView';
import { DeploymentView } from './components/DeploymentView';
import { PipelineCanvasView } from './components/PipelineCanvasView';
import { ProjectsHeaderControls, ProjectsView } from './components/ProjectsView';
import { SettingsView } from './components/SettingsView';
import { TelemetryHeaderControls, TelemetryView } from './components/TelemetryView';
import { useForeSenseWebSocket } from './hooks/useWebSocket';
import { api } from './lib/api';
import type {
  DashboardSummary,
  DataSourceRecord,
  ForecastExecutionResult,
  ModelRecord,
  ProjectRecord,
  SystemStatusInfo,
  SystemTraceRecord,
  TelemetryLogRecord,
  ViewId,
} from './types/foresense';

const FORECASTICS_GREEN_BRAND: BrandVariants = {
  10: '#031E0C',
  20: '#083217',
  30: '#0D4822',
  40: '#115E2D',
  50: '#146B34',
  60: '#15803D',
  70: '#169244',
  80: '#16A34A',
  90: '#22C55E',
  100: '#34D399',
  110: '#4ADE80',
  120: '#86EFAC',
  130: '#BBF7D0',
  140: '#DCFCE7',
  150: '#ECFDF5',
  160: '#F0FDF4',
};

const forecasticsTheme = createLightTheme(FORECASTICS_GREEN_BRAND);

const EMPTY_SUMMARY: DashboardSummary = {
  totalProjects: 0,
  activeProjects: 0,
  draftProjects: 0,
  activeDeployments: 0,
  esp32Targets: 0,
  configuredSources: 0,
  activeSources: 0,
  offlineSources: 0,
};

export default function App() {
  const [activeView, setActiveView] = useState<ViewId>('projects');
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [summary, setSummary] = useState<DashboardSummary>(EMPTY_SUMMARY);
  const [dataSources, setDataSources] = useState<DataSourceRecord[]>([]);
  const [systemStatus, setSystemStatus] = useState<SystemStatusInfo | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [activeModel, setActiveModel] = useState<ModelRecord | null>(null);

  const [projectSearch, setProjectSearch] = useState('');
  const [sourceSearch, setSourceSearch] = useState('');
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [presetsDialogOpen, setPresetsDialogOpen] = useState(false);
  const [createSourceTrigger, setCreateSourceTrigger] = useState(0);

  const [latestExecution, setLatestExecution] = useState<ForecastExecutionResult | null>(null);
  const [liveLogs, setLiveLogs] = useState<TelemetryLogRecord[]>([]);
  const [liveTraces, setLiveTraces] = useState<SystemTraceRecord[]>([]);
  const [telemetryRefreshKey, setTelemetryRefreshKey] = useState(0);

  const { wsConnected } = useForeSenseWebSocket({
    onTelemetryLog: useCallback((log: TelemetryLogRecord) => {
      setLiveLogs((prev) => [...prev.slice(-199), log]);
    }, []),
    onPipelineExecution: useCallback((exec: ForecastExecutionResult) => {
      setLatestExecution(exec);
    }, []),
    onSystemTrace: useCallback((trace: SystemTraceRecord) => {
      setLiveTraces((prev) => [trace, ...prev.slice(0, 199)]);
    }, []),
  });

  const refreshAll = useCallback(async () => {
    try {
      const [projRes, srcRes, sysRes] = await Promise.all([
        api.listProjects(),
        api.listDataSources(),
        api.getSystemStatus(),
      ]);
      setProjects(projRes.projects);
      setSummary(projRes.summary);
      setDataSources(srcRes.dataSources);
      setSystemStatus(sysRes.system);
      setSelectedProjectId((prev) => {
        if (prev && projRes.projects.some((p) => p.id === prev)) return prev;
        return projRes.projects[0]?.id ?? null;
      });
    } catch (err) {
      console.error('Failed refreshing workspace state:', err);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) || null,
    [projects, selectedProjectId],
  );

  useEffect(() => {
    if (!activeProject) {
      setActiveModel(null);
      return;
    }
    let cancelled = false;
    void api
      .getProject(activeProject.id)
      .then((detail) => {
        if (!cancelled) setActiveModel(detail.model);
      })
      .catch(() => {
        if (!cancelled) setActiveModel(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id]);

  const breadcrumb = useMemo(() => {
    if (activeView === 'projects') return 'Projects';
    if (activeView === 'datasources') return 'Data Sources';
    if (activeView === 'settings') return 'Settings';
    const projLabel = activeProject ? activeProject.name : 'No Project Selected';
    if (activeView === 'canvas') return projLabel;
    if (activeView === 'deployment') return `${projLabel} / Deployment`;
    if (activeView === 'telemetry') return `${projLabel} / Telemetry & Logging`;
    return projLabel;
  }, [activeView, activeProject]);

  const statusPillText = useMemo(() => {
    if (activeView === 'datasources') {
      return `${summary.activeSources} Active | ${summary.offlineSources} Offline`;
    }
    if (activeView === 'deployment') {
      return activeProject?.status === 'Deployed API'
        ? 'API Active | Firmware Ready'
        : 'Firmware Ready';
    }
    if (activeView === 'telemetry') {
      return wsConnected ? 'Live DB Sync' : 'Reconnecting WS...';
    }
    return wsConnected
      ? `Connected | ${summary.activeSources} Active Sources`
      : 'Connecting...';
  }, [activeView, summary, activeProject, wsConnected]);

  const headerRight = useMemo(() => {
    if (activeView === 'projects') {
      return (
        <ProjectsHeaderControls
          searchQuery={projectSearch}
          onSearchChange={setProjectSearch}
          onOpenPresets={() => setPresetsDialogOpen(true)}
          onNewProject={() => setCreateDialogOpen(true)}
          onImportProject={() => setImportDialogOpen(true)}
        />
      );
    }
    if (activeView === 'datasources') {
      return (
        <DataSourcesHeaderControls
          searchQuery={sourceSearch}
          onSearchChange={setSourceSearch}
          onNewConnection={() => setCreateSourceTrigger((n) => n + 1)}
        />
      );
    }
    if (activeView === 'telemetry') {
      return (
        <TelemetryHeaderControls
          projects={projects}
          selectedProjectId={selectedProjectId}
          onSelectProject={(id) => setSelectedProjectId(id)}
          onRefresh={() => setTelemetryRefreshKey((k) => k + 1)}
        />
      );
    }
    if (activeView === 'deployment' && activeModel) {
      return (
        <span className="px-2.5 py-1 rounded-full bg-[#F8FAFC] border border-[#E2E8F0] text-[12px] font-medium text-[#334155] tabular-nums whitespace-nowrap">
          Model {activeModel.version} (Trained | {activeModel.accuracyPct}% Forecast Acc)
        </span>
      );
    }
    return null;
  }, [
    activeView,
    projectSearch,
    sourceSearch,
    projects,
    selectedProjectId,
    activeModel,
  ]);

  return (
    <FluentProvider theme={forecasticsTheme}>
      <AppShell
        activeView={activeView}
        onNavigate={setActiveView}
        breadcrumb={breadcrumb}
        headerRight={headerRight}
        statusPillText={statusPillText}
        statusHealthy={wsConnected}
      >
        {activeView === 'projects' && (
          <ProjectsView
            projects={projects}
            summary={summary}
            searchQuery={projectSearch}
            onSearchChange={setProjectSearch}
            onOpenCanvas={(id) => {
              setSelectedProjectId(id);
              setActiveView('canvas');
            }}
            onOpenDeploy={(id) => {
              setSelectedProjectId(id);
              setActiveView('deployment');
            }}
            onRefresh={refreshAll}
            createDialogOpen={createDialogOpen}
            onCreateDialogOpenChange={setCreateDialogOpen}
            importDialogOpen={importDialogOpen}
            onImportDialogOpenChange={setImportDialogOpen}
            presetsDialogOpen={presetsDialogOpen}
            onPresetsDialogOpenChange={setPresetsDialogOpen}
          />
        )}

        {activeView === 'canvas' && (
          <PipelineCanvasView
            project={activeProject}
            projects={projects}
            dataSources={dataSources}
            latestExecution={latestExecution}
            liveLogs={liveLogs}
            onSelectProject={setSelectedProjectId}
            onRefreshProjects={refreshAll}
            onNavigateDataSources={() => setActiveView('datasources')}
          />
        )}

        {activeView === 'datasources' && (
          <DataSourcesView
            dataSources={dataSources}
            projects={projects}
            searchQuery={sourceSearch}
            onRefresh={refreshAll}
            createModeTrigger={createSourceTrigger}
          />
        )}

        {activeView === 'deployment' && (
          <DeploymentView project={activeProject} onRefreshProjects={refreshAll} />
        )}

        {activeView === 'telemetry' && (
          <TelemetryView
            key={telemetryRefreshKey}
            project={activeProject}
            projects={projects}
            liveLogs={liveLogs}
            liveTraces={liveTraces}
            onSelectProject={setSelectedProjectId}
          />
        )}

        {activeView === 'settings' && (
          <SettingsView systemStatus={systemStatus} onRefresh={() => void refreshAll()} />
        )}
      </AppShell>
    </FluentProvider>
  );
}
