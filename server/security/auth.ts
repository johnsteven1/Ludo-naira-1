import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';

const RUNTIME_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  const configured = process.env.SESSION_SECRET;
  if (configured && configured.trim().length >= 16) {
    return configured;
  }
  return RUNTIME_FALLBACK_SECRET;
}

export type ClientType = 'dashboard' | 'android' | 'ios';

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
  role: string;
  sessionId: string;
  clientType: ClientType;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function hashToken(token: string): string {
  return crypto.createHmac('sha256', getSigningSecret()).update(token).digest('hex');
}

export function issueAuthSession(
  db: DatabaseSync,
  userId: string,
  clientType: ClientType,
  ttlMs = 7 * 24 * 60 * 60 * 1000
): { token: string; sessionId: string; expiresAt: number } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSigningSecret())
    .update(rawToken)
    .digest('base64url');
  const token = `${rawToken}.${signature}`;
  const tokenHash = hashToken(token);
  const sessionId = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + ttlMs;

  db.prepare(
    `INSERT INTO auth_sessions (id, user_id, client_type, token_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(sessionId, userId, clientType, tokenHash, expiresAt, now);

  return { token, sessionId, expiresAt };
}

export function verifyBearerToken(
  db: DatabaseSync,
  token: string
): AuthenticatedUser | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [rawToken, signature] = parts;
  if (!rawToken || !signature) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(rawToken)
    .digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  const tokenHash = hashToken(token);
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT
         s.id AS session_id,
         s.client_type AS client_type,
         s.expires_at AS expires_at,
         s.revoked_at AS revoked_at,
         u.id AS user_id,
         u.email AS email,
         u.display_name AS display_name,
         u.role AS role
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        session_id: string;
        client_type: ClientType;
        expires_at: number;
        revoked_at: number | null;
        user_id: string;
        email: string;
        display_name: string;
        role: string;
      }
    | undefined;

  if (!row || row.revoked_at !== null || row.expires_at <= now) {
    return null;
  }

  return {
    id: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    sessionId: row.session_id,
    clientType: row.client_type,
  };
}

export function revokeAuthSession(db: DatabaseSync, sessionId: string): void {
  db.prepare(`UPDATE auth_sessions SET revoked_at = ? WHERE id = ?`).run(
    Date.now(),
    sessionId
  );
}

export function extractBearerFromHeader(authHeader?: string): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1] : null;
}

export function createAuthMiddleware(db: DatabaseSync) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const token = extractBearerFromHeader(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const user = verifyBearerToken(db, token);
    if (!user) {
      res.status(401).json({ error: 'Invalid or expired session token' });
      return;
    }

    req.user = user;
    next();
  };
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}
