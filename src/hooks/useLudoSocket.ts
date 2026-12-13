import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FramePreviewPayload,
  LiveAiAnalysisPayload,
  RuntimeStatusPayload,
} from '../types/ludo';

export type SocketConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface FrameAckPayload {
  seq: number;
  accepted: boolean;
  duplicateSkipped?: boolean;
  recommendedFps?: number;
  recommendedJpegQuality?: number;
}

interface UseLudoSocketOptions {
  token: string | null;
  onStatusUpdate: (status: RuntimeStatusPayload) => void;
  onFramePreview?: (frame: FramePreviewPayload) => void;
  onAiAnalysis?: (analysis: LiveAiAnalysisPayload) => void;
  onFrameAck?: (ack: FrameAckPayload) => void;
  onSocketError?: (message: string) => void;
}

export function useLudoSocket({
  token,
  onStatusUpdate,
  onFramePreview,
  onAiAnalysis,
  onFrameAck,
  onSocketError,
}: UseLudoSocketOptions) {
  const [socketState, setSocketState] = useState<SocketConnectionState>('disconnected');
  const [hasConnectedOnce, setHasConnectedOnce] = useState(false);
  const [lastPingMs, setLastPingMs] = useState<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);
  const attemptRef = useRef(0);
  const unmountedRef = useRef(false);

  const onStatusRef = useRef(onStatusUpdate);
  onStatusRef.current = onStatusUpdate;
  const onFrameRef = useRef(onFramePreview);
  onFrameRef.current = onFramePreview;
  const onAnalysisRef = useRef(onAiAnalysis);
  onAnalysisRef.current = onAiAnalysis;
  const onAckRef = useRef(onFrameAck);
  onAckRef.current = onFrameAck;
  const onErrorRef = useRef(onSocketError);
  onErrorRef.current = onSocketError;

  const cleanupTimers = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (pingIntervalRef.current !== null) {
      window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
  }, []);

  const connect = useCallback(() => {
    if (!token || unmountedRef.current) return;

    cleanupTimers();
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    setSocketState(attemptRef.current > 0 ? 'reconnecting' : 'connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'auth',
          token,
          clientType: 'dashboard',
        })
      );
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as {
          type: string;
          payload?: unknown;
          clientTimestamp?: number | null;
          message?: string;
          seq?: number;
          accepted?: boolean;
          duplicateSkipped?: boolean;
          recommendedFps?: number;
          recommendedJpegQuality?: number;
        };

        if (msg.type === 'auth:ok') {
          attemptRef.current = 0;
          setHasConnectedOnce(true);
          setSocketState('connected');
          const authPayload = msg.payload as { status?: RuntimeStatusPayload } | undefined;
          if (authPayload?.status) {
            onStatusRef.current(authPayload.status);
          }

          pingIntervalRef.current = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
            }
          }, 15000);
          ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
        } else if (msg.type === 'status:update' && msg.payload) {
          onStatusRef.current(msg.payload as RuntimeStatusPayload);
        } else if (msg.type === 'frame:preview' && msg.payload) {
          onFrameRef.current?.(msg.payload as FramePreviewPayload);
        } else if (msg.type === 'ai:analysis' && msg.payload) {
          onAnalysisRef.current?.(msg.payload as LiveAiAnalysisPayload);
        } else if (msg.type === 'frame:ack' && typeof msg.seq === 'number') {
          onAckRef.current?.({
            seq: msg.seq,
            accepted: Boolean(msg.accepted),
            duplicateSkipped: msg.duplicateSkipped,
            recommendedFps: msg.recommendedFps,
            recommendedJpegQuality: msg.recommendedJpegQuality,
          });
        } else if (msg.type === 'pong' && typeof msg.clientTimestamp === 'number') {
          setLastPingMs(Math.max(1, Date.now() - msg.clientTimestamp));
        } else if (msg.type === 'auth:error' || msg.type === 'error' || msg.type === 'frame:error') {
          onErrorRef.current?.(msg.message || 'WebSocket protocol error');
        }
      } catch {
        onErrorRef.current?.('Received malformed message from WebSocket server');
      }
    };

    ws.onclose = () => {
      cleanupTimers();
      wsRef.current = null;
      if (unmountedRef.current || !token) {
        setSocketState('disconnected');
        return;
      }
      attemptRef.current += 1;
      const delay = Math.min(15000, 1000 * Math.pow(1.6, attemptRef.current));
      setSocketState('reconnecting');
      reconnectTimerRef.current = window.setTimeout(() => {
        connect();
      }, delay);
    };

    ws.onerror = () => {
      // onclose handles reconnection
    };
  }, [cleanupTimers, token]);

  useEffect(() => {
    unmountedRef.current = false;
    if (token) {
      connect();
    } else {
      cleanupTimers();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      setSocketState('disconnected');
      setHasConnectedOnce(false);
      setLastPingMs(null);
    }

    return () => {
      unmountedRef.current = true;
      cleanupTimers();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [token, connect, cleanupTimers]);

  const requestSync = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'status:request' }));
    }
  }, []);

  const sendJson = useCallback((payload: Record<string, unknown>): boolean => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const sendBinary = useCallback((data: Blob | ArrayBuffer): boolean => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(data);
      return true;
    }
    return false;
  }, []);

  return {
    socketState,
    hasConnectedOnce,
    lastPingMs,
    requestSync,
    sendJson,
    sendBinary,
    reconnect: connect,
  };
}
