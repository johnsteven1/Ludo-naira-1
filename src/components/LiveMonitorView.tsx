import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  MonitorUp,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiClient, getAuthToken } from '../services/apiClient';
import {
  detectBrowserCaptureCapabilities,
  getUnsupportedCaptureMessage,
  useBrowserScreenShare,
} from '../hooks/useBrowserScreenShare';
import { useNativeMobileBridge } from '../hooks/useNativeAndroidBridge';
import type { SocketConnectionState } from '../hooks/useLudoSocket';
import type {
  FramePreviewPayload,
  LiveAiAnalysisPayload,
  RuntimeStatusPayload,
} from '../types/ludo';

interface LiveMonitorViewProps {
  status: RuntimeStatusPayload;
  latestFrame: FramePreviewPayload | null;
  latestAnalysis: LiveAiAnalysisPayload | null;
  socketState: SocketConnectionState;
  hasConnectedOnce: boolean;
  voiceEnabled: boolean;
  onToggleVoice: () => void;
  sendJson: (payload: Record<string, unknown>) => boolean;
  onRegisterAckHandler: (fn: (fps?: number, quality?: number) => void) => void;
}

export type LiveConnectionPhase =
  | 'Connecting'
  | 'Screen sharing active'
  | 'AI analyzing'
  | 'Connection lost'
  | 'Screen sharing stopped';

export function LiveMonitorView({
  status,
  latestFrame,
  latestAnalysis,
  socketState,
  hasConnectedOnce,
  voiceEnabled,
  onToggleVoice,
  sendJson,
  onRegisterAckHandler,
}: LiveMonitorViewProps) {
  const [frameImageError, setFrameImageError] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [startingAction, setStartingAction] = useState(false);
  const [hasStoppedLocally, setHasStoppedLocally] = useState(false);
  const lastSpokenKeyRef = useRef<string | null>(null);

  const {
    isNativeMobile,
    isNativeAndroid,
    isNativeiOS,
    nativeState,
    startNativeScreenSharing,
    stopNativeScreenSharing,
  } = useNativeMobileBridge();

  const browserCapabilities = detectBrowserCaptureCapabilities();
  const browserSupported = isNativeMobile || browserCapabilities.supported;

  const {
    capturing: browserCapturing,
    captureError,
    policyBlocked,
    displaySurface,
    startCapture,
    stopCapture,
    applyAdaptiveAck,
  } = useBrowserScreenShare({
    sendJson,
    isConnected: socketState === 'connected',
  });

  useEffect(() => {
    onRegisterAckHandler(applyAdaptiveAck);
  }, [onRegisterAckHandler, applyAdaptiveAck]);

  useEffect(() => {
    setFrameImageError(false);
  }, [latestFrame?.seq]);

  const activeAnalysis = latestAnalysis ?? status.latestAnalysis ?? null;
  const recommendedMove = activeAnalysis?.strategy?.hasRecommendation
    ? activeAnalysis.strategy.recommendedMove
    : null;
  const board = activeAnalysis?.board ?? null;

  const speakInstruction = useCallback(
    (text: string) => {
      if (!voiceEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) {
        return;
      }
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.02;
      utterance.pitch = 1.0;
      window.speechSynthesis.speak(utterance);
    },
    [voiceEnabled]
  );

  // Inside native Android/iOS hosts, native background VoiceCoach speaks even when Ludo Naira is in front;
  // in desktop/web dashboards, Web Speech API handles voice coaching directly.
  useEffect(() => {
    if (isNativeMobile) return;
    if (!recommendedMove || !voiceEnabled || !status.screenSharingActive) return;
    const key = `${activeAnalysis?.frameSeq ?? 0}:${recommendedMove.tokenId}:${board?.diceValue ?? 0}`;
    if (lastSpokenKeyRef.current === key) return;
    lastSpokenKeyRef.current = key;
    speakInstruction(recommendedMove.voiceInstruction);
  }, [
    isNativeMobile,
    recommendedMove,
    voiceEnabled,
    status.screenSharingActive,
    activeAnalysis?.frameSeq,
    board?.diceValue,
    speakInstruction,
  ]);

  const handleStartScreenSharing = async () => {
    setStartingAction(true);
    setActionNotice(null);
    setActionError(null);
    setHasStoppedLocally(false);

    try {
      // 1. Inside integrated native LUDO AI LIVE Android or iOS app: invoke official MediaProjection / ReplayKit
      if (isNativeMobile) {
        const token = getAuthToken() ?? '';
        const invoked = startNativeScreenSharing(token);
        if (invoked) {
          setActionNotice(
            isNativeiOS
              ? 'Tap Start Broadcast in the iOS ReplayKit prompt, then switch to Ludo Naira.'
              : 'Accept Android screen-capture permission to start sharing, then switch to Ludo Naira.'
          );
          return;
        }
      }

      // 2. Remote monitoring dashboard with an already-connected mobile device
      if (status.mobileConnected && status.mobileDevice) {
        const res = await apiClient.sendStreamCommand('start_screen_share');
        if (res.dispatched) {
          setActionNotice(
            res.platform === 'ios'
              ? 'Start the LUDO AI LIVE ReplayKit broadcast on your iPhone, then open Ludo Naira.'
              : 'Accept the screen-sharing permission dialog on your Android phone, then open Ludo Naira.'
          );
          return;
        }
      }

      // 3. Direct browser screen sharing (capability-checked via getDisplayMedia + Permissions-Policy)
      const started = await startCapture();
      if (started) {
        setActionNotice(
          'Screen sharing is live. Open or switch to Ludo Naira while keeping your shared screen visible for real-time AI move analysis.'
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to start screen sharing.');
    } finally {
      setStartingAction(false);
    }
  };

  const handleStopScreenSharing = async () => {
    setActionNotice(null);
    setActionError(null);
    setHasStoppedLocally(true);

    if (isNativeMobile) {
      stopNativeScreenSharing();
    }
    if (browserCapturing) {
      stopCapture(true);
    }
    if (status.mobileConnected) {
      try {
        await apiClient.sendStreamCommand('stop_screen_share');
      } catch {
        // Best-effort command relay
      }
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  // Strict frame-verified status — never display Screen sharing active without verified frames
  const isVerifiedSharing = status.screenSharingActive;
  const nativeCapturing = Boolean(isNativeMobile && nativeState?.capturing);
  const isWaitingForFrames =
    !isVerifiedSharing && (status.capturePending || browserCapturing || nativeCapturing);

  const isConnectionLost =
    socketState === 'reconnecting' ||
    (hasConnectedOnce && socketState === 'disconnected') ||
    Boolean(isNativeMobile && nativeState?.wsStatus === 'connection_lost');

  const isAiAnalyzing = isVerifiedSharing && Boolean(status.aiAnalyzing);

  const connectionPhase: LiveConnectionPhase = isConnectionLost
    ? 'Connection lost'
    : isAiAnalyzing
      ? 'AI analyzing'
      : isVerifiedSharing
        ? 'Screen sharing active'
        : socketState === 'connecting' || isWaitingForFrames || startingAction
          ? 'Connecting'
          : 'Screen sharing stopped';

  const surfaceLabel =
    displaySurface === 'monitor'
      ? 'Entire Screen'
      : displaySurface === 'window'
        ? 'Window'
        : displaySurface === 'browser'
          ? 'Browser Tab'
          : 'Browser';

  const deviceConnectionLabel = isConnectionLost
    ? 'Connection lost'
    : status.mobileConnected && status.mobileDevice
      ? `Connected (${status.mobileDevice.platform === 'ios' ? 'iPhone' : 'Android'})`
      : isVerifiedSharing
        ? `Connected (${isNativeiOS ? 'iPhone' : isNativeAndroid ? 'Android' : surfaceLabel})`
        : isWaitingForFrames
          ? 'Connecting'
          : !browserSupported
            ? policyBlocked || browserCapabilities.reason === 'permissions_policy_blocked'
              ? 'Blocked by Policy'
              : 'Unsupported Browser'
            : socketState === 'connected'
              ? isNativeiOS
                ? 'Ready (iPhone)'
                : isNativeAndroid
                  ? 'Ready (Android)'
                  : 'Ready (Browser)'
              : 'Connecting';

  const screenSharingLabel: LiveConnectionPhase = connectionPhase;

  const ludoDetectionLabel = !isVerifiedSharing
    ? 'Waiting'
    : activeAnalysis?.ludoDetected
      ? 'LUDO NAIRA DETECTED'
      : isAiAnalyzing
        ? 'AI analyzing'
        : 'SEARCHING FOR LUDO NAIRA';

  const boardRecognitionLabel = !isVerifiedSharing
    ? 'Waiting'
    : activeAnalysis?.boardRecognized
      ? 'BOARD RECOGNIZED'
      : activeAnalysis?.ludoDetected
        ? isAiAnalyzing
          ? 'AI analyzing'
          : 'Scanning board...'
        : 'Waiting';

  const currentTurnLabel = !isVerifiedSharing || !board?.boardRecognized
    ? 'Waiting'
    : board.gamePhase === 'GAME_OVER' && board.winner
      ? `${capitalize(board.winner)} Won`
      : board.isUserTurn
        ? `Your Turn (${capitalize(board.userColor !== 'unknown' ? board.userColor : board.activePlayer)}${board.diceVisible && board.diceValue > 0 ? ` · Dice ${board.diceValue}` : ''})`
        : board.activePlayer !== 'unknown'
          ? `Opponent Turn (${capitalize(board.activePlayer)})`
          : 'Detecting turn...';

  const aiRecommendationLabel = !isVerifiedSharing
    ? hasStoppedLocally
      ? 'Screen sharing stopped'
      : 'Waiting'
    : isAiAnalyzing && !recommendedMove
      ? 'AI analyzing'
      : recommendedMove
        ? recommendedMove.actionSummary
        : activeAnalysis?.errorMessage
          ? 'Analysis paused'
          : activeAnalysis?.strategy?.statusNote ?? 'Waiting for your turn';

  const tabWarningNotice =
    browserCapturing && displaySurface === 'browser'
      ? 'You shared a single browser tab. If you switch to Ludo Naira outside this tab, stop and choose Entire Screen or the Ludo Naira window.'
      : null;

  const nativeError = isNativeMobile ? nativeState?.lastError ?? null : null;
  const connectionLostNotice = isConnectionLost
    ? 'Connection lost to the live analysis server. Reconnecting automatically...'
    : null;

  const errorBannerText =
    nativeError ??
    actionError ??
    captureError ??
    connectionLostNotice ??
    (!browserSupported ? getUnsupportedCaptureMessage(browserCapabilities) : null);

  const anyCaptureActive =
    isVerifiedSharing || isWaitingForFrames || browserCapturing || nativeCapturing;

  return (
    <div className="space-y-6">
      {/* Primary Hero & 3-Control Command Surface */}
      <section className="glass-panel rounded-3xl p-6 sm:p-10 text-center relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[520px] h-[220px] rounded-full bg-emerald-500/[0.08] blur-[90px]"
        />

        <div className="relative z-10 max-w-2xl mx-auto space-y-5">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-emerald-400">
            <span
              className={`w-2 h-2 rounded-full ${
                connectionPhase === 'Connection lost'
                  ? 'bg-rose-400 animate-pulse'
                  : connectionPhase === 'AI analyzing'
                    ? 'bg-blue-400 animate-pulse'
                    : connectionPhase === 'Screen sharing active'
                      ? 'bg-emerald-400 animate-pulse'
                      : connectionPhase === 'Connecting'
                        ? 'bg-amber-400 animate-pulse'
                        : 'bg-slate-500'
              }`}
            />
            <span
              className={
                connectionPhase === 'Connection lost'
                  ? 'text-rose-300'
                  : connectionPhase === 'AI analyzing'
                    ? 'text-blue-300'
                    : connectionPhase === 'Connecting'
                      ? 'text-amber-300'
                      : connectionPhase === 'Screen sharing active'
                        ? 'text-emerald-400'
                        : 'text-slate-400'
              }
            >
              {connectionPhase}
            </span>
          </div>

          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
            Ready to play?
          </h1>

          <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
            {isNativeiOS
              ? 'Share your iPhone screen with Apple ReplayKit and let LUDO AI analyze your Ludo Naira game in real time.'
              : isNativeAndroid
                ? 'Share your Android screen and let LUDO AI analyze your Ludo Naira game in real time.'
                : 'Share your screen directly from your browser and let LUDO AI analyze your Ludo game in real time.'}
          </p>

          {/* Simple Control Panel: ONLY 3 Primary Controls */}
          <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3.5">
            <button
              type="button"
              onClick={handleStartScreenSharing}
              disabled={startingAction || browserCapturing || nativeCapturing}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-3 px-8 py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 disabled:opacity-60 text-slate-950 font-display text-sm sm:text-base font-bold tracking-wide shadow-[0_12px_36px_rgba(16,185,129,0.28)] transition-all cursor-pointer whitespace-nowrap"
            >
              <MonitorUp className="w-5 h-5 shrink-0" />
              <span>
                {startingAction
                  ? 'REQUESTING PERMISSION...'
                  : browserCapturing || nativeCapturing
                    ? 'SHARING ACTIVE'
                    : 'START LIVE SCREEN SHARING'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleStopScreenSharing}
              disabled={!anyCaptureActive}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-4 rounded-2xl glass-subtle hover:border-rose-400/40 disabled:opacity-40 text-slate-200 hover:text-rose-300 text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Square className="w-4 h-4 shrink-0" />
              <span>STOP SCREEN SHARING</span>
            </button>

            <button
              type="button"
              onClick={onToggleVoice}
              className={`w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-4 rounded-2xl glass-subtle text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                voiceEnabled
                  ? 'border-emerald-500/35 text-emerald-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {voiceEnabled ? (
                <Volume2 className="w-4 h-4 shrink-0 text-emerald-400" />
              ) : (
                <VolumeX className="w-4 h-4 shrink-0 text-slate-500" />
              )}
              <span>{voiceEnabled ? 'VOICE ON' : 'VOICE OFF'}</span>
            </button>
          </div>

          {(errorBannerText || tabWarningNotice || actionNotice) && (
            <div
              className={`mt-3 max-w-xl mx-auto rounded-2xl px-5 py-3.5 text-xs text-left flex items-start gap-2.5 border ${
                errorBannerText
                  ? 'bg-amber-950/40 border-amber-500/35 text-amber-100'
                  : tabWarningNotice
                    ? 'bg-amber-950/30 border-amber-500/25 text-amber-100'
                    : 'bg-white/[0.04] border-white/[0.08] text-slate-200'
              }`}
            >
              {errorBannerText && (
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              )}
              <p className="leading-relaxed">
                {errorBannerText || tabWarningNotice || actionNotice}
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Blue Recommendation Highlight Card */}
      {isVerifiedSharing && recommendedMove && (
        <section className="rounded-2xl bg-blue-500/12 border border-blue-400/40 px-6 py-5 shadow-[0_0_32px_rgba(59,130,246,0.16)] flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="w-11 h-11 rounded-2xl bg-blue-500/20 border border-blue-400/40 flex items-center justify-center shrink-0 mt-0.5">
              <Sparkles className="w-5 h-5 text-blue-300" />
            </div>
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                Recommended Move · {capitalize(recommendedMove.color)}
                {board?.diceVisible && board.diceValue > 0 ? ` · Dice ${board.diceValue}` : ''}
              </div>
              <div className="mt-1 font-display text-lg sm:text-xl font-bold text-white">
                {recommendedMove.actionSummary}
              </div>
              <p className="mt-1 text-xs sm:text-sm text-blue-100/85">
                {recommendedMove.shortExplanation} Make this move manually in Ludo Naira.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => speakInstruction(recommendedMove.voiceInstruction)}
            disabled={!voiceEnabled}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-500 hover:bg-blue-400 disabled:opacity-45 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Volume2 className="w-4 h-4" />
            <span>Speak Move</span>
          </button>
        </section>
      )}

      {/* 6-Item Live Status Strip */}
      <section className="glass-panel rounded-2xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.07]">
        <StatusCell
          label="Device Connection"
          value={deviceConnectionLabel}
          tone={
            isConnectionLost
              ? 'rose'
              : status.mobileConnected || isVerifiedSharing
                ? 'emerald'
                : !browserSupported
                  ? 'amber'
                  : 'muted'
          }
        />
        <StatusCell
          label="Screen-Sharing Status"
          value={screenSharingLabel}
          tone={
            connectionPhase === 'Connection lost'
              ? 'rose'
              : connectionPhase === 'AI analyzing'
                ? 'blue'
                : connectionPhase === 'Screen sharing active'
                  ? 'emerald'
                  : connectionPhase === 'Connecting'
                    ? 'amber'
                    : 'muted'
          }
        />
        <StatusCell
          label="Ludo Detection"
          value={ludoDetectionLabel}
          tone={
            activeAnalysis?.ludoDetected
              ? 'emerald'
              : isAiAnalyzing
                ? 'blue'
                : isVerifiedSharing
                  ? 'amber'
                  : 'muted'
          }
        />
        <StatusCell
          label="Board Recognition"
          value={boardRecognitionLabel}
          tone={
            activeAnalysis?.boardRecognized
              ? 'emerald'
              : isAiAnalyzing && activeAnalysis?.ludoDetected
                ? 'blue'
                : 'muted'
          }
          borderTop
        />
        <StatusCell
          label="Current Turn"
          value={currentTurnLabel}
          tone={board?.isUserTurn ? 'blue' : 'muted'}
          borderTop
        />
        <StatusCell
          label="AI Recommendation"
          value={aiRecommendationLabel}
          tone={
            recommendedMove || isAiAnalyzing
              ? 'blue'
              : activeAnalysis?.errorMessage
                ? 'rose'
                : 'muted'
          }
          borderTop
        />
      </section>

      {/* Live Screen & Blue Highlight Viewport */}
      {(isVerifiedSharing || isWaitingForFrames || latestFrame) && (
        <section className="glass-panel rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/[0.07] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span
                className={`w-2 h-2 rounded-full ${
                  isConnectionLost
                    ? 'bg-rose-400 animate-pulse'
                    : isAiAnalyzing
                      ? 'bg-blue-400 animate-pulse'
                      : isVerifiedSharing
                        ? 'bg-emerald-400 animate-pulse'
                        : 'bg-amber-400'
                }`}
              />
              <span className="font-display text-sm font-semibold text-white">
                {isConnectionLost
                  ? 'Connection lost — attempting to reconnect...'
                  : isAiAnalyzing
                    ? 'AI analyzing live frame...'
                    : isVerifiedSharing
                      ? activeAnalysis?.ludoDetected
                        ? activeAnalysis.boardRecognized
                          ? 'BOARD RECOGNIZED'
                          : 'LUDO NAIRA DETECTED'
                        : 'AI STATUS: SEARCHING FOR LUDO NAIRA'
                      : 'Connecting — waiting for first live frame...'}
              </span>
            </div>
            {latestFrame && (
              <span className="text-xs font-mono text-slate-400 tabular-nums">
                {latestFrame.metrics.fps.toFixed(1)} fps
              </span>
            )}
          </div>

          <div className="p-4 sm:p-6 bg-[#05070B] flex items-center justify-center min-h-[340px]">
            {latestFrame && !frameImageError ? (
              <div className="relative inline-block max-h-[540px]">
                <img
                  src={latestFrame.dataUrl}
                  alt="Live shared screen"
                  referrerPolicy="no-referrer"
                  onError={() => setFrameImageError(true)}
                  className="max-h-[540px] max-w-full object-contain rounded-xl border border-white/[0.08]"
                />
                {recommendedMove && (
                  <div
                    style={{
                      left: `${recommendedMove.highlightPercent.x}%`,
                      top: `${recommendedMove.highlightPercent.y}%`,
                    }}
                    className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
                  >
                    <div className="w-12 h-12 rounded-full border-[3px] border-blue-400 bg-blue-500/25 shadow-[0_0_24px_rgba(59,130,246,0.75)] animate-pulse" />
                    <span className="mt-1.5 px-2.5 py-0.5 rounded-md bg-blue-600 text-white font-display text-[11px] font-bold shadow-lg whitespace-nowrap">
                      {recommendedMove.tokenId}
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center max-w-sm space-y-2 py-12">
                <p className="text-sm font-medium text-slate-200">
                  {isWaitingForFrames
                    ? 'Connecting — waiting for screen-sharing permission...'
                    : 'Live screen connected'}
                </p>
                <p className="text-xs text-slate-400">
                  Open Ludo Naira once screen sharing begins. Live frames appear automatically for real-time AI move analysis.
                </p>
              </div>
            )}
          </div>

          {activeAnalysis?.errorMessage && (
            <div className="px-6 py-3 border-t border-white/[0.07] bg-rose-950/40 text-xs text-rose-200">
              {activeAnalysis.errorMessage}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function StatusCell({
  label,
  value,
  tone,
  borderTop = false,
}: {
  label: string;
  value: string;
  tone: 'emerald' | 'blue' | 'amber' | 'rose' | 'muted';
  borderTop?: boolean;
}) {
  const toneClass =
    tone === 'emerald'
      ? 'text-emerald-400'
      : tone === 'blue'
        ? 'text-blue-300'
        : tone === 'amber'
          ? 'text-amber-300'
          : tone === 'rose'
            ? 'text-rose-300'
            : 'text-slate-300';

  return (
    <div className={`px-6 py-4 ${borderTop ? 'lg:border-t lg:border-white/[0.07]' : ''}`}>
      <div className="text-xs text-slate-400">{label}</div>
      <div className={`mt-1.5 font-display text-sm font-semibold truncate ${toneClass}`}>
        {value}
      </div>
    </div>
  );
}

function capitalize(str: string): string {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}
