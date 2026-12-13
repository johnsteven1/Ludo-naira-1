import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const GAME_SESSION_STATES = [
  'DISCONNECTED',
  'CONNECTED',
  'WAITING_FOR_SCREEN_SHARE',
  'SCREEN_SHARING',
  'SEARCHING_FOR_LUDO',
  'LUDO_DETECTED',
  'WAITING_FOR_GAME',
  'DETECTING_BOARD',
  'BOARD_RECOGNIZED',
  'IDENTIFYING_PLAYERS',
  'GAME_READY',
  'OPPONENT_TURN',
  'YOUR_TURN',
  'ANALYZING_MOVES',
  'RECOMMENDATION_AVAILABLE',
  'GAME_COMPLETED',
  'SESSION_ENDED',
] as const;

export type GameSessionState = (typeof GAME_SESSION_STATES)[number];
export type CaptureSourcePlatform = 'android' | 'ios' | 'browser' | 'camera';

export interface GameSessionRecord {
  id: string;
  userId: string;
  deviceId: string | null;
  platform: CaptureSourcePlatform;
  state: GameSessionState;
  gameName: string;
  activePlayer: string | null;
  winner: string | null;
  totalFramesReceived: number;
  totalFramesDropped: number;
  totalRecommendations: number;
  startedAt: number;
  endedAt: number | null;
  updatedAt: number;
}

export function isValidSessionState(state: string): state is GameSessionState {
  return (GAME_SESSION_STATES as readonly string[]).includes(state);
}

export function createGameSession(
  db: DatabaseSync,
  userId: string,
  deviceId: string | null,
  platform: CaptureSourcePlatform,
  initialState: GameSessionState = 'CONNECTED'
): GameSessionRecord {
  const id = crypto.randomUUID();
  const now = Date.now();

  db.prepare(
    `INSERT INTO game_sessions (id, user_id, device_id, platform, state, game_name, total_frames_received, total_frames_dropped, total_recommendations, started_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'Ludo Naira', 0, 0, 0, ?, ?)`
  ).run(id, userId, deviceId, platform, initialState, now, now);

  recordSessionEvent(db, {
    sessionId: id,
    userId,
    eventType: 'session:created',
    fromState: null,
    toState: initialState,
    summary: `Session initialized (${platform}) in ${initialState}`,
  });

  return {
    id,
    userId,
    deviceId,
    platform,
    state: initialState,
    gameName: 'Ludo Naira',
    activePlayer: null,
    winner: null,
    totalFramesReceived: 0,
    totalFramesDropped: 0,
    totalRecommendations: 0,
    startedAt: now,
    endedAt: null,
    updatedAt: now,
  };
}

export function transitionGameSession(
  db: DatabaseSync,
  sessionId: string,
  userId: string,
  nextState: GameSessionState,
  summary: string,
  metadata?: Record<string, unknown>
): GameSessionRecord | null {
  const existing = db
    .prepare(
      `SELECT id, user_id, device_id, platform, state, game_name, active_player, winner,
              total_frames_received, total_frames_dropped, total_recommendations, started_at, ended_at, updated_at
       FROM game_sessions WHERE id = ? AND user_id = ?`
    )
    .get(sessionId, userId) as
    | {
        id: string;
        user_id: string;
        device_id: string | null;
        platform: CaptureSourcePlatform;
        state: GameSessionState;
        game_name: string;
        active_player: string | null;
        winner: string | null;
        total_frames_received: number;
        total_frames_dropped: number;
        total_recommendations: number;
        started_at: number;
        ended_at: number | null;
        updated_at: number;
      }
    | undefined;

  if (!existing) return null;

  const now = Date.now();
  const endedAt =
    nextState === 'SESSION_ENDED' || nextState === 'GAME_COMPLETED' ? now : existing.ended_at;

  db.prepare(
    `UPDATE game_sessions SET state = ?, ended_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`
  ).run(nextState, endedAt, now, sessionId, userId);

  recordSessionEvent(db, {
    sessionId,
    userId,
    eventType: 'session:state_changed',
    fromState: existing.state,
    toState: nextState,
    summary,
    metadata,
  });

  return {
    id: existing.id,
    userId: existing.user_id,
    deviceId: existing.device_id,
    platform: existing.platform,
    state: nextState,
    gameName: existing.game_name,
    activePlayer: existing.active_player,
    winner: existing.winner,
    totalFramesReceived: existing.total_frames_received,
    totalFramesDropped: existing.total_frames_dropped,
    totalRecommendations: existing.total_recommendations,
    startedAt: existing.started_at,
    endedAt,
    updatedAt: now,
  };
}

export function getActiveGameSession(
  db: DatabaseSync,
  userId: string
): GameSessionRecord | null {
  const row = db
    .prepare(
      `SELECT id, user_id, device_id, platform, state, game_name, active_player, winner,
              total_frames_received, total_frames_dropped, total_recommendations, started_at, ended_at, updated_at
       FROM game_sessions
       WHERE user_id = ? AND ended_at IS NULL
       ORDER BY started_at DESC
       LIMIT 1`
    )
    .get(userId) as
    | {
        id: string;
        user_id: string;
        device_id: string | null;
        platform: CaptureSourcePlatform;
        state: GameSessionState;
        game_name: string;
        active_player: string | null;
        winner: string | null;
        total_frames_received: number;
        total_frames_dropped: number;
        total_recommendations: number;
        started_at: number;
        ended_at: number | null;
        updated_at: number;
      }
    | undefined;

  if (!row) return null;

  return {
    id: row.id,
    userId: row.user_id,
    deviceId: row.device_id,
    platform: row.platform,
    state: row.state,
    gameName: row.game_name,
    activePlayer: row.active_player,
    winner: row.winner,
    totalFramesReceived: row.total_frames_received,
    totalFramesDropped: row.total_frames_dropped,
    totalRecommendations: row.total_recommendations,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    updatedAt: row.updated_at,
  };
}

export function recordSessionEvent(
  db: DatabaseSync,
  input: {
    sessionId: string | null;
    userId: string;
    eventType: string;
    fromState?: string | null;
    toState?: string | null;
    summary: string;
    metadata?: Record<string, unknown>;
  }
): string {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO session_events (id, session_id, user_id, event_type, from_state, to_state, summary, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.sessionId,
    input.userId,
    input.eventType,
    input.fromState ?? null,
    input.toState ?? null,
    input.summary,
    input.metadata ? JSON.stringify(input.metadata) : null,
    Date.now()
  );
  return id;
}
