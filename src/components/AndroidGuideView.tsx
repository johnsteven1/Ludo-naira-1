import React from 'react';
import { ShieldAlert, Smartphone, Terminal } from 'lucide-react';

export function AndroidGuideView() {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const wsUrl =
    typeof window !== 'undefined'
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`
      : 'ws://localhost:3000/ws';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <section className="lg:col-span-7 glass-panel rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="flex items-center gap-3 pb-4 border-b border-white/[0.07]">
          <Smartphone className="w-5 h-5 text-emerald-400 shrink-0" />
          <div>
            <h2 className="font-display text-base font-semibold text-white">
              Multi-Platform Mobile Setup
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Unified LUDO AI LIVE backend supporting Android MediaProjection & iPhone ReplayKit
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <h3 className="text-xs font-semibold text-emerald-400 uppercase tracking-wider">
            Android Companion (android-companion/)
          </h3>
          <ol className="space-y-2.5 text-xs text-slate-300 leading-relaxed list-decimal list-inside">
            <li>
              Sign in with your LUDO AI LIVE email and password, or generate an{' '}
              <span className="text-white font-medium">Android</span> pairing token in Live Monitor.
            </li>
            <li>
              Point the companion app to <span className="font-mono text-emerald-400">{origin}</span>{' '}
              and WebSocket <span className="font-mono text-emerald-400">{wsUrl}</span>.
            </li>
            <li>
              Tap <span className="text-white font-medium">SHARE MY SCREEN</span> to grant Android
              MediaProjection permission (capture module installs in Phase 3) and open Ludo Naira manually.
            </li>
          </ol>
        </div>

        <div className="pt-4 border-t border-white/[0.07] space-y-3">
          <h3 className="text-xs font-semibold text-emerald-400 uppercase tracking-wider">
            iPhone Companion (ReplayKit — Phase 4)
          </h3>
          <ol className="space-y-2.5 text-xs text-slate-300 leading-relaxed list-decimal list-inside">
            <li>
              Backend WebSocket streaming, JPEG frame validation, and{' '}
              <span className="font-mono text-slate-200">ios</span> pairing tokens are active now in
              Phase 2.
            </li>
            <li>
              Native Swift host app + ReplayKit Broadcast Upload Extension (
              <span className="font-mono text-slate-200">ios-companion/</span>) will be added in Phase
              4 with GitHub Actions macOS build support.
            </li>
            <li>
              Apple requires an Apple Developer membership for signed device installation (.ipa)
              outside a simulator.
            </li>
          </ol>
        </div>
      </section>

      <div className="lg:col-span-5 space-y-6">
        <section className="glass-panel rounded-2xl p-6 space-y-3">
          <div className="flex items-center gap-2.5 text-sm font-medium text-white">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Advisory Compliance</span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            LUDO AI LIVE is strictly a passive advisory system. It never injects touch events,
            never automates Ludo Naira moves, and never requests Google Play, Apple ID, or Ludo
            Naira passwords.
          </p>
        </section>

        <section className="glass-panel rounded-2xl p-6 space-y-3">
          <div className="flex items-center gap-2.5 text-sm font-medium text-white">
            <Terminal className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Phase 2 Streaming Endpoints</span>
          </div>
          <div className="glass-subtle rounded-xl p-4 font-mono text-xs text-slate-300 space-y-2 overflow-x-auto">
            <div>GET  {origin}/api/health</div>
            <div>POST {origin}/api/auth/login</div>
            <div>POST {origin}/api/devices/mobile-token</div>
            <div>GET  {origin}/api/status</div>
            <div>GET  {origin}/api/sessions/latest-frame</div>
            <div>WS   {wsUrl}</div>
          </div>
        </section>
      </div>
    </div>
  );
}
