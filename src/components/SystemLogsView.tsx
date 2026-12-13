import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, Trash2 } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import type { ErrorLogRecord } from '../types/ludo';

export function SystemLogsView() {
  const [logs, setLogs] = useState<ErrorLogRecord[]>([]);
  const [severityFilter, setSeverityFilter] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [componentFilter, setComponentFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getLogs({
        severity: severityFilter,
        component: componentFilter,
      });
      setLogs(res.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load logs');
    } finally {
      setLoading(false);
    }
  }, [severityFilter, componentFilter]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleClear = async () => {
    try {
      await apiClient.clearLogs();
      setLogs([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear logs');
    }
  };

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(
      (log) =>
        log.message.toLowerCase().includes(q) ||
        log.component.toLowerCase().includes(q) ||
        (log.details_json && log.details_json.toLowerCase().includes(q))
    );
  }, [logs, searchQuery]);

  return (
    <div className="glass-panel rounded-2xl p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/[0.07]">
        <div>
          <h2 className="font-display text-base font-semibold text-white">
            Diagnostics & Error Logs
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Server-persisted authentication, WebSocket, and companion telemetry
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={loadLogs}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium glass-subtle hover:border-white/20 text-slate-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium glass-subtle hover:border-rose-500/40 text-rose-300 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear Logs</span>
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-[#070A0F]/80 border border-white/[0.08]">
            {(['all', 'info', 'warn', 'error'] as const).map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setSeverityFilter(sev)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg capitalize transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  severityFilter === sev
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {sev}
              </button>
            ))}
          </div>

          <select
            value={componentFilter}
            onChange={(e) => setComponentFilter(e.target.value)}
            aria-label="Filter by component"
            className="bg-[#070A0F]/80 border border-white/[0.09] rounded-xl px-3.5 py-2 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">All Components</option>
            <option value="auth">Auth</option>
            <option value="ws">WebSocket</option>
            <option value="android">Android</option>
            <option value="ios">iPhone (iOS)</option>
            <option value="api">API</option>
            <option value="db">Database</option>
          </select>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter log messages..."
            className="w-full bg-[#070A0F]/80 border border-white/[0.09] focus:border-emerald-500 focus:outline-none rounded-xl pl-9 pr-3.5 py-2 text-xs text-slate-200 placeholder:text-slate-600"
          />
        </div>
      </div>

      {error && (
        <div className="bg-rose-950/60 border border-rose-500/30 rounded-xl px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="space-y-2.5">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-9 bg-white/[0.04] rounded-lg animate-pulse" />
          ))}
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="py-12 text-center text-xs text-slate-400">
          No diagnostic log entries match the active filters.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.08] text-slate-400">
                <th className="py-2.5 pr-4 font-medium">Timestamp</th>
                <th className="py-2.5 px-3 font-medium">Severity</th>
                <th className="py-2.5 px-3 font-medium">Module</th>
                <th className="py-2.5 pl-3 font-medium">Message</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {filteredLogs.map((log) => (
                <tr key={log.id} className="hover:bg-white/[0.03] transition-colors">
                  <td className="py-3 pr-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                    {new Date(log.created_at).toLocaleString()}
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <span
                      className={`font-mono font-medium uppercase ${
                        log.severity === 'error'
                          ? 'text-rose-400'
                          : log.severity === 'warn'
                            ? 'text-amber-400'
                            : 'text-emerald-400'
                      }`}
                    >
                      {log.severity}
                    </span>
                  </td>
                  <td className="py-3 px-3 font-mono text-slate-300 whitespace-nowrap">
                    {log.component}
                  </td>
                  <td className="py-3 pl-3 text-slate-200">{log.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
