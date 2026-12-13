import React, { useEffect, useState } from 'react';
import { Save, Volume2 } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import type { UserSettings } from '../types/ludo';

export function SettingsView() {
  const [settings, setSettings] = useState<UserSettings>({
    voiceEnabled: true,
    speechRate: 1.0,
    speechPitch: 1.0,
    targetFps: 2.0,
    jpegQuality: 75,
    frameDiffThreshold: 0.04,
    autoReconnect: true,
    updatedAt: Date.now(),
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiClient
      .getSettings()
      .then((res) => {
        if (active) setSettings(res.settings);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load settings');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusNote(null);
    setError(null);
    try {
      const res = await apiClient.updateSettings(settings);
      setSettings(res.settings);
      setStatusNote('Preferences saved to SQLite.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences');
    } finally {
      setSaving(false);
    }
  };

  const handleTestSpeech = () => {
    if (!('speechSynthesis' in window)) {
      setError('Web Speech API is not supported in this browser.');
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(
      'Voice controls verified. Ludo AI Live advisory output is ready.'
    );
    utterance.rate = settings.speechRate;
    utterance.pitch = settings.speechPitch;
    window.speechSynthesis.speak(utterance);
  };

  if (loading) {
    return (
      <div className="glass-panel rounded-2xl p-8 space-y-4 max-w-4xl">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-12 bg-white/[0.04] rounded-xl animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSave}
      className="glass-panel rounded-2xl p-6 sm:p-8 space-y-7 max-w-4xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-white/[0.07]">
        <div>
          <h2 className="font-display text-base font-semibold text-white">
            Voice & Streaming Preferences
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Synced with SQLite and applied to Android companion sessions
          </p>
        </div>

        <button
          type="button"
          onClick={handleTestSpeech}
          disabled={!settings.voiceEnabled}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium glass-subtle hover:border-white/20 disabled:opacity-50 text-slate-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
          <span>Test Voice Output</span>
        </button>
      </div>

      {/* Voice Settings */}
      <div className="space-y-5">
        <h3 className="text-xs font-medium text-slate-300">Voice Recommendation Controls</h3>

        <label className="flex items-center justify-between gap-4 py-1 cursor-pointer">
          <div>
            <div className="text-sm text-slate-100">Enable Spoken Recommendations</div>
            <div className="text-xs text-slate-400 mt-0.5">
              Speak move advisories when the board state changes on your turn
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.voiceEnabled}
            onChange={(e) => setSettings({ ...settings, voiceEnabled: e.target.checked })}
            className="w-4 h-4 accent-emerald-600 cursor-pointer"
          />
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-1">
          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-slate-300">Speech Rate</span>
              <span className="font-mono tabular-nums text-emerald-400">
                {settings.speechRate.toFixed(2)}x
              </span>
            </div>
            <input
              type="range"
              min="0.5"
              max="2.0"
              step="0.05"
              value={settings.speechRate}
              onChange={(e) =>
                setSettings({ ...settings, speechRate: parseFloat(e.target.value) })
              }
              className="w-full accent-emerald-600 cursor-pointer"
            />
          </div>

          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-slate-300">Speech Pitch</span>
              <span className="font-mono tabular-nums text-emerald-400">
                {settings.speechPitch.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min="0.5"
              max="2.0"
              step="0.05"
              value={settings.speechPitch}
              onChange={(e) =>
                setSettings({ ...settings, speechPitch: parseFloat(e.target.value) })
              }
              className="w-full accent-emerald-600 cursor-pointer"
            />
          </div>
        </div>
      </div>

      {/* Streaming Settings */}
      <div className="pt-6 border-t border-white/[0.07] space-y-5">
        <h3 className="text-xs font-medium text-slate-300">
          Adaptive Frame Capture & Network Resilience
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-slate-300">Target FPS</span>
              <span className="font-mono tabular-nums text-emerald-400">
                {settings.targetFps.toFixed(1)} fps
              </span>
            </div>
            <input
              type="range"
              min="0.5"
              max="10.0"
              step="0.5"
              value={settings.targetFps}
              onChange={(e) =>
                setSettings({ ...settings, targetFps: parseFloat(e.target.value) })
              }
              className="w-full accent-emerald-600 cursor-pointer"
            />
          </div>

          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-slate-300">JPEG Quality</span>
              <span className="font-mono tabular-nums text-emerald-400">
                {settings.jpegQuality}%
              </span>
            </div>
            <input
              type="range"
              min="30"
              max="95"
              step="5"
              value={settings.jpegQuality}
              onChange={(e) =>
                setSettings({ ...settings, jpegQuality: parseInt(e.target.value, 10) })
              }
              className="w-full accent-emerald-600 cursor-pointer"
            />
          </div>

          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-slate-300">Diff Threshold</span>
              <span className="font-mono tabular-nums text-emerald-400">
                {(settings.frameDiffThreshold * 100).toFixed(0)}%
              </span>
            </div>
            <input
              type="range"
              min="0.01"
              max="0.25"
              step="0.01"
              value={settings.frameDiffThreshold}
              onChange={(e) =>
                setSettings({ ...settings, frameDiffThreshold: parseFloat(e.target.value) })
              }
              className="w-full accent-emerald-600 cursor-pointer"
            />
          </div>
        </div>

        <label className="flex items-center justify-between gap-4 py-1 cursor-pointer">
          <div>
            <div className="text-sm text-slate-100">Automatic WebSocket Reconnection</div>
            <div className="text-xs text-slate-400 mt-0.5">
              Recover companion and dashboard links automatically after transient drops
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.autoReconnect}
            onChange={(e) => setSettings({ ...settings, autoReconnect: e.target.checked })}
            className="w-4 h-4 accent-emerald-600 cursor-pointer"
          />
        </label>
      </div>

      {error && (
        <div className="bg-rose-950/60 border border-rose-500/30 rounded-xl px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}
      {statusNote && (
        <div className="bg-emerald-950/60 border border-emerald-500/30 rounded-xl px-4 py-3 text-xs text-emerald-200">
          {statusNote}
        </div>
      )}

      <div className="pt-2 flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-medium rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Save className="w-3.5 h-3.5" />
          <span>{saving ? 'Saving...' : 'Save Configuration'}</span>
        </button>
      </div>
    </form>
  );
}
