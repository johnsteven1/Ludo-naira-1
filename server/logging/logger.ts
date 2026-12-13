import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type LogSeverity = 'info' | 'warn' | 'error';
export type LogComponent = 'api' | 'ws' | 'auth' | 'db' | 'android' | 'ios' | 'vision' | 'gemini';

export interface LogEntryInput {
  userId?: string | null;
  sessionId?: string | null;
  severity: LogSeverity;
  component: LogComponent;
  message: string;
  details?: Record<string, unknown>;
}

export function writeSystemLog(db: DatabaseSync, entry: LogEntryInput): string {
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const detailsJson = entry.details ? JSON.stringify(entry.details) : null;

  try {
    db.prepare(
      `INSERT INTO error_logs (id, user_id, session_id, severity, component, message, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      entry.userId ?? null,
      entry.sessionId ?? null,
      entry.severity,
      entry.component,
      entry.message,
      detailsJson,
      createdAt
    );
  } catch (err) {
    console.error('[logger] Failed to persist log entry:', err);
  }

  const prefix = `[${new Date(createdAt).toISOString()}] [${entry.severity.toUpperCase()}] [${entry.component}]`;
  if (entry.severity === 'error') {
    console.error(prefix, entry.message, entry.details ?? '');
  } else if (entry.severity === 'warn') {
    console.warn(prefix, entry.message, entry.details ?? '');
  } else {
    console.info(prefix, entry.message);
  }

  return id;
}
