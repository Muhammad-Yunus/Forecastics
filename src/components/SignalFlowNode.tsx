import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpRight,
  AudioWaveform,
  BarChart2,
  BarChart3,
  Bell,
  Binary,
  CloudSun,
  Compass,
  Cpu,
  Droplets,
  FileText,
  Filter,
  Gauge,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Hash,
  Hourglass,
  Layers,
  LineChart,
  Maximize2,
  Minimize2,
  Network,
  Radio,
  RefreshCw,
  Scale,
  Scissors,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sigma,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Spline,
  Target,
  Thermometer,
  TrendingUp,
  Usb,
  Waves,
  Wind,
} from 'lucide-react';
import type { PipelineNodeData } from '../types/foresense';

export const BlockIcon: React.FC<{
  category: PipelineNodeData['category'];
  blockType: string;
  variant?: 'node' | 'catalog';
  className?: string;
}> = ({ category, blockType, variant = 'node', className = 'w-3.5 h-3.5 shrink-0' }) => {
  const tone = (nodeColor: string) =>
    variant === 'catalog'
      ? `${className} text-[#475569] group-hover:text-[#15803D] transition-colors`
      : `${className} ${nodeColor}`;

  if (category === 'sources') {
    const c = tone('text-[#15803D]');
    switch (blockType) {
      case 'mqtt_stream':
        return <Thermometer className={c} />;
      case 'web_serial':
        return <Usb className={c} />;
      case 'weather_api_stream':
        return <CloudSun className={c} />;
      case 'open_meteo_air_quality':
        return <Wind className={c} />;
      case 'open_meteo_hydrology':
        return <Droplets className={c} />;
      case 'http_in':
        return <Radio className={c} />;
      case 'csv_replay':
        return <FileText className={c} />;
      case 'modbus_tcp':
        return <Server className={c} />;
      default:
        return <Radio className={c} />;
    }
  }

  if (category === 'preprocessing') {
    const c = tone('text-[#475569]');
    switch (blockType) {
      case 'sliding_window':
        return <Filter className={c} />;
      case 'dc_offset_removal':
        return <ArrowDownToLine className={c} />;
      case 'linear_detrend':
        return <TrendingUp className={c} />;
      case 'seasonal_detrend':
        return <LineChart className={c} />;
      case 'first_difference':
        return <GitCommitHorizontal className={c} />;
      case 'second_difference':
        return <ArrowUpRight className={c} />;
      case 'moving_average_fir':
        return <Waves className={c} />;
      case 'ema_lowpass':
        return <Activity className={c} />;
      case 'butterworth_lowpass':
        return <AudioWaveform className={c} />;
      case 'highpass_diff_filter':
        return <SlidersHorizontal className={c} />;
      case 'bandpass_biquad':
        return <Sliders className={c} />;
      case 'notch_biquad':
        return <Minimize2 className={c} />;
      case 'savitzky_golay':
        return <Spline className={c} />;
      case 'gaussian_filter':
        return <Bell className={c} />;
      case 'median_filter':
        return <Layers className={c} />;
      case 'hampel_despiker':
        return <ShieldAlert className={c} />;
      case 'kalman_1d':
        return <Compass className={c} />;
      case 'anti_alias_decimator':
        return <Gauge className={c} />;
      case 'signal_resampler':
        return <Scale className={c} />;
      case 'minmax_scaler':
        return <Maximize2 className={c} />;
      case 'zscore_scaler':
        return <Hourglass className={c} />;
      case 'robust_iqr_scaler':
        return <Sigma className={c} />;
      case 'log1p_transform':
        return <Binary className={c} />;
      case 'boxcox_transform':
        return <Sparkles className={c} />;
      case 'winsorize_clipper':
        return <Scissors className={c} />;
      case 'ewma_volatility':
        return <BarChart2 className={c} />;
      case 'fft_band_energy':
        return <BarChart3 className={c} />;
      case 'autocorrelation_lag':
        return <RefreshCw className={c} />;
      default:
        return <Filter className={c} />;
    }
  }

  if (category === 'forecasting') {
    const c = tone('text-[#15803D]');
    switch (blockType) {
      case 'lstm_forecast':
        return <Cpu className={c} />;
      case 'gru_forecast':
        return <RefreshCw className={c} />;
      case 'patchtst_transformer':
        return <Hash className={c} />;
      case 'prophet_forecast':
        return <TrendingUp className={c} />;
      case 'auto_arima':
        return <LineChart className={c} />;
      case 'sarimax_ridge':
        return <Waves className={c} />;
      case 'holt_winters_ets':
        return <Spline className={c} />;
      case 'theta_forecaster':
        return <Compass className={c} />;
      case 'deepar_predictor':
        return <Sparkles className={c} />;
      case 'temporal_cnn':
        return <Network className={c} />;
      case 'knn_pattern_forecast':
        return <GitBranch className={c} />;
      case 'elm_neural_net':
        return <Binary className={c} />;
      case 'svr_rbf_kernel':
        return <Target className={c} />;
      case 'quantile_gradient_boost':
        return <Layers className={c} />;
      case 'ensemble_blender':
        return <GitMerge className={c} />;
      case 'confidence_estimator':
        return <ShieldCheck className={c} />;
      default:
        return <Cpu className={c} />;
    }
  }

  switch (blockType) {
    case 'live_forecast_scope':
      return <Activity className={tone('text-[#107C41]')} />;
    case 'conformal_interval_calibrator':
      return <ShieldCheck className={tone('text-[#107C41]')} />;
    case 'residual_drift_monitor':
    case 'ewma_anomaly_detector':
    case 'page_hinkley_drift':
      return <AlertTriangle className={tone('text-[#B45309]')} />;
    case 'zscore_spike_detector':
    case 'iqr_tukey_fence':
    case 'threshold_alert':
      return <ShieldAlert className={tone('text-[#B45309]')} />;
    case 'horizon_clipper':
      return <Scissors className={tone('text-[#475569]')} />;
    case 'forecast_smoother':
      return <Sliders className={tone('text-[#475569]')} />;
    case 'peak_trough_analyzer':
    case 'prediction_metrics_evaluator':
      return <BarChart3 className={tone('text-[#475569]')} />;
    default:
      return <AlertTriangle className={tone('text-[#B45309]')} />;
  }
};

const NodeIcon: React.FC<{ category: PipelineNodeData['category']; blockType: string }> = ({
  category,
  blockType,
}) => <BlockIcon category={category} blockType={blockType} variant="node" />;

const InlineNodeSparkline: React.FC<{
  waveform?: number[];
  forecastOverlay?: number[];
  upperBound?: number[];
  lowerBound?: number[];
  anomalyIndices?: number[];
  category: PipelineNodeData['category'];
}> = ({ waveform, forecastOverlay, upperBound, lowerBound, anomalyIndices, category }) => {
  const hist = waveform && waveform.length > 1 ? waveform : [];
  const fc = forecastOverlay && forecastOverlay.length > 0 ? forecastOverlay : [];
  const up = upperBound && upperBound.length === fc.length ? upperBound : [];
  const lo = lowerBound && lowerBound.length === fc.length ? lowerBound : [];
  const anomalies = anomalyIndices && anomalyIndices.length > 0 ? anomalyIndices : [];

  const all = [...hist, ...fc, ...up, ...lo];
  if (all.length < 2) {
    return (
      <div className="h-9 rounded bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-center text-[10px] text-[#94A3B8]">
        Awaiting signal stream
      </div>
    );
  }

  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = Math.max(max - min, 1e-4);
  const totalCount = Math.max(1, hist.length + fc.length - 1);

  const toX = (i: number) => 4 + (i / totalCount) * 168;
  const toY = (v: number) => 30 - ((v - min) / span) * 24;

  const histPath = hist
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(v).toFixed(1)}`)
    .join(' ');

  const fcStart = Math.max(0, hist.length - 1);
  const anchor = hist[hist.length - 1] ?? fc[0] ?? 0;
  const fcFull = [anchor, ...fc];
  const fcPath = fcFull
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${toX(fcStart + i).toFixed(1)} ${toY(v).toFixed(1)}`)
    .join(' ');

  let bandPath = '';
  if (up.length > 0 && lo.length > 0) {
    const uPts = [anchor, ...up]
      .map((v, i) => `${toX(fcStart + i).toFixed(1)},${toY(v).toFixed(1)}`)
      .join(' L ');
    const lPts = [anchor, ...lo]
      .map((v, i) => `${toX(fcStart + i).toFixed(1)},${toY(v).toFixed(1)}`)
      .reverse()
      .join(' L ');
    bandPath = `M ${uPts} L ${lPts} Z`;
  }

  const strokeColor =
    category === 'forecasting' ? '#DC2626' : category === 'sources' ? '#15803D' : '#475569';

  return (
    <div className="h-9 rounded bg-[#F8FAFC] border border-[#E2E8F0] px-1">
      <svg viewBox="0 0 176 34" className="w-full h-full">
        {bandPath && <path d={bandPath} fill="rgba(22, 163, 74, 0.16)" />}
        <path d={histPath} fill="none" stroke={strokeColor} strokeWidth="1.4" />
        {fc.length > 0 && (
          <path
            d={fcPath}
            fill="none"
            stroke="#16A34A"
            strokeWidth="1.4"
            strokeDasharray="2.5 2"
          />
        )}
        {anomalies.map((idx) => {
          if (idx < 0 || idx >= hist.length) return null;
          return (
            <circle
              key={idx}
              cx={toX(idx).toFixed(1)}
              cy={toY(hist[idx]).toFixed(1)}
              r="2.4"
              fill="#D13438"
              stroke="#FFFFFF"
              strokeWidth="0.7"
            />
          );
        })}
      </svg>
    </div>
  );
};

export const SignalFlowNode: React.FC<NodeProps> = ({ data, selected }) => {
  const nodeData = data as unknown as PipelineNodeData;
  const showTarget = nodeData.category !== 'sources';
  const showSource = nodeData.blockType !== 'live_forecast_scope';
  const statusText = nodeData.statusText || '';
  const isUnconnected = /unconnected/i.test(statusText);
  const isAlert =
    /drift|outlier|ewma|breach|alert|change point|z-spike/i.test(statusText) ||
    (nodeData.anomalyIndices && nodeData.anomalyIndices.length > 0);
  const isDetectorBlock =
    nodeData.blockType === 'residual_drift_monitor' ||
    nodeData.blockType === 'ewma_anomaly_detector' ||
    nodeData.blockType === 'page_hinkley_drift' ||
    nodeData.blockType === 'zscore_spike_detector' ||
    nodeData.blockType === 'iqr_tukey_fence' ||
    nodeData.blockType === 'threshold_alert' ||
    nodeData.blockType === 'conformal_interval_calibrator' ||
    nodeData.blockType === 'horizon_clipper' ||
    nodeData.blockType === 'peak_trough_analyzer' ||
    nodeData.blockType === 'prediction_metrics_evaluator' ||
    nodeData.blockType === 'live_forecast_scope';

  return (
    <div
      className={`w-[215px] rounded-[10px] bg-white border transition-shadow ${
        selected
          ? 'border-[#16A34A] ring-2 ring-[#16A34A]/20 shadow-sm'
          : isAlert
            ? 'border-[#FECACA] shadow-[0_1px_2px_rgba(209,52,56,0.08)]'
            : 'border-[#CBD5E1] shadow-[0_1px_2px_rgba(15,23,42,0.05)]'
      }`}
    >
      {showTarget && <Handle type="target" position={Position.Left} />}

      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <NodeIcon category={nodeData.category} blockType={nodeData.blockType} />
            <span className="text-[12px] font-semibold text-[#0F172A] truncate">
              {nodeData.label}
            </span>
          </div>
          {nodeData.anomalyIndices && nodeData.anomalyIndices.length > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-[#FEF2F2] text-[#D13438] text-[9.5px] font-semibold shrink-0 tabular-nums">
              {nodeData.anomalyIndices.length}
            </span>
          )}
        </div>

        <div
          className={`text-[10.5px] truncate font-mono ${
            isUnconnected
              ? 'text-[#9A6700]'
              : isAlert
                ? 'text-[#D13438]'
                : 'text-[#64748B]'
          }`}
          title={statusText || nodeData.subtitle || nodeData.blockType}
        >
          {statusText || nodeData.subtitle || nodeData.blockType}
        </div>

        <InlineNodeSparkline
          waveform={nodeData.waveform}
          forecastOverlay={nodeData.forecastOverlay}
          upperBound={nodeData.upperBound}
          lowerBound={nodeData.lowerBound}
          anomalyIndices={nodeData.anomalyIndices}
          category={nodeData.category}
        />

        {isDetectorBlock && (
          <div
            className={`flex items-center justify-center gap-1 py-0.5 rounded text-[10.5px] font-medium ${
              isUnconnected
                ? 'bg-[#FFF4CE] text-[#9A6700]'
                : isAlert
                  ? 'bg-[#FEF2F2] text-[#D13438]'
                  : 'bg-[#E6F4EA] text-[#107C41]'
            }`}
          >
            <span className="truncate px-1">
              {isUnconnected
                ? 'Unconnected Input'
                : isAlert
                  ? statusText || `${nodeData.anomalyIndices?.length || 0} Anomalies Detected`
                  : nodeData.blockType === 'live_forecast_scope'
                    ? nodeData.forecastOverlay?.length
                      ? 'Normal Forecast'
                      : 'Scope Ready'
                    : nodeData.waveform?.length
                      ? statusText || 'Nominal Bounds'
                      : 'Detector Ready'}
            </span>
          </div>
        )}
      </div>

      {showSource && <Handle type="source" position={Position.Right} />}
    </div>
  );
};
