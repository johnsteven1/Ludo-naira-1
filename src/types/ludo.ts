export type GameSessionState =
  | 'DISCONNECTED'
  | 'CONNECTED'
  | 'WAITING_FOR_SCREEN_SHARE'
  | 'SCREEN_SHARING'
  | 'SEARCHING_FOR_LUDO'
  | 'LUDO_DETECTED'
  | 'WAITING_FOR_GAME'
  | 'DETECTING_BOARD'
  | 'BOARD_RECOGNIZED'
  | 'IDENTIFYING_PLAYERS'
  | 'GAME_READY'
  | 'OPPONENT_TURN'
  | 'YOUR_TURN'
  | 'ANALYZING_MOVES'
  | 'RECOMMENDATION_AVAILABLE'
  | 'GAME_COMPLETED'
  | 'SESSION_ENDED';

export type NetworkQuality = 'excellent' | 'good' | 'fair' | 'poor' | 'unknown';
export type MobilePlatform = 'android' | 'ios';
export type CaptureSourcePlatform = 'android' | 'ios' | 'browser' | 'camera';
export type LudoColor = 'red' | 'green' | 'yellow' | 'blue';

export interface AnalyzedToken {
  id: string;
  color: LudoColor;
  zone: 'yard' | 'track' | 'home_stretch' | 'finished';
  progress: number;
  globalTrackIndex: number;
  onSafeSquare: boolean;
  xPercent: number;
  yPercent: number;
}

export interface AnalyzedPlayer {
  color: LudoColor;
  name: string;
  isUser: boolean;
  isActiveTurn: boolean;
  tokensInYard: number;
  tokensActive: number;
  tokensFinished: number;
}

export interface BoardAnalysisResult {
  isLudoNairaScreen: boolean;
  gamePhase: 'NOT_LUDO' | 'LOBBY_OR_MENU' | 'ACTIVE_MATCH' | 'GAME_OVER';
  boardRecognized: boolean;
  boardConfidence: number;
  userColor: LudoColor | 'unknown';
  activePlayer: LudoColor | 'unknown';
  isUserTurn: boolean;
  diceVisible: boolean;
  diceValue: number;
  players: AnalyzedPlayer[];
  tokens: AnalyzedToken[];
  winner: LudoColor | null;
  sceneSummary: string;
  uncertaintyReason: string | null;
}

export interface ScoredMove {
  tokenId: string;
  color: LudoColor;
  fromZone: 'yard' | 'track' | 'home_stretch' | 'finished';
  fromProgress: number;
  toZone: 'yard' | 'track' | 'home_stretch' | 'finished';
  toProgress: number;
  score: number;
  actionSummary: string;
  destinationSummary?: string;
  shortExplanation: string;
  voiceInstruction: string;
  reasons: string[];
  highlightPercent: { x: number; y: number };
}

export interface StrategyEvaluation {
  hasRecommendation: boolean;
  recommendedMove: ScoredMove | null;
  alternatives: ScoredMove[];
  confidence: number;
  statusNote: string;
}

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

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  role: string;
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

export interface StreamMetricsSnapshot {
  fps: number;
  kbps: number;
  lastSeq: number;
  lastFrameAt: number | null;
  width: number | null;
  height: number | null;
  duplicateCount: number;
}

export interface FramePreviewPayload {
  seq: number;
  capturedAt: number;
  receivedAt: number;
  width: number | null;
  height: number | null;
  byteLength: number;
  platform: CaptureSourcePlatform;
  dataUrl: string;
  metrics: StreamMetricsSnapshot;
}

export interface GameSessionRecord {
  id: string;
  device_id?: string | null;
  deviceId?: string | null;
  platform?: CaptureSourcePlatform;
  state: GameSessionState;
  game_name?: string;
  gameName?: string;
  active_player?: string | null;
  activePlayer?: string | null;
  winner?: string | null;
  total_frames_received?: number;
  totalFramesReceived?: number;
  total_frames_dropped?: number;
  totalFramesDropped?: number;
  total_recommendations?: number;
  totalRecommendations?: number;
  started_at?: number;
  startedAt?: number;
  ended_at?: number | null;
  endedAt?: number | null;
  updated_at?: number;
  updatedAt?: number;
}

export interface SessionEventRecord {
  id: string;
  session_id: string | null;
  event_type: string;
  from_state: string | null;
  to_state: string | null;
  summary: string;
  created_at: number;
}

export interface RuntimeStatusPayload {
  dashboardClients: number;
  mobileConnected: boolean;
  mobileDevice: ConnectedDeviceSnapshot | null;
  androidConnected: boolean;
  androidDevice: ConnectedDeviceSnapshot | null;
  screenSharingActive: boolean;
  capturePending: boolean;
  aiAnalyzing?: boolean;
  capturePlatform: CaptureSourcePlatform | null;
  captureDeviceName: string | null;
  sessionState: GameSessionState;
  activeSession: GameSessionRecord | null;
  streamMetrics?: StreamMetricsSnapshot;
  latestAnalysis?: LiveAiAnalysisPayload | null;
  allStates?: GameSessionState[];
  recentEvents?: SessionEventRecord[];
}

export interface ErrorLogRecord {
  id: string;
  session_id: string | null;
  severity: 'info' | 'warn' | 'error';
  component: string;
  message: string;
  details_json: string | null;
  created_at: number;
}

export interface UserSettings {
  voiceEnabled: boolean;
  speechRate: number;
  speechPitch: number;
  targetFps: number;
  jpegQuality: number;
  frameDiffThreshold: number;
  autoReconnect: boolean;
  updatedAt: number;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  phase: number;
  timestamp: number;
  capabilities: {
    auth: boolean;
    websocket: boolean;
    sqlite: boolean;
    multiPlatformStreaming?: boolean;
    platforms?: MobilePlatform[];
    visionEngine: boolean;
    rulesEngine: boolean;
    geminiAnalysis: boolean;
  };
}
