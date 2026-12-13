import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, StopCircle } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import type { GameSessionRecord } from '../types/ludo';

export function SessionHistoryView() {
  const [sessions, setSessions] = useState<GameSessionRecord[]>([]);
  const [stats, setStats] = useState({
    total_sessions: 0,
    total_frames: 0,
    total_recommendations: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getSessions();
      setSessions(res.sessions);
      setStats(res.stats);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sessions');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleEndSession = async (sessionId: string) => {
    try {
      await apiClient.endSession(sessionId);
      await loadSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to end session');
    }
  };

  return (
    <div className="space-y-6">
      <section className="glass-panel rounded-2xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.07]">
        <div className="px-6 py-5">
          <div className="text-xs text-slate-400">Recorded Sessions</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">
            {stats.total_sessions}
          </div>
        </div>
        <div className="px-6 py-5">
          <div className="text-xs text-slate-400">Total Frames Ingested</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">
            {stats.total_frames.toLocaleString()}
          </div>
        </div>
        <div className="px-6 py-5">
          <div className="text-xs text-slate-400">AI Recommendations Logged</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">
            {stats.total_recommendations.toLocaleString()}
          </div>
        </div>
      </section>

      <section className="glass-panel rounded-2xl p-6">
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-white/[0.07]">
          <div>
            <h2 className="font-display text-base font-semibold text-white">
              Game Session Archive
            </h2>
              <p className="text-xs text-slate-400 mt-0.5">
              Persistent SQLite log of authenticated live screen-sharing sessions
            </p>
          </div>
          <button
            type="button"
            onClick={loadSessions}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium glass-subtle hover:border-white/20 text-slate-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        {error && (
          <div className="mt-4 bg-rose-950/60 border border-rose-500/30 rounded-xl px-4 py-3 text-xs text-rose-200">
            {error}
          </div>
        )}

        {loading ? (
          <div className="mt-4 space-y-2.5">
            {[1, 2, 3].map((row) => (
              <div key={row} className="h-10 bg-white/[0.04] rounded-lg animate-pulse" />
            ))}
          </div>
        ) : sessions.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">
            No sessions recorded in SQLite yet. Start live screen sharing to record a session.
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Session ID</th>
                  <th className="py-2.5 px-4 font-medium">Platform</th>
                  <th className="py-2.5 px-4 font-medium">State</th>
                  <th className="py-2.5 px-4 font-medium text-right">Frames</th>
                  <th className="py-2.5 px-4 font-medium text-right">Dropped</th>
                  <th className="py-2.5 px-4 font-medium text-right">Started</th>
                  <th className="py-2.5 pl-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {sessions.map((s) => {
                  const started = s.started_at ?? s.startedAt ?? Date.now();
                  const ended = s.ended_at ?? s.endedAt ?? null;
                  const frames = s.total_frames_received ?? s.totalFramesReceived ?? 0;
                  const dropped = s.total_frames_dropped ?? s.totalFramesDropped ?? 0;
                  const isClosed =
                    s.state === 'DISCONNECTED' ||
                    s.state === 'SESSION_ENDED' ||
                    ended !== null;
                  return (
                    <tr key={s.id} className="hover:bg-white/[0.03] transition-colors">
                      <td className="py-3 pr-4 font-mono text-slate-300">{s.id.slice(0, 12)}</td>
                      <td className="py-3 px-4 text-slate-200">
                        {s.platform === 'camera'
                          ? 'Live Camera'
                          : s.platform === 'browser'
                            ? 'Browser'
                            : s.platform === 'ios'
                              ? 'iPhone (iOS)'
                              : 'Android'}
                      </td>
                      <td className="py-3 px-4">
                        <span className={isClosed ? 'text-slate-400' : 'text-emerald-400 font-medium'}>
                          {s.state}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                        {frames.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                        {dropped.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                        {new Date(started).toLocaleString()}
                      </td>
                      <td className="py-3 pl-4 text-right">
                        {ended === null ? (
                          <button
                            type="button"
                            onClick={() => handleEndSession(s.id)}
                            className="inline-flex items-center gap-1.5 text-rose-400 hover:text-rose-300 cursor-pointer whitespace-nowrap"
                          >
                            <StopCircle className="w-3.5 h-3.5" />
                            <span>End</span>
                          </button>
                        ) : (
                          <span className="text-slate-500 font-mono">Closed</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
