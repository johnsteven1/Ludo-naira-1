import crypto from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import {
  extractBearerFromHeader,
  verifyBearerToken,
  type AuthenticatedUser,
  type ClientType,
} from '../security/auth.ts';
import { writeSystemLog } from '../logging/logger.ts';
import {
  createGameSession,
  getActiveGameSession,
  transitionGameSession,
  type GameSessionRecord,
  type GameSessionState,
} from '../sessions/stateMachine.ts';
import {
  IsolatedFrameBuffer,
  type StoredFrameSnapshot,
  type StreamMetricsSnapshot,
} from '../vision/frameBuffer.ts';
import { analyzeLudoScreenFrame } from '../vision/ludoAnalyzer.ts';
import {
  evaluateBestLudoMove,
  type BoardAnalysisResult,
  type StrategyEvaluation,
} from '../strategy/ludoEngine.ts';

export type NetworkQuality = 'excellent' | 'good' | 'fair' | 'poor' | 'unknown';
export type MobilePlatform = 'android' | 'ios';
export type CaptureSourcePlatform = 'android' | 'ios' | 'browser' | 'camera';

export interface LiveAiAnalysisPayload {
  frameSeq: number;
  analyzedAt: number;
  ludoDetected: boolean;
  boardRecognized: boolean;
  analysisStatus:
    | 'IDLE'
    | 'SEARCHING_FOR_LUDO'
    | 'LUDO_DETECTED'
    | 'BOARD_RECOGNIZED'
    | 'YOUR_TURN'
    | 'OPPONENT_TURN'
    | 'RECOMMENDATION_AVAILABLE'
    | 'GAME_COMPLETED'
    | 'ERROR';
  board: BoardAnalysisResult | null;
  strategy: StrategyEvaluation | null;
  errorMessage: string | null;
}

export interface ConnectedDeviceSnapshot {
  id: string;
  platform: MobilePlatform;
  deviceName: string;
  deviceModel: string | null;
  androidVersion: string | null;
  osVersion: string | null;
  status: 'connected' | 'disconnected';
  networkQuality: NetworkQuality;
  latencyMs: number | null;
  screenSharingActive: boolean;
  screenWidth: number | null;
  screenHeight: number | null;
  lastFrameSeq: number;
  lastFrameAt: number | null;
  lastHeartbeatAt: number;
  connectedAt: number;
}

export interface UserRuntimeStatus {
  dashboardClients: number;
  mobileConnected: boolean;
  mobileDevice: ConnectedDeviceSnapshot | null;
  androidConnected: boolean;
  androidDevice: ConnectedDeviceSnapshot | null;
  screenSharingActive: boolean;
  capturePending: boolean;
  aiAnalyzing: boolean;
  capturePlatform: CaptureSourcePlatform | null;
  captureDeviceName: string | null;
  sessionState: GameSessionState;
  activeSession: GameSessionRecord | null;
  streamMetrics: StreamMetricsSnapshot;
  latestAnalysis: LiveAiAnalysisPayload | null;
}

interface ManagedClient {
  connectionId: string;
  socket: WebSocket;
  user: AuthenticatedUser;
  clientType: ClientType;
  deviceId: string | null;
  deviceName: string;
  deviceModel: string | null;
  osVersion: string | null;
  networkQuality: NetworkQuality;
  latencyMs: number | null;
  captureRequested: boolean;
  captureMode: 'camera' | 'screen';
  hasVerifiedFrames: boolean;
  screenSharingActive: boolean;
  screenWidth: number | null;
  screenHeight: number | null;
  lastFrameSeq: number;
  lastFrameAt: number | null;
  connectedAt: number;
  lastHeartbeatAt: number;
  lastPreviewBroadcastAt: number;
}

interface IncomingWsMessage {
  type: string;
  token?: string;
  clientType?: ClientType;
  platform?: MobilePlatform;
  source?: string;
  captureMode?: 'camera' | 'screen';
  cvBoardVisible?: boolean;
  deviceName?: string;
  deviceModel?: string;
  androidVersion?: string;
  osVersion?: string;
  screenWidth?: number;
  screenHeight?: number;
  latencyMs?: number;
  networkQuality?: NetworkQuality;
  screenSharingActive?: boolean;
  seq?: number;
  timestamp?: number;
  capturedAt?: number;
  format?: string;
  dataBase64?: string;
  frameBase64?: string;
  width?: number;
  height?: number;
}

const AUTH_TIMEOUT_MS = 6000;
const PREVIEW_BROADCAST_INTERVAL_MS = 250;
const AI_ANALYSIS_COOLDOWN_MS = 1800;

export class ConnectionManager {
  private readonly wss: WebSocketServer;
  private readonly db: DatabaseSync;
  private readonly frameBuffer = new IsolatedFrameBuffer();
  private readonly clientsByUser = new Map<string, Map<string, ManagedClient>>();
  private readonly latestAnalysisByUser = new Map<string, LiveAiAnalysisPayload>();
  private readonly analysisInFlight = new Map<string, boolean>();
  private readonly lastAnalysisAt = new Map<string, number>();
  private readonly lastAnalyzedSha = new Map<string, string>();
  private readonly heartbeatCheckTimer: NodeJS.Timeout;

  constructor(httpServer: HttpServer, db: DatabaseSync) {
    this.db = db;
    this.wss = new WebSocketServer({
      server: httpServer,
      path: '/ws',
      maxPayload: 2 * 1024 * 1024,
    });

    this.wss.on('connection', (socket, req) => {
      this.handleNewConnection(socket, req);
    });

    this.wss.on('error', (err) => {
      writeSystemLog(this.db, {
        severity: 'error',
        component: 'ws',
        message: 'WebSocket server error',
        details: { error: err.message },
      });
    });

    this.heartbeatCheckTimer = setInterval(() => {
      this.pruneStaleConnections();
    }, 15000);
  }

  public close(): void {
    clearInterval(this.heartbeatCheckTimer);
    for (const userClients of this.clientsByUser.values()) {
      for (const client of userClients.values()) {
        client.socket.close(1001, 'Server shutting down');
      }
    }
    this.clientsByUser.clear();
    this.wss.close();
  }

  public getLatestFrame(userId: string) {
    return this.frameBuffer.getLatestFrame(userId);
  }

  public sendMobileCommand(
    userId: string,
    command: 'start_screen_share' | 'stop_screen_share'
  ): { dispatched: boolean; platform: MobilePlatform | null } {
    const userClients = this.clientsByUser.get(userId);
    if (!userClients) return { dispatched: false, platform: null };

    for (const client of userClients.values()) {
      if (
        (client.clientType === 'android' || client.clientType === 'ios') &&
        client.socket.readyState === WebSocket.OPEN
      ) {
        const platform: MobilePlatform = client.clientType === 'ios' ? 'ios' : 'android';
        if (command === 'start_screen_share') {
          client.captureRequested = true;
        }
        client.socket.send(
          JSON.stringify({
            type:
              command === 'start_screen_share'
                ? 'command:start_screen_share'
                : 'command:stop_screen_share',
            timestamp: Date.now(),
          })
        );
        this.broadcastStatusToUser(userId);
        return { dispatched: true, platform };
      }
    }
    return { dispatched: false, platform: null };
  }

  public getUserStatus(userId: string): UserRuntimeStatus {
    const userClients = this.clientsByUser.get(userId);
    let dashboardClients = 0;
    let activeMobile: ManagedClient | null = null;
    let activeBrowserCapture: ManagedClient | null = null;

    if (userClients) {
      for (const client of userClients.values()) {
        if (client.socket.readyState !== WebSocket.OPEN) continue;
        if (client.clientType === 'dashboard') {
          dashboardClients += 1;
          if (client.hasVerifiedFrames || client.captureRequested) {
            activeBrowserCapture = client;
          }
        } else if (client.clientType === 'android' || client.clientType === 'ios') {
          activeMobile = client;
        }
      }
    }

    const activeSession = getActiveGameSession(this.db, userId);
    const mobileConnected = activeMobile !== null;
    const captureClient =
      activeMobile && (activeMobile.hasVerifiedFrames || activeMobile.captureRequested)
        ? activeMobile
        : activeBrowserCapture ?? activeMobile;

    // Strictly false until real JPEG frames have been ingested by the backend
    const screenSharingActive = Boolean(captureClient && captureClient.hasVerifiedFrames);
    const capturePending = Boolean(
      captureClient && captureClient.captureRequested && !captureClient.hasVerifiedFrames
    );

    let capturePlatform: CaptureSourcePlatform | null = null;
    if (captureClient && (captureClient.hasVerifiedFrames || captureClient.captureRequested)) {
      capturePlatform =
        captureClient.clientType === 'ios'
          ? 'ios'
          : captureClient.clientType === 'android'
            ? 'android'
            : captureClient.captureMode === 'camera'
              ? 'camera'
              : 'browser';
    }

    let sessionState: GameSessionState = 'DISCONNECTED';
    if (mobileConnected || screenSharingActive || capturePending) {
      sessionState = activeSession ? activeSession.state : 'CONNECTED';
    } else if (activeSession) {
      sessionState = activeSession.state;
    }

    const deviceSnapshot: ConnectedDeviceSnapshot | null = activeMobile
      ? {
          id: activeMobile.deviceId ?? activeMobile.connectionId,
          platform: activeMobile.clientType === 'ios' ? 'ios' : 'android',
          deviceName: activeMobile.deviceName,
          deviceModel: activeMobile.deviceModel,
          androidVersion: activeMobile.clientType === 'android' ? activeMobile.osVersion : null,
          osVersion: activeMobile.osVersion,
          status: 'connected',
          networkQuality: activeMobile.networkQuality,
          latencyMs: activeMobile.latencyMs,
          screenSharingActive: activeMobile.hasVerifiedFrames,
          screenWidth: activeMobile.screenWidth,
          screenHeight: activeMobile.screenHeight,
          lastFrameSeq: activeMobile.lastFrameSeq,
          lastFrameAt: activeMobile.lastFrameAt,
          lastHeartbeatAt: activeMobile.lastHeartbeatAt,
          connectedAt: activeMobile.connectedAt,
        }
      : null;

    return {
      dashboardClients,
      mobileConnected,
      mobileDevice: deviceSnapshot,
      androidConnected: mobileConnected,
      androidDevice: deviceSnapshot,
      screenSharingActive,
      capturePending,
      aiAnalyzing: Boolean(this.analysisInFlight.get(userId)),
      capturePlatform,
      captureDeviceName: captureClient ? captureClient.deviceName : null,
      sessionState,
      activeSession,
      streamMetrics: this.frameBuffer.getMetrics(userId),
      latestAnalysis: this.latestAnalysisByUser.get(userId) ?? null,
    };
  }

  public broadcastStatusToUser(userId: string): void {
    const status = this.getUserStatus(userId);
    this.sendToUser(userId, {
      type: 'status:update',
      timestamp: Date.now(),
      payload: status,
    });
  }

  public sendToUser(
    userId: string,
    message: Record<string, unknown>,
    targetClientType?: ClientType
  ): void {
    const userClients = this.clientsByUser.get(userId);
    if (!userClients) return;
    const serialized = JSON.stringify(message);
    for (const client of userClients.values()) {
      if (targetClientType && client.clientType !== targetClientType) continue;
      if (client.socket.readyState === WebSocket.OPEN) {
        client.socket.send(serialized);
      }
    }
  }

  private handleNewConnection(socket: WebSocket, req: IncomingMessage): void {
    const headerToken = extractBearerFromHeader(req.headers.authorization);
    let authenticatedClient: ManagedClient | null = null;
    let authTimer: NodeJS.Timeout | null = null;

    const finalizeAuth = (
      user: AuthenticatedUser,
      meta?: {
        clientType?: ClientType;
        deviceName?: string;
        deviceModel?: string;
        osVersion?: string;
        screenWidth?: number;
        screenHeight?: number;
      }
    ) => {
      if (authTimer) {
        clearTimeout(authTimer);
        authTimer = null;
      }
      const clientType = meta?.clientType ?? user.clientType;
      authenticatedClient = this.registerClient(socket, user, {
        clientType,
        deviceName: meta?.deviceName,
        deviceModel: meta?.deviceModel,
        osVersion: meta?.osVersion,
        screenWidth: meta?.screenWidth,
        screenHeight: meta?.screenHeight,
      });

      socket.send(
        JSON.stringify({
          type: 'auth:ok',
          timestamp: Date.now(),
          payload: {
            connectionId: authenticatedClient.connectionId,
            clientType: authenticatedClient.clientType,
            status: this.getUserStatus(user.id),
          },
        })
      );

      if (clientType === 'dashboard') {
        const latest = this.frameBuffer.getLatestFrame(user.id);
        if (latest) {
          socket.send(
            JSON.stringify({
              type: 'frame:preview',
              timestamp: Date.now(),
              payload: {
                seq: latest.seq,
                capturedAt: latest.capturedAt,
                receivedAt: latest.receivedAt,
                width: latest.width,
                height: latest.height,
                byteLength: latest.byteLength,
                platform: latest.platform,
                dataUrl: latest.base64DataUrl,
                metrics: this.frameBuffer.getMetrics(user.id),
              },
            })
          );
        }
        const latestAnalysis = this.latestAnalysisByUser.get(user.id);
        if (latestAnalysis) {
          socket.send(
            JSON.stringify({
              type: 'ai:analysis',
              timestamp: Date.now(),
              payload: latestAnalysis,
            })
          );
        }
      }

      this.broadcastStatusToUser(user.id);
    };

    if (headerToken) {
      const user = verifyBearerToken(this.db, headerToken);
      if (!user) {
        writeSystemLog(this.db, {
          severity: 'warn',
          component: 'ws',
          message: 'Rejected WebSocket connection with invalid bearer header',
        });
        socket.close(4401, 'Unauthorized');
        return;
      }
      const platformHeader =
        typeof req.headers['x-device-platform'] === 'string'
          ? req.headers['x-device-platform'].toLowerCase()
          : '';
      const resolvedClientType: ClientType =
        platformHeader === 'ios'
          ? 'ios'
          : platformHeader === 'android'
            ? 'android'
            : user.clientType;

      const deviceNameHeader =
        typeof req.headers['x-device-name'] === 'string'
          ? req.headers['x-device-name']
          : undefined;
      const deviceModelHeader =
        typeof req.headers['x-device-model'] === 'string'
          ? req.headers['x-device-model']
          : undefined;
      const osVerHeader =
        typeof req.headers['x-os-version'] === 'string'
          ? req.headers['x-os-version']
          : typeof req.headers['x-android-version'] === 'string'
            ? req.headers['x-android-version']
            : undefined;

      finalizeAuth(user, {
        clientType: resolvedClientType,
        deviceName: deviceNameHeader,
        deviceModel: deviceModelHeader,
        osVersion: osVerHeader,
      });
    } else {
      authTimer = setTimeout(() => {
        if (!authenticatedClient && socket.readyState === WebSocket.OPEN) {
          socket.send(
            JSON.stringify({ type: 'auth:error', message: 'Authentication timeout' })
          );
          socket.close(4401, 'Authentication timeout');
        }
      }, AUTH_TIMEOUT_MS);
    }

    socket.on('message', (raw: RawData, isBinary: boolean) => {
      if (isBinary) {
        if (!authenticatedClient) {
          socket.send(JSON.stringify({ type: 'auth:error', message: 'Authenticate first' }));
          return;
        }
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
        this.handleBinaryFrame(authenticatedClient, buf);
        return;
      }

      let msg: IncomingWsMessage;
      try {
        msg = JSON.parse(raw.toString()) as IncomingWsMessage;
      } catch {
        socket.send(JSON.stringify({ type: 'error', message: 'Malformed JSON payload' }));
        return;
      }

      if (!authenticatedClient) {
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const user = verifyBearerToken(this.db, msg.token);
          if (!user) {
            writeSystemLog(this.db, {
              severity: 'warn',
              component: 'ws',
              message: 'Rejected WebSocket auth handshake token',
            });
            socket.send(JSON.stringify({ type: 'auth:error', message: 'Invalid session token' }));
            socket.close(4401, 'Invalid session token');
            return;
          }
          const resolvedType: ClientType =
            msg.clientType === 'ios' || msg.platform === 'ios'
              ? 'ios'
              : msg.clientType === 'android' || msg.platform === 'android'
                ? 'android'
                : user.clientType;

          finalizeAuth(user, {
            clientType: resolvedType,
            deviceName: typeof msg.deviceName === 'string' ? msg.deviceName.slice(0, 80) : undefined,
            deviceModel:
              typeof msg.deviceModel === 'string' ? msg.deviceModel.slice(0, 80) : undefined,
            osVersion:
              typeof msg.osVersion === 'string'
                ? msg.osVersion.slice(0, 32)
                : typeof msg.androidVersion === 'string'
                  ? msg.androidVersion.slice(0, 32)
                  : undefined,
            screenWidth: typeof msg.screenWidth === 'number' ? msg.screenWidth : undefined,
            screenHeight: typeof msg.screenHeight === 'number' ? msg.screenHeight : undefined,
          });
          return;
        }
        socket.send(JSON.stringify({ type: 'auth:error', message: 'Authenticate first' }));
        return;
      }

      this.handleAuthenticatedMessage(authenticatedClient, msg);
    });

    socket.on('close', () => {
      if (authTimer) clearTimeout(authTimer);
      if (authenticatedClient) {
        this.unregisterClient(authenticatedClient);
      }
    });

    socket.on('error', (err) => {
      if (authTimer) clearTimeout(authTimer);
      writeSystemLog(this.db, {
        userId: authenticatedClient?.user.id ?? null,
        severity: 'error',
        component: 'ws',
        message: 'Client WebSocket error',
        details: { error: err.message },
      });
    });
  }

  private registerClient(
    socket: WebSocket,
    user: AuthenticatedUser,
    meta: {
      clientType: ClientType;
      deviceName?: string;
      deviceModel?: string;
      osVersion?: string;
      screenWidth?: number;
      screenHeight?: number;
    }
  ): ManagedClient {
    const connectionId = crypto.randomUUID();
    const now = Date.now();
    const isMobile = meta.clientType === 'android' || meta.clientType === 'ios';
    const deviceId = isMobile ? crypto.randomUUID() : null;
    const defaultLabel =
      meta.clientType === 'ios'
        ? 'iPhone'
        : meta.clientType === 'android'
          ? 'Android Phone'
          : 'Browser Screen';
    const deviceName = meta.deviceName?.trim() || defaultLabel;

    if (!this.clientsByUser.has(user.id)) {
      this.clientsByUser.set(user.id, new Map());
    }
    const userMap = this.clientsByUser.get(user.id)!;

    if (isMobile) {
      const platform: MobilePlatform = meta.clientType === 'ios' ? 'ios' : 'android';
      for (const existing of userMap.values()) {
        if (existing.clientType === 'android' || existing.clientType === 'ios') {
          existing.socket.close(4000, 'Replaced by newer mobile companion session');
          this.unregisterClient(existing, false);
        }
      }

      this.db
        .prepare(
          `INSERT INTO device_connections
           (id, user_id, device_name, device_model, android_version, os_version, platform, client_type, status, network_quality, screen_width, screen_height, last_heartbeat_at, connected_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'connected', 'unknown', ?, ?, ?, ?)`
        )
        .run(
          deviceId!,
          user.id,
          deviceName,
          meta.deviceModel ?? null,
          platform === 'android' ? meta.osVersion ?? null : null,
          meta.osVersion ?? null,
          platform,
          platform,
          meta.screenWidth ?? null,
          meta.screenHeight ?? null,
          now,
          now
        );

      const active = getActiveGameSession(this.db, user.id);
      if (!active) {
        createGameSession(this.db, user.id, deviceId, platform, 'CONNECTED');
      } else {
        transitionGameSession(
          this.db,
          active.id,
          user.id,
          'CONNECTED',
          `${platform.toUpperCase()} device "${deviceName}" connected`
        );
      }

      writeSystemLog(this.db, {
        userId: user.id,
        severity: 'info',
        component: platform,
        message: `${platform.toUpperCase()} device connected: ${deviceName}`,
      });
    } else {
      writeSystemLog(this.db, {
        userId: user.id,
        severity: 'info',
        component: 'ws',
        message: 'Dashboard client connected to real-time channel',
      });
    }

    const client: ManagedClient = {
      connectionId,
      socket,
      user,
      clientType: meta.clientType,
      deviceId,
      deviceName,
      deviceModel: meta.deviceModel ?? null,
      osVersion: meta.osVersion ?? null,
      networkQuality: 'unknown',
      latencyMs: null,
      captureRequested: false,
      captureMode: 'screen',
      hasVerifiedFrames: false,
      screenSharingActive: false,
      screenWidth: meta.screenWidth ?? null,
      screenHeight: meta.screenHeight ?? null,
      lastFrameSeq: 0,
      lastFrameAt: null,
      connectedAt: now,
      lastHeartbeatAt: now,
      lastPreviewBroadcastAt: 0,
    };

    userMap.set(connectionId, client);
    return client;
  }

  private unregisterClient(client: ManagedClient, broadcast = true): void {
    const userMap = this.clientsByUser.get(client.user.id);
    if (!userMap || !userMap.has(client.connectionId)) return;
    userMap.delete(client.connectionId);
    if (userMap.size === 0) {
      this.clientsByUser.delete(client.user.id);
    }

    const now = Date.now();
    const isMobile = client.clientType === 'android' || client.clientType === 'ios';
    const wasStreaming = client.hasVerifiedFrames || client.captureRequested;

    if (isMobile && client.deviceId) {
      const platform = client.clientType === 'ios' ? 'ios' : 'android';
      this.frameBuffer.clearUserFrames(client.user.id);
      this.latestAnalysisByUser.delete(client.user.id);
      this.lastAnalyzedSha.delete(client.user.id);

      this.db
        .prepare(
          `UPDATE device_connections SET status = 'disconnected', disconnected_at = ? WHERE id = ?`
        )
        .run(now, client.deviceId);

      const active = getActiveGameSession(this.db, client.user.id);
      if (active && active.state !== 'SESSION_ENDED' && active.state !== 'GAME_COMPLETED') {
        transitionGameSession(
          this.db,
          active.id,
          client.user.id,
          'DISCONNECTED',
          `${platform.toUpperCase()} device "${client.deviceName}" disconnected`
        );
      }

      writeSystemLog(this.db, {
        userId: client.user.id,
        severity: 'warn',
        component: platform,
        message: `${platform.toUpperCase()} device disconnected: ${client.deviceName}`,
      });
    } else if (wasStreaming) {
      this.frameBuffer.clearUserFrames(client.user.id);
      this.latestAnalysisByUser.delete(client.user.id);
      this.lastAnalyzedSha.delete(client.user.id);
      const active = getActiveGameSession(this.db, client.user.id);
      if (active && active.state !== 'SESSION_ENDED' && active.state !== 'GAME_COMPLETED') {
        transitionGameSession(
          this.db,
          active.id,
          client.user.id,
          'DISCONNECTED',
          'Browser screen-sharing connection closed'
        );
      }
    }

    if (broadcast) {
      this.broadcastStatusToUser(client.user.id);
    }
  }

  private handleBinaryFrame(client: ManagedClient, buffer: Buffer): void {
    const now = Date.now();
    client.lastHeartbeatAt = now;
    const nextSeq = client.lastFrameSeq + 1;
    this.processJpegFrame(client, {
      seq: nextSeq,
      capturedAt: now,
      jpegBuffer: buffer,
    });
  }

  private handleAuthenticatedMessage(client: ManagedClient, msg: IncomingWsMessage): void {
    const now = Date.now();
    client.lastHeartbeatAt = now;
    const isMobile = client.clientType === 'android' || client.clientType === 'ios';
    const platform: MobilePlatform = client.clientType === 'ios' ? 'ios' : 'android';

    switch (msg.type) {
      case 'ping':
      case 'device:heartbeat': {
        const quality = isValidNetworkQuality(msg.networkQuality)
          ? msg.networkQuality
          : client.networkQuality;
        const latencyMs =
          typeof msg.latencyMs === 'number' && Number.isFinite(msg.latencyMs) && msg.latencyMs >= 0
            ? Math.round(msg.latencyMs)
            : client.latencyMs;

        client.networkQuality = quality;
        client.latencyMs = latencyMs;

        if (isMobile && client.deviceId) {
          this.db
            .prepare(
              `UPDATE device_connections
               SET network_quality = ?, latency_ms = ?, last_heartbeat_at = ?
               WHERE id = ?`
            )
            .run(quality, latencyMs, now, client.deviceId);
        }

        client.socket.send(
          JSON.stringify({
            type: 'pong',
            timestamp: now,
            clientTimestamp: msg.timestamp ?? null,
          })
        );

        if (isMobile) {
          this.broadcastStatusToUser(client.user.id);
        }
        break;
      }

      case 'status:request': {
        client.socket.send(
          JSON.stringify({
            type: 'status:update',
            timestamp: now,
            payload: this.getUserStatus(client.user.id),
          })
        );
        break;
      }

      case 'screen:sharing_started': {
        client.captureRequested = true;
        if (!isMobile) {
          client.captureMode =
            msg.captureMode === 'camera' || msg.source === 'camera' ? 'camera' : 'screen';
        }
        // Keep screenSharingActive false until a real JPEG frame is actually verified
        client.screenSharingActive = client.hasVerifiedFrames;
        if (typeof msg.screenWidth === 'number') client.screenWidth = msg.screenWidth;
        if (typeof msg.screenHeight === 'number') client.screenHeight = msg.screenHeight;
        if (!isMobile && typeof msg.deviceName === 'string' && msg.deviceName.trim()) {
          client.deviceName = msg.deviceName.trim().slice(0, 80);
        }

        const sourcePlatform: CaptureSourcePlatform =
          client.clientType === 'ios'
            ? 'ios'
            : client.clientType === 'android'
              ? 'android'
              : client.captureMode === 'camera'
                ? 'camera'
                : 'browser';
        const sourceLabel =
          sourcePlatform === 'camera'
            ? 'CAMERA'
            : sourcePlatform === 'browser'
              ? 'BROWSER'
              : sourcePlatform.toUpperCase();
        let active = getActiveGameSession(this.db, client.user.id);
        if (!active) {
          active = createGameSession(
            this.db,
            client.user.id,
            client.deviceId,
            sourcePlatform,
            'WAITING_FOR_SCREEN_SHARE'
          );
        } else {
          active =
            transitionGameSession(
              this.db,
              active.id,
              client.user.id,
              'WAITING_FOR_SCREEN_SHARE',
              `Awaiting first live frame from ${sourceLabel}`
            ) ?? active;
        }

        writeSystemLog(this.db, {
          userId: client.user.id,
          sessionId: active.id,
          severity: 'info',
          component: isMobile ? platform : 'ws',
          message: `${sourceLabel} requested live capture start; awaiting first verified frame`,
        });

        this.broadcastStatusToUser(client.user.id);
        break;
      }

      case 'screen:sharing_stopped': {
        client.captureRequested = false;
        client.hasVerifiedFrames = false;
        client.screenSharingActive = false;
        client.lastFrameSeq = 0;
        this.frameBuffer.clearUserFrames(client.user.id);
        this.latestAnalysisByUser.delete(client.user.id);
        this.lastAnalyzedSha.delete(client.user.id);

        const sourceLabel = isMobile ? platform.toUpperCase() : 'BROWSER';
        const active = getActiveGameSession(this.db, client.user.id);
        if (active) {
          transitionGameSession(
            this.db,
            active.id,
            client.user.id,
            'SESSION_ENDED',
            `${sourceLabel} screen sharing stopped`
          );
        }
        this.broadcastStatusToUser(client.user.id);
        break;
      }

      case 'screen:frame': {
        const rawBase64 = msg.dataBase64 ?? msg.frameBase64;
        if (typeof rawBase64 !== 'string' || rawBase64.length === 0) {
          client.socket.send(
            JSON.stringify({
              type: 'frame:error',
              seq: msg.seq ?? null,
              message: 'Missing base64 JPEG payload (dataBase64)',
            })
          );
          return;
        }

        const cleanedBase64 = rawBase64.replace(/^data:image\/jpe?g;base64,/i, '');
        const jpegBuffer = Buffer.from(cleanedBase64, 'base64');
        const seq =
          typeof msg.seq === 'number' && Number.isInteger(msg.seq) && msg.seq > 0
            ? msg.seq
            : client.lastFrameSeq + 1;
        const capturedAt =
          typeof msg.capturedAt === 'number'
            ? msg.capturedAt
            : typeof msg.timestamp === 'number'
              ? msg.timestamp
              : now;

        if (!isMobile && (msg.captureMode === 'camera' || msg.source === 'camera')) {
          client.captureMode = 'camera';
        }

        this.processJpegFrame(client, {
          seq,
          capturedAt,
          jpegBuffer,
          width: msg.width,
          height: msg.height,
          cvBoardVisible: msg.cvBoardVisible,
        });
        break;
      }

      default: {
        client.socket.send(
          JSON.stringify({
            type: 'error',
            message: `Unsupported WebSocket message type: ${String(msg.type)}`,
          })
        );
      }
    }
  }

  private processJpegFrame(
    client: ManagedClient,
    input: {
      seq: number;
      capturedAt: number;
      jpegBuffer: Buffer;
      width?: number;
      height?: number;
      cvBoardVisible?: boolean;
    }
  ): void {
    const now = Date.now();
    const isMobile = client.clientType === 'android' || client.clientType === 'ios';
    const platform: MobilePlatform = client.clientType === 'ios' ? 'ios' : 'android';
    const sourcePlatform: CaptureSourcePlatform = isMobile
      ? platform
      : client.captureMode === 'camera'
        ? 'camera'
        : 'browser';
    let active = getActiveGameSession(this.db, client.user.id);
    if (!active) {
      active = createGameSession(
        this.db,
        client.user.id,
        client.deviceId,
        sourcePlatform,
        'WAITING_FOR_SCREEN_SHARE'
      );
    }

    if (input.seq <= client.lastFrameSeq) {
      this.db
        .prepare(
          `UPDATE game_sessions SET total_frames_dropped = total_frames_dropped + 1, updated_at = ? WHERE id = ?`
        )
        .run(now, active.id);
      client.socket.send(
        JSON.stringify({
          type: 'frame:ack',
          seq: input.seq,
          accepted: false,
          reason: 'Out-of-order or stale frame sequence',
          timestamp: now,
        })
      );
      return;
    }

    try {
      const result = this.frameBuffer.ingestFrame({
        userId: client.user.id,
        sessionId: active.id,
        deviceId: client.deviceId ?? client.connectionId,
        platform: sourcePlatform,
        seq: input.seq,
        capturedAt: input.capturedAt,
        jpegBuffer: input.jpegBuffer,
        reportedWidth: input.width,
        reportedHeight: input.height,
      });

      const isFirstVerifiedFrame = !client.hasVerifiedFrames;
      client.captureRequested = true;
      client.hasVerifiedFrames = true;
      client.screenSharingActive = true;
      client.lastFrameSeq = input.seq;
      client.lastFrameAt = now;
      if (result.snapshot.width) client.screenWidth = result.snapshot.width;
      if (result.snapshot.height) client.screenHeight = result.snapshot.height;

      if (isFirstVerifiedFrame) {
        transitionGameSession(
          this.db,
          active.id,
          client.user.id,
          'SCREEN_SHARING',
          'First live screen frame verified by backend'
        );
        transitionGameSession(
          this.db,
          active.id,
          client.user.id,
          'SEARCHING_FOR_LUDO',
          'Inspecting live frames for Ludo Naira'
        );
        this.broadcastStatusToUser(client.user.id);
      }

      if (isMobile && client.deviceId) {
        this.db
          .prepare(
            `UPDATE device_connections
             SET last_frame_seq = ?, last_frame_at = ?, screen_width = ?, screen_height = ?
             WHERE id = ?`
          )
          .run(
            input.seq,
            now,
            client.screenWidth,
            client.screenHeight,
            client.deviceId
          );
      }

      if (result.accepted) {
        this.db
          .prepare(
            `UPDATE game_sessions SET total_frames_received = total_frames_received + 1, updated_at = ? WHERE id = ?`
          )
          .run(now, active.id);
      }

      const adaptive = this.getAdaptiveTargets(client.user.id, client.networkQuality);

      client.socket.send(
        JSON.stringify({
          type: 'frame:ack',
          seq: input.seq,
          accepted: result.accepted,
          duplicateSkipped: result.isDuplicate,
          width: result.snapshot.width,
          height: result.snapshot.height,
          byteLength: result.snapshot.byteLength,
          measuredFps: result.metrics.fps,
          recommendedFps: adaptive.targetFps,
          recommendedJpegQuality: adaptive.jpegQuality,
          timestamp: now,
        })
      );

      if (
        result.accepted &&
        now - client.lastPreviewBroadcastAt >= PREVIEW_BROADCAST_INTERVAL_MS
      ) {
        client.lastPreviewBroadcastAt = now;
        this.sendToUser(
          client.user.id,
          {
            type: 'frame:preview',
            timestamp: now,
            payload: {
              seq: result.snapshot.seq,
              capturedAt: result.snapshot.capturedAt,
              receivedAt: result.snapshot.receivedAt,
              width: result.snapshot.width,
              height: result.snapshot.height,
              byteLength: result.snapshot.byteLength,
              platform: sourcePlatform,
              dataUrl: result.snapshot.base64DataUrl,
              metrics: result.metrics,
            },
          },
          'dashboard'
        );
      }

      if (result.accepted && input.cvBoardVisible !== false) {
        this.maybeScheduleAiAnalysis(
          client.user.id,
          active.id,
          result.snapshot,
          client.captureMode
        );
      }
    } catch (err) {
      this.db
        .prepare(
          `UPDATE game_sessions SET total_frames_dropped = total_frames_dropped + 1, updated_at = ? WHERE id = ?`
        )
        .run(now, active.id);

      const message = err instanceof Error ? err.message : 'Invalid JPEG frame payload';
      writeSystemLog(this.db, {
        userId: client.user.id,
        sessionId: active.id,
        severity: 'warn',
        component: isMobile ? platform : 'ws',
        message: `Rejected malformed screen frame #${input.seq}: ${message}`,
      });

      client.socket.send(
        JSON.stringify({
          type: 'frame:error',
          seq: input.seq,
          message,
          timestamp: now,
        })
      );
    }
  }

  private maybeScheduleAiAnalysis(
    userId: string,
    sessionId: string,
    snapshot: StoredFrameSnapshot,
    captureMode: 'camera' | 'screen' = 'screen'
  ): void {
    if (this.analysisInFlight.get(userId)) return;
    if (this.lastAnalyzedSha.get(userId) === snapshot.sha256) return;
    const now = Date.now();
    if (now - (this.lastAnalysisAt.get(userId) ?? 0) < AI_ANALYSIS_COOLDOWN_MS) return;

    this.analysisInFlight.set(userId, true);
    this.lastAnalysisAt.set(userId, now);
    this.lastAnalyzedSha.set(userId, snapshot.sha256);
    this.broadcastStatusToUser(userId);

    void this.runAiAnalysis(userId, sessionId, snapshot, captureMode).finally(() => {
      this.analysisInFlight.set(userId, false);
      this.broadcastStatusToUser(userId);
    });
  }

  private async runAiAnalysis(
    userId: string,
    sessionId: string,
    snapshot: StoredFrameSnapshot,
    captureMode: 'camera' | 'screen' = 'screen'
  ): Promise<void> {
    try {
      const board = await analyzeLudoScreenFrame(snapshot.jpegBuffer, { captureMode });
      const strategy = evaluateBestLudoMove(board);
      const now = Date.now();

      let nextState: GameSessionState = 'SEARCHING_FOR_LUDO';
      let analysisStatus: LiveAiAnalysisPayload['analysisStatus'] = 'SEARCHING_FOR_LUDO';

      if (!board.isLudoNairaScreen) {
        nextState = 'SEARCHING_FOR_LUDO';
        analysisStatus = 'SEARCHING_FOR_LUDO';
      } else if (board.gamePhase === 'GAME_OVER' || board.winner) {
        nextState = 'GAME_COMPLETED';
        analysisStatus = 'GAME_COMPLETED';
      } else if (board.gamePhase === 'LOBBY_OR_MENU') {
        nextState = 'LUDO_DETECTED';
        analysisStatus = 'LUDO_DETECTED';
      } else if (!board.boardRecognized) {
        nextState = 'DETECTING_BOARD';
        analysisStatus = 'LUDO_DETECTED';
      } else if (strategy.hasRecommendation && strategy.recommendedMove) {
        nextState = 'RECOMMENDATION_AVAILABLE';
        analysisStatus = 'RECOMMENDATION_AVAILABLE';
      } else if (board.isUserTurn) {
        nextState = 'YOUR_TURN';
        analysisStatus = 'YOUR_TURN';
      } else {
        nextState = 'OPPONENT_TURN';
        analysisStatus = 'OPPONENT_TURN';
      }

      const active = getActiveGameSession(this.db, userId);
      if (active && active.id === sessionId && active.state !== nextState) {
        transitionGameSession(
          this.db,
          sessionId,
          userId,
          nextState,
          board.sceneSummary || `AI status updated: ${analysisStatus}`
        );
      }

      if (board.boardRecognized) {
        const snapshotId = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO board_snapshots (id, session_id, frame_seq, captured_at, board_json, confidence, source)
             VALUES (?, ?, ?, ?, ?, ?, 'gemini')`
          )
          .run(
            snapshotId,
            sessionId,
            snapshot.seq,
            snapshot.capturedAt,
            JSON.stringify(board),
            board.boardConfidence
          );

        if (strategy.hasRecommendation && strategy.recommendedMove) {
          const rec = strategy.recommendedMove;
          this.db
            .prepare(
              `INSERT INTO recommendations (
                 id, session_id, snapshot_id, active_player, dice_value,
                 recommended_token, recommended_destination, alternatives_json,
                 explanation, board_confidence, recommendation_confidence, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              crypto.randomUUID(),
              sessionId,
              snapshotId,
              rec.color,
              board.diceValue,
              rec.tokenId,
              `${rec.toZone}:${rec.toProgress}`,
              JSON.stringify(strategy.alternatives),
              rec.shortExplanation,
              board.boardConfidence,
              strategy.confidence,
              now
            );

          this.db
            .prepare(
              `UPDATE game_sessions SET total_recommendations = total_recommendations + 1, active_player = ?, updated_at = ? WHERE id = ?`
            )
            .run(rec.color, now, sessionId);
        }
      }

      const payload: LiveAiAnalysisPayload = {
        frameSeq: snapshot.seq,
        analyzedAt: now,
        ludoDetected: board.isLudoNairaScreen,
        boardRecognized: board.boardRecognized,
        analysisStatus,
        board,
        strategy,
        errorMessage: null,
      };

      this.latestAnalysisByUser.set(userId, payload);
      this.sendToUser(userId, {
        type: 'ai:analysis',
        timestamp: now,
        payload,
      });
    } catch (err) {
      const now = Date.now();
      const rawMessage = err instanceof Error ? err.message : 'AI board analysis failed';
      writeSystemLog(this.db, {
        userId,
        sessionId,
        severity: 'error',
        component: 'gemini',
        message: `Live frame analysis error: ${rawMessage}`,
      });

      const userFriendlyError = rawMessage.includes('GEMINI_API_KEY')
        ? 'AI vision key is not configured in Settings > Secrets.'
        : rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')
          ? 'AI analysis rate limit reached; retrying shortly.'
          : rawMessage.includes('Unable to process input image')
            ? 'Waiting for a clearer screen image...'
            : 'Unable to analyze current screen frame; retrying on next frame.';

      const payload: LiveAiAnalysisPayload = {
        frameSeq: snapshot.seq,
        analyzedAt: now,
        ludoDetected: false,
        boardRecognized: false,
        analysisStatus: 'ERROR',
        board: null,
        strategy: null,
        errorMessage: userFriendlyError,
      };
      this.latestAnalysisByUser.set(userId, payload);
      this.sendToUser(userId, {
        type: 'ai:analysis',
        timestamp: now,
        payload,
      });
    }
  }

  private getAdaptiveTargets(
    userId: string,
    networkQuality: NetworkQuality
  ): { targetFps: number; jpegQuality: number } {
    const settings = this.db
      .prepare(`SELECT target_fps, jpeg_quality FROM user_settings WHERE user_id = ?`)
      .get(userId) as { target_fps: number; jpeg_quality: number } | undefined;

    let targetFps = settings?.target_fps ?? 2.0;
    let jpegQuality = settings?.jpeg_quality ?? 75;

    if (networkQuality === 'poor') {
      targetFps = Math.min(targetFps, 1.0);
      jpegQuality = Math.min(jpegQuality, 55);
    } else if (networkQuality === 'fair') {
      targetFps = Math.min(targetFps, 1.5);
      jpegQuality = Math.min(jpegQuality, 65);
    }

    return { targetFps, jpegQuality };
  }

  private pruneStaleConnections(): void {
    const cutoff = Date.now() - 60000;
    for (const userMap of this.clientsByUser.values()) {
      for (const client of userMap.values()) {
        const isMobile = client.clientType === 'android' || client.clientType === 'ios';
        if (
          client.socket.readyState !== WebSocket.OPEN ||
          (isMobile && client.lastHeartbeatAt < cutoff)
        ) {
          writeSystemLog(this.db, {
            userId: client.user.id,
            severity: 'warn',
            component: 'ws',
            message: `Pruned stale ${client.clientType} connection (${client.deviceName})`,
          });
          client.socket.terminate();
          this.unregisterClient(client);
        }
      }
    }
  }
}

function isValidNetworkQuality(value: unknown): value is NetworkQuality {
  return (
    value === 'excellent' ||
    value === 'good' ||
    value === 'fair' ||
    value === 'poor' ||
    value === 'unknown'
  );
}
