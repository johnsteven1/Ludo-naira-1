import React, { useState } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, Mail, ShieldCheck, User } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import type { UserProfile } from '../types/ludo';

interface AuthScreenProps {
  onAuthenticated: (token: string, user: UserProfile) => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      if (mode === 'register') {
        const res = await apiClient.register({
          email: email.trim(),
          displayName: displayName.trim(),
          password,
        });
        onAuthenticated(res.token, res.user);
      } else {
        const res = await apiClient.login({
          email: email.trim(),
          password,
        });
        onAuthenticated(res.token, res.user);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070A0F] text-slate-100 relative overflow-hidden flex flex-col">
      {/* Subtle architectural atmosphere */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 ambient-grid opacity-80"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed -top-40 right-[8%] w-[640px] h-[520px] rounded-full bg-emerald-500/[0.08] blur-[120px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed -bottom-48 left-[5%] w-[520px] h-[420px] rounded-full bg-emerald-700/[0.06] blur-[120px]"
      />

      {/* Top Bar */}
      <header className="relative z-10 border-b border-white/[0.07] bg-[#070A0F]/75 backdrop-blur-md">
        <div className="max-w-[1360px] mx-auto px-6 md:px-10 h-16 flex items-center justify-between gap-8">
          <span className="font-display text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            LUDO AI LIVE
          </span>
          <div className="hidden sm:flex items-center gap-3 text-xs text-slate-400 whitespace-nowrap shrink-0">
            <span>External Visual Advisory</span>
            <span aria-hidden="true">·</span>
            <span>Manual Gameplay Only</span>
          </div>
          <span className="text-xs font-mono text-emerald-400 whitespace-nowrap shrink-0">
            Phase 1 Console
          </span>
        </div>
      </header>

      {/* Main Centered Split */}
      <main className="relative z-10 flex-1 flex items-center justify-center px-6 md:px-10 py-12">
        <div className="w-full max-w-[1160px] grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-center">
          {/* Left Editorial Overview */}
          <section className="lg:col-span-6 space-y-8">
            <div className="space-y-4">
              <div className="text-xs font-medium text-emerald-400 tracking-wide">
                Real-Time Android to Windows Intelligence
              </div>
              <h1 className="font-display text-3xl sm:text-4xl lg:text-[42px] font-semibold tracking-tight text-white leading-[1.15] [text-wrap:balance]">
                High-precision Ludo monitoring in a calm, glass-finished console.
              </h1>
              <p className="text-sm md:text-[15px] text-slate-400 leading-relaxed max-w-lg">
                Connect your Android companion app over an authenticated WebSocket link to observe
                board states, track the 12-stage session pipeline, and audit real-time diagnostics
                from your desktop.
              </p>
            </div>

            <div className="pt-6 border-t border-white/[0.08] space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
                <div>
                  <div className="font-mono text-xs text-emerald-400">01</div>
                  <div className="mt-1 text-sm font-medium text-slate-100">Authenticate</div>
                  <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                    Sign in to unlock your SQLite operator workspace.
                  </p>
                </div>
                <div>
                  <div className="font-mono text-xs text-emerald-400">02</div>
                  <div className="mt-1 text-sm font-medium text-slate-100">Pair Android</div>
                  <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                    Issue a scoped 24h token without sharing Play credentials.
                  </p>
                </div>
                <div>
                  <div className="font-mono text-xs text-emerald-400">03</div>
                  <div className="mt-1 text-sm font-medium text-slate-100">Advise Live</div>
                  <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                    Monitor connection health, state transitions, and logs.
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* Right Frosted Glass Auth Card */}
          <section className="lg:col-span-6">
            <div className="glass-panel rounded-2xl p-7 sm:p-9">
              <div className="flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-white/[0.07]">
                <div>
                  <h2 className="font-display text-xl font-semibold text-white">
                    {mode === 'login' ? 'Operator Sign In' : 'Create Operator Account'}
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    {mode === 'login'
                      ? 'Resume your live WebSocket monitoring session.'
                      : 'Register a persistent account in local SQLite.'}
                  </p>
                </div>

                <div className="flex items-center gap-1 p-1 rounded-xl bg-[#070A0F]/80 border border-white/[0.08] shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setErrorMessage(null);
                    }}
                    className={`px-3.5 py-1.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                      mode === 'login'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('register');
                      setErrorMessage(null);
                    }}
                    className={`px-3.5 py-1.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                      mode === 'register'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    Register
                  </button>
                </div>
              </div>

              <form onSubmit={handleSubmit} className="mt-6 space-y-4">
                {mode === 'register' && (
                  <div>
                    <label
                      htmlFor="auth-display-name"
                      className="block text-xs font-medium text-slate-300 mb-1.5"
                    >
                      Display Name
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="auth-display-name"
                        type="text"
                        required
                        minLength={2}
                        maxLength={60}
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Alex Mercer"
                        className="w-full bg-[#070A0F]/75 border border-white/[0.09] focus:border-emerald-500 focus:outline-none rounded-xl pl-10 pr-4 py-3 text-sm text-slate-100 placeholder:text-slate-600 transition-colors"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="operator@example.com"
                      className="w-full bg-[#070A0F]/75 border border-white/[0.09] focus:border-emerald-500 focus:outline-none rounded-xl pl-10 pr-4 py-3 text-sm text-slate-100 placeholder:text-slate-600 transition-colors"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="auth-password"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full bg-[#070A0F]/75 border border-white/[0.09] focus:border-emerald-500 focus:outline-none rounded-xl pl-10 pr-11 py-3 text-sm text-slate-100 placeholder:text-slate-600 transition-colors"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 p-1.5 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {errorMessage && (
                  <div
                    role="alert"
                    className="bg-rose-950/60 border border-rose-500/30 rounded-xl px-4 py-3 text-xs text-rose-200"
                  >
                    {errorMessage}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full mt-2 inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-medium text-sm py-3 px-5 rounded-xl transition-colors cursor-pointer"
                >
                  <span>
                    {submitting
                      ? mode === 'login'
                        ? 'Authenticating...'
                        : 'Creating Account...'
                      : mode === 'login'
                        ? 'Enter Command Console'
                        : 'Create Account & Continue'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              <div className="mt-6 pt-5 border-t border-white/[0.07] flex items-center justify-between gap-4 text-xs text-slate-400">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Salted scrypt hashing · Memory-only bearer session</span>
                </div>
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
