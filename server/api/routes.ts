import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  createAuthMiddleware,
  hashPassword,
  isValidEmail,
  issueAuthSession,
  revokeAuthSession,
  verifyPassword,
  type AuthenticatedRequest,
  type ClientType,
} from '../security/auth.ts';
import { writeSystemLog } from '../logging/logger.ts';
import {
  GAME_SESSION_STATES,
  transitionGameSession,
} from '../sessions/stateMachine.ts';
import type { ConnectionManager } from '../ws/connectionManager.ts';

function resolveClientType(value: unknown): ClientType {
  if (value === 'android') return 'android';
  if (value === 'ios') return 'ios';
  return 'dashboard';
}

function resolveAvailableAndroidApk(): {
  available: boolean;
  localPath: string | null;
  externalUrl: string | null;
} {
  const candidatePaths = [
    path.resolve('public/downloads/ludo-ai-live-debug.apk'),
    path.resolve('public/downloads/ludo-ai-live.apk'),
    path.resolve('android-companion/app/build/outputs/apk/debug/app-debug.apk'),
  ];

  for (const candidate of candidatePaths) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && stat.size > 10_000) {
        return { available: true, localPath: candidate, externalUrl: null };
      }
    } catch {
      // File not present
    }
  }

  const externalUrl = process.env.ANDROID_APK_DOWNLOAD_URL?.trim();
  if (externalUrl && /^https?:\/\//i.test(externalUrl)) {
    return { available: true, localPath: null, externalUrl };
  }

  return { available: false, localPath: null, externalUrl: null };
}

export function createApiRouter(
  db: DatabaseSync,
  connectionManager: ConnectionManager
): Router {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);

  router.get('/health', (_req, res) => {
    try {
      const row = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
      const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
      res.json({
        ok: row?.ok === 1,
        service: 'LUDO AI LIVE Backend',
        phase: 3,
        timestamp: Date.now(),
        capabilities: {
          auth: true,
          websocket: true,
          sqlite: true,
          multiPlatformStreaming: true,
          platforms: ['android', 'ios'],
          visionEngine: hasGeminiKey,
          rulesEngine: true,
          geminiAnalysis: hasGeminiKey,
        },
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Database health check failed',
      });
    }
  });

  router.post('/auth/register', (req, res) => {
    const emailRaw = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const displayName =
      typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const clientType = resolveClientType(req.body?.clientType);

    if (!isValidEmail(emailRaw)) {
      res.status(400).json({ error: 'Please provide a valid email address' });
      return;
    }
    if (displayName.length < 2 || displayName.length > 60) {
      res.status(400).json({ error: 'Display name must be between 2 and 60 characters' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
      return;
    }

    const existing = db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get(emailRaw) as { id: string } | undefined;
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }

    const userId = crypto.randomUUID();
    const now = Date.now();
    const passwordHash = hashPassword(password);

    db.prepare(
      `INSERT INTO users (id, email, display_name, password_hash, role, created_at, last_login_at)
       VALUES (?, ?, ?, ?, 'player', ?, ?)`
    ).run(userId, emailRaw, displayName, passwordHash, now, now);

    db.prepare(
      `INSERT INTO user_settings (user_id, voice_enabled, speech_rate, speech_pitch, target_fps, jpeg_quality, frame_diff_threshold, auto_reconnect, updated_at)
       VALUES (?, 1, 1.0, 1.0, 2.0, 75, 0.04, 1, ?)`
    ).run(userId, now);

    const session = issueAuthSession(db, userId, clientType);

    writeSystemLog(db, {
      userId,
      severity: 'info',
      component: 'auth',
      message: `Account registered (${clientType})`,
    });

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: userId,
        email: emailRaw,
        displayName,
        role: 'player',
      },
    });
  });

  router.post('/auth/login', (req, res) => {
    const emailRaw = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const clientType = resolveClientType(req.body?.clientType);

    if (!emailRaw || !password) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const user = db
      .prepare(
        `SELECT id, email, display_name, password_hash, role FROM users WHERE email = ?`
      )
      .get(emailRaw) as
      | {
          id: string;
          email: string;
          display_name: string;
          password_hash: string;
          role: string;
        }
      | undefined;

    if (!user || !verifyPassword(password, user.password_hash)) {
      writeSystemLog(db, {
        severity: 'warn',
        component: 'auth',
        message: 'Failed login attempt',
        details: { email: emailRaw, clientType },
      });
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), user.id);
    const session = issueAuthSession(db, user.id, clientType);

    writeSystemLog(db, {
      userId: user.id,
      severity: 'info',
      component: 'auth',
      message: `Authenticated via ${clientType}`,
    });

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        role: user.role,
      },
    });
  });

  router.post('/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.user) {
      revokeAuthSession(db, req.user.sessionId);
      writeSystemLog(db, {
        userId: req.user.id,
        severity: 'info',
        component: 'auth',
        message: `Signed out from ${req.user.clientType}`,
      });
    }
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  router.post('/devices/mobile-token', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const platform = req.body?.platform === 'ios' ? 'ios' : 'android';
    const mobileSession = issueAuthSession(db, user.id, platform, 24 * 60 * 60 * 1000);

    writeSystemLog(db, {
      userId: user.id,
      severity: 'info',
      component: 'auth',
      message: `Issued ${platform.toUpperCase()} companion pairing token`,
    });

    res.status(201).json({
      platform,
      token: mobileSession.token,
      androidToken: mobileSession.token,
      expiresAt: mobileSession.expiresAt,
      wsPath: '/ws',
    });
  });

  router.post('/devices/android-token', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const androidSession = issueAuthSession(db, user.id, 'android', 24 * 60 * 60 * 1000);
    writeSystemLog(db, {
      userId: user.id,
      severity: 'info',
      component: 'auth',
      message: 'Issued Android companion pairing token',
    });

    res.status(201).json({
      platform: 'android',
      token: androidSession.token,
      androidToken: androidSession.token,
      expiresAt: androidSession.expiresAt,
      wsPath: '/ws',
    });
  });

  router.post('/stream/command', requireAuth, (req: AuthenticatedRequest, res) => {
    const command = req.body?.command;
    if (command !== 'start_screen_share' && command !== 'stop_screen_share') {
      res.status(400).json({ error: 'Invalid stream command' });
      return;
    }
    const result = connectionManager.sendMobileCommand(req.user!.id, command);
    res.json(result);
  });

  router.get('/downloads/android-status', requireAuth, (_req: AuthenticatedRequest, res) => {
    const apk = resolveAvailableAndroidApk();
    res.json({
      available: apk.available,
      downloadUrl: apk.available ? '/api/downloads/android-apk' : null,
      packageId: 'com.ludoailive.companion',
      deepLinkScheme: 'ludoailive://share',
      buildWorkflow: '.github/workflows/build-android.yml',
    });
  });

  router.get('/downloads/android-apk', (_req, res) => {
    const apk = resolveAvailableAndroidApk();
    if (!apk.available) {
      res.status(404).json({
        error: 'LUDO AI LIVE Android APK has not been built or hosted yet.',
      });
      return;
    }
    if (apk.localPath) {
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', 'attachment; filename="ludo-ai-live-debug.apk"');
      res.sendFile(apk.localPath);
      return;
    }
    if (apk.externalUrl) {
      res.redirect(302, apk.externalUrl);
      return;
    }
    res.status(404).json({ error: 'No APK source available' });
  });

  router.get('/status', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const runtimeStatus = connectionManager.getUserStatus(userId);

    const recentEvents = db
      .prepare(
        `SELECT id, session_id, event_type, from_state, to_state, summary, created_at
         FROM session_events
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 25`
      )
      .all(userId);

    res.json({
      ...runtimeStatus,
      allStates: GAME_SESSION_STATES,
      recentEvents,
    });
  });

  router.get('/sessions/latest-frame', requireAuth, (req: AuthenticatedRequest, res) => {
    const latest = connectionManager.getLatestFrame(req.user!.id);
    if (!latest) {
      res.status(404).json({ error: 'No screen frame buffered for current session' });
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Seq', String(latest.seq));
    res.setHeader('X-Frame-Timestamp', String(latest.capturedAt));
    res.send(latest.jpegBuffer);
  });

  router.get('/sessions', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const rows = db
      .prepare(
        `SELECT id, device_id, platform, state, game_name, active_player, winner,
                total_frames_received, total_frames_dropped, total_recommendations,
                started_at, ended_at, updated_at
         FROM game_sessions
         WHERE user_id = ?
         ORDER BY started_at DESC
         LIMIT 50`
      )
      .all(userId);

    const stats = db
      .prepare(
        `SELECT
           COUNT(*) AS total_sessions,
           COALESCE(SUM(total_frames_received), 0) AS total_frames,
           COALESCE(SUM(total_recommendations), 0) AS total_recommendations
         FROM game_sessions
         WHERE user_id = ?`
      )
      .get(userId) as {
      total_sessions: number;
      total_frames: number;
      total_recommendations: number;
    };

    res.json({ sessions: rows, stats });
  });

  router.post('/sessions/:id/end', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const sessionId = req.params.id;
    if (!sessionId || typeof sessionId !== 'string') {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }

    const updated = transitionGameSession(
      db,
      sessionId,
      userId,
      'SESSION_ENDED',
      'Session ended manually from dashboard'
    );
    if (!updated) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    connectionManager.broadcastStatusToUser(userId);
    res.json({ session: updated });
  });

  router.get('/logs', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const severity = typeof req.query.severity === 'string' ? req.query.severity : '';
    const component = typeof req.query.component === 'string' ? req.query.component : '';

    const conditions = ['user_id = ?'];
    const params: (string | number)[] = [userId];

    if (severity === 'info' || severity === 'warn' || severity === 'error') {
      conditions.push('severity = ?');
      params.push(severity);
    }
    if (
      component === 'api' ||
      component === 'ws' ||
      component === 'auth' ||
      component === 'db' ||
      component === 'android' ||
      component === 'ios' ||
      component === 'vision' ||
      component === 'gemini'
    ) {
      conditions.push('component = ?');
      params.push(component);
    }

    const sql = `SELECT id, session_id, severity, component, message, details_json, created_at
                 FROM error_logs
                 WHERE ${conditions.join(' AND ')}
                 ORDER BY created_at DESC
                 LIMIT 100`;

    const logs = db.prepare(sql).all(...params);
    res.json({ logs });
  });

  router.delete('/logs', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    db.prepare('DELETE FROM error_logs WHERE user_id = ?').run(userId);
    res.json({ ok: true });
  });

  router.get('/settings', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    let settings = db
      .prepare(
        `SELECT voice_enabled, speech_rate, speech_pitch, target_fps, jpeg_quality,
                frame_diff_threshold, auto_reconnect, updated_at
         FROM user_settings WHERE user_id = ?`
      )
      .get(userId) as
      | {
          voice_enabled: number;
          speech_rate: number;
          speech_pitch: number;
          target_fps: number;
          jpeg_quality: number;
          frame_diff_threshold: number;
          auto_reconnect: number;
          updated_at: number;
        }
      | undefined;

    if (!settings) {
      const now = Date.now();
      db.prepare(
        `INSERT INTO user_settings (user_id, voice_enabled, speech_rate, speech_pitch, target_fps, jpeg_quality, frame_diff_threshold, auto_reconnect, updated_at)
         VALUES (?, 1, 1.0, 1.0, 2.0, 75, 0.04, 1, ?)`
      ).run(userId, now);
      settings = {
        voice_enabled: 1,
        speech_rate: 1.0,
        speech_pitch: 1.0,
        target_fps: 2.0,
        jpeg_quality: 75,
        frame_diff_threshold: 0.04,
        auto_reconnect: 1,
        updated_at: now,
      };
    }

    res.json({
      settings: {
        voiceEnabled: settings.voice_enabled === 1,
        speechRate: settings.speech_rate,
        speechPitch: settings.speech_pitch,
        targetFps: settings.target_fps,
        jpegQuality: settings.jpeg_quality,
        frameDiffThreshold: settings.frame_diff_threshold,
        autoReconnect: settings.auto_reconnect === 1,
        updatedAt: settings.updated_at,
      },
    });
  });

  router.put('/settings', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const body = req.body ?? {};

    const voiceEnabled = body.voiceEnabled === false ? 0 : 1;
    const speechRate = clampNumber(body.speechRate, 0.5, 2.0, 1.0);
    const speechPitch = clampNumber(body.speechPitch, 0.5, 2.0, 1.0);
    const targetFps = clampNumber(body.targetFps, 0.5, 10.0, 2.0);
    const jpegQuality = Math.round(clampNumber(body.jpegQuality, 30, 95, 75));
    const frameDiffThreshold = clampNumber(body.frameDiffThreshold, 0.01, 0.25, 0.04);
    const autoReconnect = body.autoReconnect === false ? 0 : 1;
    const now = Date.now();

    db.prepare(
      `INSERT INTO user_settings (user_id, voice_enabled, speech_rate, speech_pitch, target_fps, jpeg_quality, frame_diff_threshold, auto_reconnect, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         voice_enabled = excluded.voice_enabled,
         speech_rate = excluded.speech_rate,
         speech_pitch = excluded.speech_pitch,
         target_fps = excluded.target_fps,
         jpeg_quality = excluded.jpeg_quality,
         frame_diff_threshold = excluded.frame_diff_threshold,
         auto_reconnect = excluded.auto_reconnect,
         updated_at = excluded.updated_at`
    ).run(
      userId,
      voiceEnabled,
      speechRate,
      speechPitch,
      targetFps,
      jpegQuality,
      frameDiffThreshold,
      autoReconnect,
      now
    );

    writeSystemLog(db, {
      userId,
      severity: 'info',
      component: 'api',
      message: 'Updated streaming and voice preferences',
    });

    res.json({
      settings: {
        voiceEnabled: voiceEnabled === 1,
        speechRate,
        speechPitch,
        targetFps,
        jpegQuality,
        frameDiffThreshold,
        autoReconnect: autoReconnect === 1,
        updatedAt: now,
      },
    });
  });

  return router;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}
