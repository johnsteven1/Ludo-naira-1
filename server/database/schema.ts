import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface DbContext {
  db: DatabaseSync;
  dbPath: string;
}

export function initializeDatabase(customPath?: string): DbContext {
  const dbPath = customPath ?? process.env.SQLITE_DB_PATH ?? './data/ludo_ai_live.db';

  if (dbPath !== ':memory:') {
    const resolvedDir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'player',
      created_at INTEGER NOT NULL,
      last_login_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_type TEXT NOT NULL CHECK (client_type IN ('dashboard', 'android', 'ios')),
      token_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS device_connections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_name TEXT NOT NULL,
      device_model TEXT,
      android_version TEXT,
      os_version TEXT,
      platform TEXT NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'ios', 'dashboard')),
      client_type TEXT NOT NULL CHECK (client_type IN ('android', 'ios', 'dashboard')),
      status TEXT NOT NULL CHECK (status IN ('connected', 'disconnected')),
      network_quality TEXT NOT NULL DEFAULT 'unknown' CHECK (network_quality IN ('excellent', 'good', 'fair', 'poor', 'unknown')),
      latency_ms INTEGER,
      screen_width INTEGER,
      screen_height INTEGER,
      last_frame_seq INTEGER NOT NULL DEFAULT 0,
      last_frame_at INTEGER,
      last_heartbeat_at INTEGER NOT NULL,
      connected_at INTEGER NOT NULL,
      disconnected_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS game_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id TEXT REFERENCES device_connections(id) ON DELETE SET NULL,
      platform TEXT NOT NULL DEFAULT 'android',
      state TEXT NOT NULL,
      game_name TEXT NOT NULL DEFAULT 'Ludo Naira',
      active_player TEXT,
      winner TEXT,
      total_frames_received INTEGER NOT NULL DEFAULT 0,
      total_frames_dropped INTEGER NOT NULL DEFAULT 0,
      total_recommendations INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS board_snapshots (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
      frame_seq INTEGER NOT NULL,
      captured_at INTEGER NOT NULL,
      board_json TEXT NOT NULL,
      confidence REAL NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('opencv', 'gemini', 'hybrid'))
    );

    CREATE TABLE IF NOT EXISTS recommendations (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
      snapshot_id TEXT REFERENCES board_snapshots(id) ON DELETE SET NULL,
      active_player TEXT NOT NULL,
      dice_value INTEGER NOT NULL,
      recommended_token TEXT NOT NULL,
      recommended_destination TEXT NOT NULL,
      alternatives_json TEXT NOT NULL,
      explanation TEXT NOT NULL,
      board_confidence REAL NOT NULL,
      recommendation_confidence REAL NOT NULL,
      user_selected_move TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_events (
      id TEXT PRIMARY KEY,
      session_id TEXT REFERENCES game_sessions(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      from_state TEXT,
      to_state TEXT,
      summary TEXT NOT NULL,
      metadata_json TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS error_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES game_sessions(id) ON DELETE SET NULL,
      severity TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'error')),
      component TEXT NOT NULL CHECK (component IN ('api', 'ws', 'auth', 'db', 'android', 'ios', 'vision', 'gemini')),
      message TEXT NOT NULL,
      details_json TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      voice_enabled INTEGER NOT NULL DEFAULT 1,
      speech_rate REAL NOT NULL DEFAULT 1.0,
      speech_pitch REAL NOT NULL DEFAULT 1.0,
      target_fps REAL NOT NULL DEFAULT 2.0,
      jpeg_quality INTEGER NOT NULL DEFAULT 75,
      frame_diff_threshold REAL NOT NULL DEFAULT 0.04,
      auto_reconnect INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );
  `);

  migrateExistingSchemaIfNeeded(db);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_device_connections_user ON device_connections(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_game_sessions_user ON game_sessions(user_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_session_events_user ON session_events(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_error_logs_user ON error_logs(user_id, created_at DESC);
  `);

  return { db, dbPath };
}

function migrateExistingSchemaIfNeeded(db: DatabaseSync): void {
  const authTable = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'`)
    .get() as { sql: string } | undefined;

  if (authTable && !authTable.sql.includes("'ios'")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE auth_sessions_new (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_type TEXT NOT NULL CHECK (client_type IN ('dashboard', 'android', 'ios')),
        token_hash TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        created_at INTEGER NOT NULL
      );
      INSERT INTO auth_sessions_new (id, user_id, client_type, token_hash, expires_at, revoked_at, created_at)
      SELECT id, user_id, client_type, token_hash, expires_at, revoked_at, created_at FROM auth_sessions;
      DROP TABLE auth_sessions;
      ALTER TABLE auth_sessions_new RENAME TO auth_sessions;
      COMMIT;
    `);
    db.exec('PRAGMA foreign_keys = ON;');
  }

  const deviceTable = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'device_connections'`)
    .get() as { sql: string } | undefined;

  if (deviceTable && !deviceTable.sql.includes("'ios'")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE device_connections_new (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_name TEXT NOT NULL,
        device_model TEXT,
        android_version TEXT,
        os_version TEXT,
        platform TEXT NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'ios', 'dashboard')),
        client_type TEXT NOT NULL CHECK (client_type IN ('android', 'ios', 'dashboard')),
        status TEXT NOT NULL CHECK (status IN ('connected', 'disconnected')),
        network_quality TEXT NOT NULL DEFAULT 'unknown' CHECK (network_quality IN ('excellent', 'good', 'fair', 'poor', 'unknown')),
        latency_ms INTEGER,
        screen_width INTEGER,
        screen_height INTEGER,
        last_frame_seq INTEGER NOT NULL DEFAULT 0,
        last_frame_at INTEGER,
        last_heartbeat_at INTEGER NOT NULL,
        connected_at INTEGER NOT NULL,
        disconnected_at INTEGER
      );
      INSERT INTO device_connections_new (
        id, user_id, device_name, device_model, android_version, os_version,
        platform, client_type, status, network_quality, latency_ms,
        last_heartbeat_at, connected_at, disconnected_at
      )
      SELECT
        id, user_id, device_name, device_model, android_version, android_version,
        client_type, client_type, status, network_quality, latency_ms,
        last_heartbeat_at, connected_at, disconnected_at
      FROM device_connections;
      DROP TABLE device_connections;
      ALTER TABLE device_connections_new RENAME TO device_connections;
      COMMIT;
    `);
    db.exec('PRAGMA foreign_keys = ON;');
  }

  const logTable = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'error_logs'`)
    .get() as { sql: string } | undefined;

  if (logTable && !logTable.sql.includes("'ios'")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE error_logs_new (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        session_id TEXT REFERENCES game_sessions(id) ON DELETE SET NULL,
        severity TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'error')),
        component TEXT NOT NULL CHECK (component IN ('api', 'ws', 'auth', 'db', 'android', 'ios', 'vision', 'gemini')),
        message TEXT NOT NULL,
        details_json TEXT,
        created_at INTEGER NOT NULL
      );
      INSERT INTO error_logs_new (id, user_id, session_id, severity, component, message, details_json, created_at)
      SELECT id, user_id, session_id, severity, component, message, details_json, created_at FROM error_logs;
      DROP TABLE error_logs;
      ALTER TABLE error_logs_new RENAME TO error_logs;
      COMMIT;
    `);
    db.exec('PRAGMA foreign_keys = ON;');
  }

  const gameCols = db.prepare(`PRAGMA table_info(game_sessions)`).all() as { name: string }[];
  const gameColNames = new Set(gameCols.map((c) => c.name));
  if (!gameColNames.has('platform')) {
    db.exec(`ALTER TABLE game_sessions ADD COLUMN platform TEXT NOT NULL DEFAULT 'android';`);
  }
  if (!gameColNames.has('total_frames_dropped')) {
    db.exec(`ALTER TABLE game_sessions ADD COLUMN total_frames_dropped INTEGER NOT NULL DEFAULT 0;`);
  }
}
