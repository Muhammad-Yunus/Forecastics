import { useEffect, useRef, useState } from 'react';
import type {
  ForecastExecutionResult,
  SystemTraceRecord,
  TelemetryLogRecord,
} from '../types/foresense';

interface WsHandlers {
  onTelemetryLog?: (log: TelemetryLogRecord) => void;
  onPipelineExecution?: (exec: ForecastExecutionResult) => void;
  onSystemTrace?: (trace: SystemTraceRecord) => void;
}

export function useForeSenseWebSocket(handlers: WsHandlers) {
  const [connected, setConnected] = useState(false);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        setConnected(true);
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data as string) as {
            event: string;
            payload?: unknown;
          };
          if (msg.event === 'telemetry:log' && msg.payload) {
            handlersRef.current.onTelemetryLog?.(msg.payload as TelemetryLogRecord);
          } else if (msg.event === 'pipeline:execution' && msg.payload) {
            handlersRef.current.onPipelineExecution?.(msg.payload as ForecastExecutionResult);
          } else if (msg.event === 'system:trace' && msg.payload) {
            handlersRef.current.onSystemTrace?.(msg.payload as SystemTraceRecord);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (!disposed) {
          reconnectTimer = setTimeout(connect, 2500);
        }
      };

      ws.onerror = () => {
        setConnected(false);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, []);

  return { wsConnected: connected };
}
