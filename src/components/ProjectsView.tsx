import React, { useMemo, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
  Label,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Select,
} from '@fluentui/react-components';
import {
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FolderOpen,
  Layers,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { createStarterForecastGraph } from '../data/nodeCatalog';
import {
  getCoveredCatalogBlockCount,
  getPresetBlockTypes,
  PROJECT_PRESETS,
  type ProjectPresetSpec,
} from '../data/projectPresets';
import { api } from '../lib/api';
import type {
  DashboardSummary,
  ProjectCategory,
  ProjectRecord,
} from '../types/foresense';

interface ProjectsViewProps {
  projects: ProjectRecord[];
  summary: DashboardSummary;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onOpenCanvas: (projectId: number) => void;
  onOpenDeploy: (projectId: number) => void;
  onRefresh: () => Promise<void>;
  createDialogOpen: boolean;
  onCreateDialogOpenChange: (open: boolean) => void;
  importDialogOpen: boolean;
  onImportDialogOpenChange: (open: boolean) => void;
  presetsDialogOpen: boolean;
  onPresetsDialogOpenChange: (open: boolean) => void;
}

const CATEGORIES: ProjectCategory[] = [
  'Climate & Weather',
  'Ambient & Environment',
  'Agriculture',
  'Urban & Smart City',
  'Hydrology',
];

const CATEGORY_BADGE_STYLES: Record<string, string> = {
  'Climate & Weather': 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]',
  'Ambient & Environment': 'bg-[#E6F4EA] text-[#107C41] border-[#BBF7D0]',
  Agriculture: 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]',
  'Urban & Smart City': 'bg-[#F3E8FF] text-[#6B21A8] border-[#E9D5FF]',
  Hydrology: 'bg-[#ECFEFF] text-[#0E7490] border-[#A5F3FC]',
};

const STATUS_BADGE_STYLES: Record<string, string> = {
  'Deployed API': 'bg-[#E6F4EA] text-[#107C41]',
  'ESP32-S3 Ready': 'bg-[#F0FDF4] text-[#15803D]',
  Experiment: 'bg-[#FFF4CE] text-[#9A6700]',
  Draft: 'bg-[#F1F5F9] text-[#475569]',
};

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'Updated just now';
  if (diffSec < 3600) return `Updated ${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `Updated ${Math.floor(diffSec / 3600)}h ago`;
  return `Updated ${Math.floor(diffSec / 86400)}d ago`;
}

const MiniForecastPreviewSvg: React.FC<{
  preview: NonNullable<ProjectRecord['forecastPreviewJson']>;
}> = ({ preview }) => {
  const hist = preview.historical.slice(-18);
  const fc = preview.forecast.slice(0, 10);
  const up = preview.upper.slice(0, 10);
  const lo = preview.lower.slice(0, 10);
  const allVals = [...hist, ...fc, ...up, ...lo];
  if (allVals.length < 2) return null;

  const min = Math.min(...allVals);
  const max = Math.max(...allVals);
  const span = Math.max(max - min, 1e-4);
  const totalPts = Math.max(1, hist.length + fc.length - 1);

  const toX = (idx: number) => (idx / totalPts) * 260;
  const toY = (v: number) => 36 - ((v - min) / span) * 28;

  const histPath = hist
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(v).toFixed(1)}`)
    .join(' ');

  const fcStartIdx = Math.max(0, hist.length - 1);
  const fcAnchor = hist[hist.length - 1] ?? fc[0] ?? 0;
  const fcPts = [fcAnchor, ...fc];
  const fcPath = fcPts
    .map(
      (v, i) =>
        `${i === 0 ? 'M' : 'L'} ${toX(fcStartIdx + i).toFixed(1)} ${toY(v).toFixed(1)}`,
    )
    .join(' ');

  let bandPath = '';
  if (up.length === fc.length && lo.length === fc.length && fc.length > 0) {
    const upperPts = [fcAnchor, ...up]
      .map((v, i) => `${toX(fcStartIdx + i).toFixed(1)},${toY(v).toFixed(1)}`)
      .join(' L ');
    const lowerPts = [fcAnchor, ...lo]
      .map((v, i) => `${toX(fcStartIdx + i).toFixed(1)},${toY(v).toFixed(1)}`)
      .reverse()
      .join(' L ');
    bandPath = `M ${upperPts} L ${lowerPts} Z`;
  }

  return (
    <svg viewBox="0 0 260 40" className="w-full h-full overflow-visible" preserveAspectRatio="none">
      {bandPath && <path d={bandPath} fill="rgba(22, 163, 74, 0.14)" />}
      <path d={histPath} fill="none" stroke="#64748B" strokeWidth="1.5" />
      {fc.length > 0 && (
        <path
          d={fcPath}
          fill="none"
          stroke="#16A34A"
          strokeWidth="1.6"
          strokeDasharray="3 2.5"
        />
      )}
    </svg>
  );
};

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  projects,
  summary,
  searchQuery,
  onSearchChange,
  onOpenCanvas,
  onOpenDeploy,
  onRefresh,
  createDialogOpen,
  onCreateDialogOpenChange,
  importDialogOpen,
  onImportDialogOpenChange,
  presetsDialogOpen,
  onPresetsDialogOpenChange,
}) => {
  const [activeFilter, setActiveFilter] = useState<string>('All');
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<ProjectCategory>('Climate & Weather');
  const [newFs, setNewFs] = useState('1');
  const [newWin, setNewWin] = useState('168');
  const [newWinUnit, setNewWinUnit] = useState('hrs');
  const [starterTemplate, setStarterTemplate] = useState<string>('starter');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [actionError, setActionError] = useState('');
  const [importJsonText, setImportJsonText] = useState('');
  const [presetCategory, setPresetCategory] = useState<string>('All');
  const [presetSearch, setPresetSearch] = useState('');
  const [creatingPresetId, setCreatingPresetId] = useState<string | null>(null);
  const [syncingPresets, setSyncingPresets] = useState(false);
  const [presetNotice, setPresetNotice] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const coverage = useMemo(() => getCoveredCatalogBlockCount(), []);
  const existingNames = useMemo(() => new Set(projects.map((p) => p.name)), [projects]);

  const filteredPresets = useMemo(() => {
    const q = presetSearch.trim().toLowerCase();
    return PROJECT_PRESETS.filter((preset) => {
      if (presetCategory !== 'All' && preset.category !== presetCategory) return false;
      if (!q) return true;
      const blocks = getPresetBlockTypes(preset).join(' ').toLowerCase();
      return (
        preset.name.toLowerCase().includes(q) ||
        preset.description.toLowerCase().includes(q) ||
        preset.modelSummary.toLowerCase().includes(q) ||
        blocks.includes(q)
      );
    });
  }, [presetCategory, presetSearch]);

  const filteredProjects = useMemo(() => {
    return projects.filter((p) => {
      const matchesSearch =
        !searchQuery.trim() ||
        p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        p.category.toLowerCase().includes(searchQuery.toLowerCase()) ||
        p.modelSummary.toLowerCase().includes(searchQuery.toLowerCase());

      if (!matchesSearch) return false;
      if (activeFilter === 'All') return true;
      if (activeFilter === 'Deployed') {
        return p.status === 'Deployed API' || p.status === 'ESP32-S3 Ready';
      }
      if (activeFilter === 'Draft/Experiment') {
        return p.status === 'Draft' || p.status === 'Experiment';
      }
      return p.category === activeFilter;
    });
  }, [projects, searchQuery, activeFilter]);

  const handleTemplateSelect = (value: string) => {
    setStarterTemplate(value);
    const matched = PROJECT_PRESETS.find((p) => p.id === value);
    if (matched) {
      setNewCategory(matched.category);
      setNewFs(String(matched.samplingRateHz));
      setNewWin(String(matched.windowSize));
      setNewWinUnit(matched.windowUnit);
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const matchedPreset = PROJECT_PRESETS.find((p) => p.id === starterTemplate);
    if (!newName.trim() && !matchedPreset) {
      setFormError('Project name is required.');
      return;
    }
    setSubmitting(true);
    setFormError('');
    try {
      let createdProjectId: number;
      if (matchedPreset) {
        const res = await api.createProjectFromPreset(
          matchedPreset.id,
          newName.trim() || undefined,
        );
        createdProjectId = res.project.id;
      } else {
        const graph =
          starterTemplate === 'starter' ? createStarterForecastGraph() : { nodes: [], edges: [] };
        const res = await api.createProject({
          name: newName.trim(),
          category: newCategory,
          status: 'Draft',
          samplingRateHz: Math.max(0.000001, Number(newFs) || 1),
          windowSize: Math.max(8, Number(newWin) || 168),
          windowUnit: newWinUnit.trim() || 'hrs',
          modelSummary:
            starterTemplate === 'starter' ? 'LSTM + Confidence Estimator' : 'Unconfigured',
          sourceLabel: starterTemplate === 'starter' ? 'MQTT Data Stream' : 'Unbound',
          nodesJson: graph.nodes,
          edgesJson: graph.edges,
        });
        createdProjectId = res.project.id;
      }
      setNewName('');
      onCreateDialogOpenChange(false);
      await onRefresh();
      onOpenCanvas(createdProjectId);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create project');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateFromPreset = async (preset: ProjectPresetSpec) => {
    setCreatingPresetId(preset.id);
    setPresetNotice('');
    setActionError('');
    try {
      const res = await api.createProjectFromPreset(preset.id);
      await onRefresh();
      onPresetsDialogOpenChange(false);
      onOpenCanvas(res.project.id);
    } catch (err) {
      setPresetNotice(err instanceof Error ? err.message : 'Failed creating project from preset');
    } finally {
      setCreatingPresetId(null);
    }
  };

  const handleSyncMissingPresets = async () => {
    setSyncingPresets(true);
    setPresetNotice('');
    try {
      const res = await api.syncMissingPresets();
      await onRefresh();
      setPresetNotice(
        res.createdCount > 0
          ? `Restored ${res.createdCount} missing preset project${res.createdCount > 1 ? 's' : ''} into workspace.`
          : `All ${res.totalPresets} preset projects are already active in your workspace.`,
      );
    } catch (err) {
      setPresetNotice(err instanceof Error ? err.message : 'Failed syncing missing presets');
    } finally {
      setSyncingPresets(false);
    }
  };

  const handleImportSubmit = async () => {
    setFormError('');
    setSubmitting(true);
    try {
      const parsed = JSON.parse(importJsonText);
      const res = await api.importProject(parsed);
      setImportJsonText('');
      onImportDialogOpenChange(false);
      await onRefresh();
      onOpenCanvas(res.project.id);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Invalid project JSON');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportProject = async (project: ProjectRecord) => {
    setActionError('');
    try {
      const detail = await api.getProject(project.id);
      const payload = {
        name: `${project.name}_Export`,
        category: project.category,
        samplingRateHz: project.samplingRateHz,
        windowSize: project.windowSize,
        windowUnit: project.windowUnit,
        modelSummary: project.modelSummary,
        sourceLabel: project.sourceLabel,
        nodesJson: detail.pipeline?.nodesJson || [],
        edgesJson: detail.pipeline?.edgesJson || [],
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${project.slug}.forecastics.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed exporting project');
    }
  };

  const handleDuplicate = async (project: ProjectRecord) => {
    setActionError('');
    try {
      const detail = await api.getProject(project.id);
      await api.createProject({
        name: `${project.name}_Copy`,
        category: project.category,
        status: 'Draft',
        samplingRateHz: project.samplingRateHz,
        windowSize: project.windowSize,
        windowUnit: project.windowUnit,
        modelSummary: project.modelSummary,
        sourceLabel: project.sourceLabel,
        nodesJson: detail.pipeline?.nodesJson || [],
        edgesJson: detail.pipeline?.edgesJson || [],
      });
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed duplicating project');
    }
  };

  const handleDelete = async (id: number) => {
    setActionError('');
    try {
      await api.deleteProject(id);
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed deleting project');
    }
  };

  const filterChips = [
    { key: 'All', label: `All (${projects.length})` },
    ...CATEGORIES.map((c) => ({ key: c, label: c })),
    { key: 'Deployed', label: 'Deployed' },
    { key: 'Draft/Experiment', label: 'Draft/Experiment' },
  ];

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
      {actionError && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12.5px]">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError('')}
            className="text-[11px] font-semibold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}
      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-[10px] px-4 py-3.5">
          <div className="text-[12px] font-medium text-[#64748B]">Total Projects</div>
          <div className="text-[28px] font-semibold text-[#0F172A] leading-tight mt-1 tabular-nums">
            {summary.totalProjects}
          </div>
          <div className="text-[12px] text-[#64748B] mt-1 tabular-nums">
            {summary.activeProjects} Active, {summary.draftProjects} Draft
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[10px] px-4 py-3.5">
          <div className="text-[12px] font-medium text-[#64748B]">Active API Deployments</div>
          <div className="text-[28px] font-semibold text-[#0F172A] leading-tight mt-1 tabular-nums">
            {summary.activeDeployments}
          </div>
          <div className="text-[12px] text-[#64748B] mt-1">Authenticated HTTP & MQTT</div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[10px] px-4 py-3.5">
          <div className="text-[12px] font-medium text-[#64748B]">ESP32 Firmware Targets</div>
          <div className="text-[28px] font-semibold text-[#0F172A] leading-tight mt-1 tabular-nums">
            {summary.esp32Targets}
          </div>
          <div className="text-[12px] text-[#64748B] mt-1">ESP32-S3 Vector & Xtensa LX6</div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[10px] px-4 py-3.5">
          <div className="text-[12px] font-medium text-[#64748B]">Configured Data Sources</div>
          <div className="text-[28px] font-semibold text-[#0F172A] leading-tight mt-1 tabular-nums">
            {summary.configuredSources}
          </div>
          <div className="text-[12px] text-[#64748B] mt-1">Modbus, Serial, MQTT, HTTP, CSV</div>
        </div>
      </div>

      {/* Category Filter Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {filterChips.map((chip) => {
          const active = activeFilter === chip.key;
          return (
            <button
              key={chip.key}
              type="button"
              onClick={() => setActiveFilter(chip.key)}
              className={`px-3.5 py-1.5 rounded-full text-[12px] font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[#15803D] text-white border-[#15803D]'
                  : 'bg-white text-[#334155] border-[#E2E8F0] hover:bg-[#F8FAFC]'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Project Grid or Real Empty State */}
      {filteredProjects.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-10 text-center max-w-2xl mx-auto mt-6">
          <div className="w-11 h-11 rounded-xl bg-[#F0FDF4] text-[#15803D] flex items-center justify-center mx-auto mb-3">
            <FolderOpen className="w-5 h-5" />
          </div>
          <h3 className="text-[16px] font-semibold text-[#0F172A]">
            {projects.length === 0 ? 'No Forecasting Pipelines Created Yet' : 'No Matching Projects'}
          </h3>
          <p className="text-[13px] text-[#64748B] mt-1.5 max-w-md mx-auto">
            {projects.length === 0
              ? 'Create a new signal forecasting project to assemble DSP preprocessing blocks, connect a live MQTT, Modbus, CSV, or Web Serial source, and train real edge models.'
              : 'Adjust your search query or category filter to view projects.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 mt-5">
            <Button
              appearance="primary"
              icon={<Layers className="w-4 h-4" />}
              onClick={() => onPresetsDialogOpenChange(true)}
            >
              Browse {PROJECT_PRESETS.length} Presets
            </Button>
            <Button
              appearance="outline"
              icon={<Plus className="w-4 h-4" />}
              onClick={() => onCreateDialogOpenChange(true)}
            >
              New Project
            </Button>
            <Button
              appearance="outline"
              icon={<Upload className="w-4 h-4" />}
              onClick={() => onImportDialogOpenChange(true)}
            >
              Import Project
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredProjects.map((project) => {
            const catStyle =
              CATEGORY_BADGE_STYLES[project.category] ||
              'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]';
            const statusStyle = STATUS_BADGE_STYLES[project.status] || STATUS_BADGE_STYLES['Draft'];

            return (
              <div
                key={project.id}
                className="bg-white border border-[#E2E8F0] rounded-[10px] p-4 flex flex-col justify-between gap-3 hover:border-[#CBD5E1] transition-colors"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3
                      className="text-[15px] font-semibold text-[#0F172A] truncate"
                      title={project.name}
                    >
                      {project.name}
                    </h3>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap shrink-0 ${statusStyle}`}
                    >
                      {project.status}
                    </span>
                  </div>

                  {/* Mini waveform or uncalibrated metadata strip */}
                  <div className="mt-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3 py-2 h-[52px] flex items-center justify-between">
                    {project.forecastPreviewJson &&
                    project.forecastPreviewJson.historical.length > 1 ? (
                      <MiniForecastPreviewSvg preview={project.forecastPreviewJson} />
                    ) : (
                      <>
                        <span className="font-mono text-[11px] text-[#475569] tabular-nums">
                          fs: {project.samplingRateHz} Hz | win: {project.windowSize}{' '}
                          {project.windowUnit}
                        </span>
                        <span className="text-[11px] text-[#64748B]">Unconfigured</span>
                      </>
                    )}
                  </div>

                  {/* Category / Source / Model tags */}
                  <div className="flex flex-wrap items-center gap-1.5 mt-3">
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-medium border ${catStyle}`}
                    >
                      {project.category}
                    </span>
                    <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-[#F1F5F9] text-[#475569]">
                      {project.sourceLabel}
                    </span>
                    <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-[#F1F5F9] text-[#475569]">
                      {project.modelSummary}
                    </span>
                  </div>
                </div>

                {/* Footer */}
                <div className="pt-2.5 border-t border-[#F1F5F9] flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#64748B]">
                    {formatRelativeTime(project.updatedAt)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenCanvas(project.id)}
                      className="px-2.5 py-1 rounded-md border border-[#E2E8F0] text-[12px] font-medium text-[#15803D] hover:bg-[#F0FDF4] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Open Canvas
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenDeploy(project.id)}
                      className="px-2.5 py-1 rounded-md border border-[#E2E8F0] text-[12px] font-medium text-[#334155] hover:bg-[#F8FAFC] transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap"
                    >
                      <Rocket className="w-3 h-3" />
                      Deploy
                    </button>
                    <Menu>
                      <MenuTrigger disableButtonEnhancement>
                        <button
                          type="button"
                          aria-label="Project Actions"
                          className="p-1.5 rounded-md border border-[#E2E8F0] text-[#64748B] hover:bg-[#F8FAFC] hover:text-[#0F172A] cursor-pointer"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>
                      </MenuTrigger>
                      <MenuPopover>
                        <MenuList>
                          <MenuItem
                            icon={<Copy className="w-3.5 h-3.5" />}
                            onClick={() => void handleDuplicate(project)}
                          >
                            Duplicate Project
                          </MenuItem>
                          <MenuItem
                            icon={<Download className="w-3.5 h-3.5" />}
                            onClick={() => void handleExportProject(project)}
                          >
                            Export JSON
                          </MenuItem>
                          <MenuItem
                            icon={<Trash2 className="w-3.5 h-3.5 text-[#D13438]" />}
                            onClick={() => void handleDelete(project.id)}
                          >
                            Delete Project
                          </MenuItem>
                        </MenuList>
                      </MenuPopover>
                    </Menu>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* New Project Modal */}
      <Dialog open={createDialogOpen} onOpenChange={(_, d) => onCreateDialogOpenChange(d.open)}>
        <DialogSurface>
          <form onSubmit={handleCreateProject}>
            <DialogBody>
              <DialogTitle>Create Forecasting Project</DialogTitle>
              <DialogContent className="space-y-3.5 pt-2">
                {formError && (
                  <div className="p-2.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-xs">
                    {formError}
                  </div>
                )}
                <div className="space-y-1">
                  <Label htmlFor="proj-name" required>
                    Project Name
                  </Label>
                  <Input
                    id="proj-name"
                    className="w-full"
                    placeholder="e.g., Weather_Station_Temperature_Forecast"
                    value={newName}
                    onChange={(_, d) => setNewName(d.value)}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="proj-cat">Domain Category</Label>
                    <Select
                      id="proj-cat"
                      value={newCategory}
                      onChange={(_, d) => setNewCategory(d.value as ProjectCategory)}
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="proj-tpl">Pipeline Initializer</Label>
                    <Select
                      id="proj-tpl"
                      value={starterTemplate}
                      onChange={(_, d) => handleTemplateSelect(d.value)}
                    >
                      <optgroup label="Default Starters">
                        <option value="starter">Standard Forecasting DAG (6 Nodes)</option>
                        <option value="blank">Blank Canvas</option>
                      </optgroup>
                      <optgroup
                        label={`${PROJECT_PRESETS.length} Full-Coverage Presets (${coverage.coveredBlocks}/${coverage.totalCatalogBlocks} Blocks)`}
                      >
                        {PROJECT_PRESETS.map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.name} — {preset.modelSummary}
                          </option>
                        ))}
                      </optgroup>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="proj-fs">Sampling Rate (Hz)</Label>
                    <Input
                      id="proj-fs"
                      type="number"
                      step="any"
                      value={newFs}
                      onChange={(_, d) => setNewFs(d.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="proj-win">Window Size</Label>
                    <Input
                      id="proj-win"
                      type="number"
                      value={newWin}
                      onChange={(_, d) => setNewWin(d.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="proj-unit">Window Unit</Label>
                    <Input
                      id="proj-unit"
                      value={newWinUnit}
                      onChange={(_, d) => setNewWinUnit(d.value)}
                    />
                  </div>
                </div>
              </DialogContent>
              <DialogActions>
                <Button appearance="secondary" onClick={() => onCreateDialogOpenChange(false)}>
                  Cancel
                </Button>
                <Button appearance="primary" type="submit" disabled={submitting}>
                  {submitting ? 'Creating...' : 'Create Project'}
                </Button>
              </DialogActions>
            </DialogBody>
          </form>
        </DialogSurface>
      </Dialog>

      {/* Import Project Modal */}
      <Dialog open={importDialogOpen} onOpenChange={(_, d) => onImportDialogOpenChange(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Import Forecastics Pipeline JSON</DialogTitle>
            <DialogContent className="space-y-3 pt-2">
              {formError && (
                <div className="p-2.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-xs">
                  {formError}
                </div>
              )}
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      setImportJsonText(await file.text());
                    }
                  }}
                />
                <Button
                  appearance="outline"
                  icon={<Upload className="w-4 h-4" />}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose .json File
                </Button>
              </div>
              <textarea
                rows={8}
                className="w-full rounded-md border border-[#CBD5E1] p-2.5 font-mono text-xs bg-[#F8FAFC] focus:outline-none focus:border-[#16A34A]"
                placeholder='{"name":"Imported_Pipeline","category":"Climate & Weather","nodesJson":[...],"edgesJson":[...]}'
                value={importJsonText}
                onChange={(e) => setImportJsonText(e.target.value)}
              />
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => onImportDialogOpenChange(false)}>
                Cancel
              </Button>
              <Button
                appearance="primary"
                disabled={submitting || !importJsonText.trim()}
                onClick={() => void handleImportSubmit()}
              >
                {submitting ? 'Importing...' : 'Import Pipeline'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      {/* Preset Pipeline Library Modal (20 Presets / 64 Node Blocks) */}
      <Dialog open={presetsDialogOpen} onOpenChange={(_, d) => onPresetsDialogOpenChange(d.open)}>
        <DialogSurface style={{ maxWidth: '1040px', width: '94vw' }}>
          <DialogBody>
            <DialogTitle>
              <div className="flex flex-wrap items-center justify-between gap-2 pr-4">
                <div className="flex items-center gap-2.5">
                  <Layers className="w-5 h-5 text-[#15803D]" />
                  <span>Preset Pipeline Library</span>
                  <span className="px-2.5 py-0.5 rounded-full bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D] text-[11px] font-semibold tabular-nums">
                    {PROJECT_PRESETS.length} Presets · {coverage.coveredBlocks}/
                    {coverage.totalCatalogBlocks} Node Blocks
                  </span>
                </div>
                <button
                  type="button"
                  disabled={syncingPresets}
                  onClick={() => void handleSyncMissingPresets()}
                  className="h-8 px-3 rounded-md border border-[#BBF7D0] bg-[#F0FDF4] hover:bg-[#DCFCE7] text-[#15803D] text-[12px] font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingPresets ? 'animate-spin' : ''}`} />
                  {syncingPresets ? 'Restoring...' : 'Restore Missing Presets'}
                </button>
              </div>
            </DialogTitle>
            <DialogContent className="space-y-3 pt-2">
              {presetNotice && (
                <div className="px-3 py-2 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D] text-[12px]">
                  {presetNotice}
                </div>
              )}

              {/* Search & Domain Filters */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {['All', ...CATEGORIES].map((cat) => {
                    const active = presetCategory === cat;
                    const count =
                      cat === 'All'
                        ? PROJECT_PRESETS.length
                        : PROJECT_PRESETS.filter((p) => p.category === cat).length;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setPresetCategory(cat)}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-medium border cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#15803D] text-white border-[#15803D]'
                            : 'bg-white text-[#334155] border-[#E2E8F0] hover:bg-[#F8FAFC]'
                        }`}
                      >
                        {cat} ({count})
                      </button>
                    );
                  })}
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    placeholder="Filter preset or block name..."
                    className="h-8 pl-8 pr-3 w-60 rounded-md border border-[#CBD5E1] bg-white text-[12px] text-[#0F172A] placeholder-[#94A3B8] focus:outline-none focus:border-[#16A34A]"
                  />
                </div>
              </div>

              {/* 2-Column Preset Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-[58vh] overflow-y-auto pr-1">
                {filteredPresets.map((preset) => {
                  const blocks = getPresetBlockTypes(preset);
                  const catStyle =
                    CATEGORY_BADGE_STYLES[preset.category] ||
                    'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]';
                  const isActiveInWorkspace = existingNames.has(preset.name);
                  const isBusy = creatingPresetId === preset.id;

                  return (
                    <div
                      key={preset.id}
                      className="bg-white border border-[#E2E8F0] rounded-lg p-3.5 flex flex-col justify-between gap-2.5 hover:border-[#86EFAC] transition-colors"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4
                              className="text-[13.5px] font-semibold text-[#0F172A] truncate"
                              title={preset.name}
                            >
                              {preset.name}
                            </h4>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1">
                              <span
                                className={`px-2 py-0.5 rounded text-[10.5px] font-medium border ${catStyle}`}
                              >
                                {preset.category}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#475569] text-[10.5px] font-mono inline-flex items-center gap-1">
                                <Cpu className="w-2.5 h-2.5" />
                                {preset.targetMcu}
                              </span>
                              {isActiveInWorkspace && (
                                <span className="px-1.5 py-0.5 rounded bg-[#E6F4EA] text-[#107C41] text-[10.5px] font-medium inline-flex items-center gap-1">
                                  <CheckCircle2 className="w-2.5 h-2.5" />
                                  In Workspace
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <p className="text-[12px] text-[#475569] leading-relaxed">
                          {preset.description}
                        </p>

                        <div className="flex flex-wrap items-center gap-1">
                          {blocks.map((bt) => (
                            <span
                              key={bt}
                              className="px-1.5 py-0.5 rounded bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[10px] text-[#334155]"
                            >
                              {bt}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-[#F1F5F9] flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-[#64748B] tabular-nums truncate">
                          {preset.sourceLabel} · win {preset.windowSize} {preset.windowUnit} · H+
                          {preset.horizonSteps}
                        </span>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleCreateFromPreset(preset)}
                          className="h-7 px-3 rounded-md bg-[#15803D] hover:bg-[#166534] text-white text-[11.5px] font-medium cursor-pointer whitespace-nowrap disabled:opacity-60"
                        >
                          {isBusy ? 'Creating...' : 'Use Preset'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => onPresetsDialogOpenChange(false)}>
                Close
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};

export const ProjectsHeaderControls: React.FC<{
  searchQuery: string;
  onSearchChange: (v: string) => void;
  onOpenPresets: () => void;
  onNewProject: () => void;
  onImportProject: () => void;
}> = ({ searchQuery, onSearchChange, onOpenPresets, onNewProject, onImportProject }) => (
  <div className="flex items-center gap-2">
    <div className="relative hidden md:block">
      <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="text"
        value={searchQuery}
        onChange={(e) => onSearchChange(e.target.value)}
        placeholder="Search projects..."
        className="h-8 pl-8 pr-3 w-52 rounded-md border border-[#CBD5E1] bg-white text-[12px] text-[#0F172A] placeholder-[#94A3B8] focus:outline-none focus:border-[#16A34A]"
      />
    </div>
    <button
      type="button"
      onClick={onOpenPresets}
      className="h-8 px-3 rounded-md border border-[#BBF7D0] bg-[#F0FDF4] hover:bg-[#DCFCE7] text-[#15803D] text-[12px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
    >
      <Layers className="w-3.5 h-3.5" />
      Presets ({PROJECT_PRESETS.length})
    </button>
    <button
      type="button"
      onClick={onNewProject}
      className="h-8 px-3 rounded-md bg-[#15803D] hover:bg-[#166534] text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
    >
      <Plus className="w-3.5 h-3.5" />
      New Project
    </button>
    <button
      type="button"
      onClick={onImportProject}
      className="h-8 px-3 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#334155] text-[12px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
    >
      <Upload className="w-3.5 h-3.5" />
      Import Project
    </button>
  </div>
);
