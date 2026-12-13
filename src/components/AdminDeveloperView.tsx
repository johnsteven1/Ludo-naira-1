import React, { useState } from 'react';
import { Check, Copy, Cpu, KeyRound, ShieldAlert, Smartphone, Terminal } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import { SystemLogsView } from './SystemLogsView';
import type { MobilePlatform } from '../types/ludo';

export function AdminDeveloperView() {
  const [pairingPlatform, setPairingPlatform] = useState<MobilePlatform>('android');
  const [pairingToken, setPairingToken] = useState<string | null>(null);
  const [pairingExpiresAt, setPairingExpiresAt] = useState<number | null>(null);
  const [generatingToken, setGeneratingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedWs, setCopiedWs] = useState(false);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const wsUrl =
    typeof window !== 'undefined'
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`
      : 'ws://localhost:3000/ws';

  const handleGenerateToken = async () => {
    setGeneratingToken(true);
    setTokenError(null);
    try {
      const res = await apiClient.createMobileToken(pairingPlatform);
      setPairingToken(res.token ?? res.androidToken);
      setPairingExpiresAt(res.expiresAt);
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Failed to generate pairing token');
    } finally {
      setGeneratingToken(false);
    }
  };

  const copyText = async (value: string, which: 'token' | 'ws') => {
    try {
      await navigator.clipboard.writeText(value);
      if (which === 'token') {
        setCopiedToken(true);
        window.setTimeout(() => setCopiedToken(false), 1800);
      } else {
        setCopiedWs(true);
        window.setTimeout(() => setCopiedWs(false), 1800);
      }
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Native Build & Companion Setup Reference */}
        <section className="lg:col-span-7 glass-panel rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="flex items-center gap-3 pb-4 border-b border-white/[0.07]">
            <Smartphone className="w-5 h-5 text-emerald-400 shrink-0" />
            <div>
              <h2 className="font-display text-base font-semibold text-white">
                Admin & Developer Configuration
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Native Android MediaProjection, iPhone ReplayKit Extension, Cloud Builds & API Endpoints
              </p>
            </div>
          </div>

          {/* Pairing Token Dock for Native Companion Testing */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs font-semibold text-slate-200">
                Companion Pairing Token Generator
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 p-1 rounded-xl bg-[#070A0F]/80 border border-white/[0.08]">
                  {(['android', 'ios'] as const).map((platform) => (
                    <button
                      key={platform}
                      type="button"
                      onClick={() => {
                        setPairingPlatform(platform);
                        setPairingToken(null);
                        setPairingExpiresAt(null);
                      }}
                      className={`px-3 py-1 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                        pairingPlatform === platform
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {platform === 'android' ? 'Android' : 'iPhone (iOS)'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={handleGenerateToken}
                  disabled={generatingToken}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-medium rounded-xl transition-colors cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>{generatingToken ? 'Issuing...' : 'Issue Token'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="glass-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-500">WebSocket URL</div>
                  <div className="text-xs font-mono text-slate-200 truncate mt-0.5">{wsUrl}</div>
                </div>
                <button
                  type="button"
                  onClick={() => copyText(wsUrl, 'ws')}
                  className="text-slate-400 hover:text-white p-1.5 shrink-0 cursor-pointer"
                >
                  {copiedWs ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              <div className="glass-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-500">
                    {pairingPlatform === 'ios' ? 'iOS' : 'Android'} Bearer Token
                    {pairingExpiresAt
                      ? ` · Exp ${new Date(pairingExpiresAt).toLocaleTimeString()}`
                      : ''}
                  </div>
                  <div className="text-xs font-mono text-slate-200 truncate mt-0.5">
                    {pairingToken ?? 'Click Issue Token'}
                  </div>
                </div>
                {pairingToken && (
                  <button
                    type="button"
                    onClick={() => copyText(pairingToken, 'token')}
                    className="text-slate-400 hover:text-white p-1.5 shrink-0 cursor-pointer"
                  >
                    {copiedToken ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
              </div>
            </div>
            {tokenError && <div className="text-xs text-rose-400">{tokenError}</div>}
          </div>

          {/* Cloud Build & Signing Notes */}
          <div className="pt-4 border-t border-white/[0.07] space-y-3 text-xs text-slate-300 leading-relaxed">
            <div className="flex items-center gap-2 font-semibold text-white">
              <Cpu className="w-4 h-4 text-emerald-400" />
              <span>Automated Cloud Builds (.APK & .IPA)</span>
            </div>
            <p>
              <span className="text-white font-medium">Android (.apk):</span> Built via{' '}
              <span className="font-mono text-emerald-400">.github/workflows/build-android.yml</span>{' '}
              from <span className="font-mono text-slate-200">android-companion/</span> using{' '}
              MediaProjection + ImageReader JPEG capture. Add GitHub secrets{' '}
              <span className="font-mono">ANDROID_KEYSTORE_BASE64</span>,{' '}
              <span className="font-mono">KEYSTORE_PASSWORD</span>, <span className="font-mono">KEY_ALIAS</span>, and{' '}
              <span className="font-mono">KEY_PASSWORD</span> for release signing (debug APK builds automatically without secrets).
            </p>
            <p>
              <span className="text-white font-medium">iPhone (.ipa):</span> Built via{' '}
              <span className="font-mono text-emerald-400">.github/workflows/build-ios.yml</span> on{' '}
              <span className="font-mono">macos-latest</span> from{' '}
              <span className="font-mono text-slate-200">ios-companion/</span> (SwiftUI Host +{' '}
              <span className="font-mono">RPBroadcastSampleHandler</span> ReplayKit extension). Signed device distribution requires an Apple Developer membership ($99/yr), App Group <span className="font-mono">group.com.ludoailive.shared</span>, and provisioning profiles configured in repository secrets.
            </p>
          </div>
        </section>

        <div className="lg:col-span-5 space-y-6">
          <section className="glass-panel rounded-2xl p-6 space-y-3">
            <div className="flex items-center gap-2.5 text-sm font-medium text-white">
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
              <span>Advisory Compliance</span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              LUDO AI LIVE is strictly a passive advisory assistant. It never injects touch events,
              never automates Ludo Naira moves, and never collects Google Play, Apple ID, or Ludo
              Naira passwords.
            </p>
          </section>

          <section className="glass-panel rounded-2xl p-6 space-y-3">
            <div className="flex items-center gap-2.5 text-sm font-medium text-white">
              <Terminal className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Backend API & Stream Endpoints</span>
            </div>
            <div className="glass-subtle rounded-xl p-4 font-mono text-xs text-slate-300 space-y-2 overflow-x-auto">
              <div>GET  {origin}/api/health</div>
              <div>POST {origin}/api/auth/login</div>
              <div>POST {origin}/api/devices/mobile-token</div>
              <div>POST {origin}/api/stream/command</div>
              <div>GET  {origin}/api/status</div>
              <div>GET  {origin}/api/sessions/latest-frame</div>
              <div>WS   {wsUrl}</div>
            </div>
          </section>
        </div>
      </div>

      {/* Technical Diagnostics & Logs */}
      <SystemLogsView />
    </div>
  );
}
