import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LogOut, Menu, X } from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { LiveMonitorView } from './components/LiveMonitorView';
import { SessionHistoryView } from './components/SessionHistoryView';
import { SettingsView } from './components/SettingsView';
import { AdminDeveloperView } from './components/AdminDeveloperView';
import { apiClient, getAuthToken } from './services/apiClient';
import { useLudoSocket, type FrameAckPayload } from './hooks/useLudoSocket';
import { useNativeAndroidBridge } from './hooks/useNativeAndroidBridge';
import type {
  FramePreviewPayload,
  LiveAiAnalysisPayload,
  RuntimeStatusPayload,
  UserProfile,
  UserSettings,
} from './types/ludo';

type NavTab = 'monitor' | 'history' | 'settings' | 'admin';

const NAV_ITEMS: { id: NavTab; label: string }[] = [
  { id: 'monitor', label: 'Live Play' },
  { id: 'history', label: 'Sessions' },
  { id: 'settings', label: 'Preferences' },
  { id: 'admin', label: 'Admin / Developer' },
];

const INITIAL_STATUS: RuntimeStatusPayload = {
  dashboardClients: 0,
  mobileConnected: false,
  mobileDevice: null,
  androidConnected: false,
  androidDevice: null,
  screenSharingActive: false,
  capturePending: false,
  capturePlatform: null,
  captureDeviceName: null,
  sessionState: 'DISCONNECTED',
  activeSession: null,
  latestAnalysis: null,
  recentEvents: [],
};

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('monitor');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [status, setStatus] = useState<RuntimeStatusPayload>(INITIAL_STATUS);
  const [latestFrame, setLatestFrame] = useState<FramePreviewPayload | null>(null);
  const [latestAnalysis, setLatestAnalysis] = useState<LiveAiAnalysisPayload | null>(null);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [userSettings, setUserSettings] = useState<UserSettings | null>(null);
  const ackHandlerRef = useRef<((fps?: number, quality?: number) => void) | null>(null);
  const { syncAuthSession, clearAuthSession, syncVoiceEnabled } = useNativeAndroidBridge();

  const handleStatusUpdate = useCallback((nextStatus: RuntimeStatusPayload) => {
    setStatus((prev) => ({
      ...nextStatus,
      recentEvents: nextStatus.recentEvents ?? prev.recentEvents,
    }));
    if (nextStatus.latestAnalysis) {
      setLatestAnalysis(nextStatus.latestAnalysis);
    }
    if (!nextStatus.screenSharingActive && !nextStatus.capturePending) {
      setLatestFrame(null);
      if (!nextStatus.latestAnalysis) {
        setLatestAnalysis(null);
      }
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    if (!getAuthToken()) return;
    try {
      const latest = await apiClient.getStatus();
      setStatus(latest);
      if (latest.latestAnalysis) {
        setLatestAnalysis(latest.latestAnalysis);
      }
      if (!latest.screenSharingActive && !latest.capturePending) {
        setLatestFrame(null);
      }
    } catch {
      // Handled via WebSocket reconnect / auth expiry
    }
  }, []);

  const { socketState, hasConnectedOnce, sendJson } = useLudoSocket({
    token,
    onStatusUpdate: useCallback(
      (nextStatus: RuntimeStatusPayload) => {
        handleStatusUpdate(nextStatus);
      },
      [handleStatusUpdate]
    ),
    onFramePreview: useCallback((frame: FramePreviewPayload) => {
      setLatestFrame(frame);
    }, []),
    onAiAnalysis: useCallback((analysis: LiveAiAnalysisPayload) => {
      setLatestAnalysis(analysis);
    }, []),
    onFrameAck: useCallback((ack: FrameAckPayload) => {
      ackHandlerRef.current?.(ack.recommendedFps, ack.recommendedJpegQuality);
    }, []),
  });

  useEffect(() => {
    if (!token) return;
    syncAuthSession(token);
    void refreshStatus();
    apiClient
      .getSettings()
      .then((res) => {
        setUserSettings(res.settings);
        setVoiceEnabled(res.settings.voiceEnabled);
        syncVoiceEnabled(res.settings.voiceEnabled);
      })
      .catch(() => {
        // Ignore transient fetch failure
      });
  }, [token, refreshStatus, syncAuthSession, syncVoiceEnabled]);

  const handleToggleVoice = async () => {
    const next = !voiceEnabled;
    setVoiceEnabled(next);
    syncVoiceEnabled(next);
    if (!next && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    try {
      await apiClient.updateSettings({ voiceEnabled: next });
    } catch {
      // Keep responsive toggle state
    }
  };

  const handleAuthenticated = (newToken: string, authenticatedUser: UserProfile) => {
    setToken(newToken);
    setUser(authenticatedUser);
    syncAuthSession(newToken);
  };

  const handleLogout = async () => {
    clearAuthSession();
    await apiClient.logout();
    setToken(null);
    setUser(null);
    setStatus(INITIAL_STATUS);
    setLatestFrame(null);
    setLatestAnalysis(null);
  };

  const registerAckHandler = useCallback((fn: (fps?: number, quality?: number) => void) => {
    ackHandlerRef.current = fn;
  }, []);

  if (!token || !user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="min-h-screen bg-[#070A0F] text-slate-100 relative flex flex-col">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 ambient-grid opacity-60"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed -top-48 left-1/2 -translate-x-1/2 w-[780px] h-[360px] rounded-full bg-emerald-500/[0.06] blur-[120px]"
      />

      {/* Sticky Glass 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#070A0F]/80 backdrop-blur-xl">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-10 h-16 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-1.5 text-slate-400 hover:text-white cursor-pointer"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('monitor')}
              className="font-display text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              LUDO AI LIVE
            </button>
          </div>

          <nav className="hidden md:flex items-center gap-7" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span>{item.label}</span>
                  {isActive && (
                    <span className="absolute inset-x-0 bottom-0 h-[2px] bg-emerald-500 rounded-full" />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden sm:inline text-xs text-slate-400 truncate max-w-[160px]">
              {user.displayName}
            </span>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-200 glass-subtle hover:border-white/20 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-[82vw] glass-panel border-r border-white/10 flex flex-col z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-white/[0.08]">
              <span className="font-display text-base font-bold text-white">LUDO AI LIVE</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-4 space-y-1">
              {NAV_ITEMS.map((item) => {
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      isActive
                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                        : 'text-slate-400 hover:text-white hover:bg-white/[0.04]'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-white/[0.08] text-xs">
              <div className="text-slate-200 font-medium truncate">{user.displayName}</div>
              <div className="text-slate-500 truncate mt-0.5">{user.email}</div>
            </div>
          </aside>
        </div>
      )}

      <main className="relative z-10 flex-1 max-w-[1320px] w-full mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-8">
        {activeTab === 'monitor' && (
          <LiveMonitorView
            status={status}
            latestFrame={latestFrame}
            latestAnalysis={latestAnalysis}
            socketState={socketState}
            hasConnectedOnce={hasConnectedOnce}
            voiceEnabled={voiceEnabled}
            userSettings={userSettings}
            onToggleVoice={handleToggleVoice}
            sendJson={sendJson}
            onRegisterAckHandler={registerAckHandler}
          />
        )}
        {activeTab === 'history' && <SessionHistoryView />}
        {activeTab === 'settings' && <SettingsView />}
        {activeTab === 'admin' && <AdminDeveloperView />}
      </main>
    </div>
  );
}
