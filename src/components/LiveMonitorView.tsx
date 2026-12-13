import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CameraOff,
  CheckCircle2,
  MonitorUp,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Square,
  SwitchCamera,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiClient, getAuthToken } from '../services/apiClient';
import {
  detectBrowserCaptureCapabilities,
  getUnsupportedCaptureMessage,
  useBrowserScreenShare,
} from '../hooks/useBrowserScreenShare';
import {
  detectBrowserCameraCapabilities,
  getUnsupportedCameraMessage,
  useBrowserCamera,
} from '../hooks/useBrowserCamera';
import { useNativeMobileBridge } from '../hooks/useNativeAndroidBridge';
import type { SocketConnectionState } from '../hooks/useLudoSocket';
import type {
  FramePreviewPayload,
  LiveAiAnalysisPayload,
  LudoColor,
  RuntimeStatusPayload,
  UserSettings,
} from '../types/ludo';
import { CameraPositionGuide } from './CameraPositionGuide';

interface LiveMonitorViewProps {
  status: RuntimeStatusPayload;
  latestFrame: FramePreviewPayload | null;
  latestAnalysis: LiveAiAnalysisPayload | null;
  socketState: SocketConnectionState;
  hasConnectedOnce: boolean;
  voiceEnabled: boolean;
  userSettings?: UserSettings | null;
  onToggleVoice: () => void;
  sendJson: (payload: Record<string, unknown>) => boolean;
  onRegisterAckHandler: (fn: (fps?: number, quality?: number) => void) => void;
}

export type CaptureInputMode = 'camera' | 'screen';

export type LiveConnectionPhase =
  | 'Connecting'
  | 'Camera active'
  | 'Screen sharing active'
  | 'AI analyzing'
  | 'Connection lost'
  | 'Camera stopped'
  | 'Screen sharing stopped';

const PLAYER_BADGE_STYLES: Record<LudoColor, string> = {
  red: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
  green: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
  yellow: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  blue: 'bg-blue-500/15 text-blue-300 border-blue-500/35',
};

export function LiveMonitorView({
  status,
  latestFrame,
  latestAnalysis,
  socketState,
  hasConnectedOnce,
  voiceEnabled,
  userSettings,
  onToggleVoice,
  sendJson,
  onRegisterAckHandler,
}: LiveMonitorViewProps) {
  const [inputMode, setInputMode] = useState<CaptureInputMode>('camera');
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

  const browserCaptureCaps = detectBrowserCaptureCapabilities();
  const browserScreenSupported = isNativeMobile || browserCaptureCaps.supported;

  const browserCameraCaps = detectBrowserCameraCapabilities();
  const browserCameraSupported = browserCameraCaps.supported;

  const {
    capturing: browserCapturing,
    captureError: screenCaptureError,
    policyBlocked: screenPolicyBlocked,
    displaySurface,
    startCapture: startScreenCapture,
    stopCapture: stopScreenCapture,
    applyAdaptiveAck: applyScreenAdaptiveAck,
  } = useBrowserScreenShare({
    sendJson,
    isConnected: socketState === 'connected',
  });

  const {
    cameraActive,
    startingCamera,
    cameraError,
    devices: cameraDevices,
    selectedDeviceId,
    activeDeviceLabel,
    facingMode,
    cvMetrics,
    framesTransmitted,
    framesSkippedIdentical,
    framesSkippedLowVisibility,
    targetFps: cameraFps,
    jpegQuality: cameraJpegQuality,
    autoVisibilityGate,
    attachStreamToVideo,
    startCamera,
    stopCamera,
    switchCamera,
    setManualFps,
    setManualJpegQuality,
    setAutoVisibilityGate,
    triggerManualCapture,
    applyAdaptiveAck: applyCameraAdaptiveAck,
  } = useBrowserCamera({
    sendJson,
    isConnected: socketState === 'connected',
    initialFps: userSettings?.targetFps ?? 2.0,
    initialJpegQuality: userSettings?.jpegQuality ?? 75,
    frameDiffThreshold: userSettings?.frameDiffThreshold ?? 0.035,
  });

  useEffect(() => {
    onRegisterAckHandler((fps, quality) => {
      if (inputMode === 'camera') {
        applyCameraAdaptiveAck(fps, quality);
      } else {
        applyScreenAdaptiveAck(fps, quality);
      }
    });
  }, [inputMode, onRegisterAckHandler, applyCameraAdaptiveAck, applyScreenAdaptiveAck]);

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
      utterance.rate = userSettings?.speechRate ?? 1.02;
      utterance.pitch = userSettings?.speechPitch ?? 1.0;
      window.speechSynthesis.speak(utterance);
    },
    [voiceEnabled, userSettings?.speechRate, userSettings?.speechPitch]
  );

  // Speak recommended move automatically in Live Camera mode or browser/remote Screen Share mode
  useEffect(() => {
    if (isNativeMobile && !cameraActive) return;
    const streamLive = cameraActive || status.screenSharingActive;
    if (!recommendedMove || !voiceEnabled || !streamLive) return;
    const key = `${activeAnalysis?.frameSeq ?? 0}:${recommendedMove.tokenId}:${board?.diceValue ?? 0}`;
    if (lastSpokenKeyRef.current === key) return;
    lastSpokenKeyRef.current = key;
    speakInstruction(recommendedMove.voiceInstruction);
  }, [
    isNativeMobile,
    cameraActive,
    recommendedMove,
    voiceEnabled,
    status.screenSharingActive,
    activeAnalysis?.frameSeq,
    board?.diceValue,
    speakInstruction,
  ]);

  const handleModeSwitch = (nextMode: CaptureInputMode) => {
    if (nextMode === inputMode) return;
    setActionNotice(null);
    setActionError(null);
    if (nextMode === 'camera' && browserCapturing) {
      stopScreenCapture(true);
    }
    if (nextMode === 'screen' && cameraActive) {
      stopCamera(true);
    }
    setInputMode(nextMode);
  };

  const handleStartLiveCamera = async () => {
    setActionNotice(null);
    setActionError(null);
    setHasStoppedLocally(false);
    if (browserCapturing) {
      stopScreenCapture(false);
    }
    const started = await startCamera(selectedDeviceId ?? undefined);
    if (started) {
      setActionNotice(
        'Point your rear camera at the screen displaying Ludo Naira. Make sure the entire game board is visible and well lit.'
      );
    }
  };

  const handleStopCamera = () => {
    setActionNotice(null);
    setActionError(null);
    setHasStoppedLocally(true);
    stopCamera(true);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  const handleStartScreenSharing = async () => {
    setStartingAction(true);
    setActionNotice(null);
    setActionError(null);
    setHasStoppedLocally(false);

    try {
      if (cameraActive) {
        stopCamera(false);
      }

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

      const started = await startScreenCapture();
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
      stopScreenCapture(true);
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

  const isCameraMode = inputMode === 'camera';
  const isVerifiedSharing = status.screenSharingActive;
  const nativeCapturing = Boolean(isNativeMobile && nativeState?.capturing);
  const isWaitingForFrames =
    !isVerifiedSharing && (status.capturePending || browserCapturing || nativeCapturing || cameraActive);

  const isConnectionLost =
    socketState === 'reconnecting' ||
    (hasConnectedOnce && socketState === 'disconnected') ||
    (!isCameraMode && Boolean(isNativeMobile && nativeState?.wsStatus === 'connection_lost'));

  const isStreamLive = isCameraMode ? cameraActive : isVerifiedSharing;
  const isAiAnalyzing = (isCameraMode ? cameraActive : isVerifiedSharing) && Boolean(status.aiAnalyzing);

  const connectionPhase: LiveConnectionPhase = isConnectionLost
    ? 'Connection lost'
    : isAiAnalyzing
      ? 'AI analyzing'
      : isCameraMode
        ? cameraActive
          ? 'Camera active'
          : startingCamera
            ? 'Connecting'
            : 'Camera stopped'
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

  const cameraConnectionLabel = isConnectionLost
    ? 'Connection lost (reconnecting...)'
    : cameraError
      ? 'Camera unavailable'
      : cameraActive
        ? `Connected · ${facingMode === 'environment' ? 'Rear Camera' : facingMode === 'user' ? 'Front Camera' : activeDeviceLabel ?? 'Camera'}`
        : !browserCameraSupported
          ? 'Unsupported Browser'
          : socketState === 'connected'
            ? 'Ready (Browser Camera)'
            : 'Connecting';

  const deviceConnectionLabel = isCameraMode
    ? cameraConnectionLabel
    : isConnectionLost
      ? 'Connection lost'
      : status.mobileConnected && status.mobileDevice
        ? `Connected (${status.mobileDevice.platform === 'ios' ? 'iPhone' : 'Android'})`
        : isVerifiedSharing
          ? `Connected (${isNativeiOS ? 'iPhone' : isNativeAndroid ? 'Android' : surfaceLabel})`
          : isWaitingForFrames
            ? 'Connecting'
            : !browserScreenSupported
              ? screenPolicyBlocked || browserCaptureCaps.reason === 'permissions_policy_blocked'
                ? 'Blocked by Policy'
                : 'Unsupported Browser'
              : socketState === 'connected'
                ? isNativeiOS
                  ? 'Ready (iPhone)'
                  : isNativeAndroid
                    ? 'Ready (Android)'
                    : 'Ready (Browser)'
                : 'Connecting';

  const cameraOnOffLabel = cameraActive ? 'Camera ON' : 'Camera OFF';

  const aiAnalysisStatusLabel = !isStreamLive
    ? 'Idle'
    : isAiAnalyzing
      ? 'AI Analyzing'
      : isCameraMode && cvMetrics && !cvMetrics.boardSufficientlyVisible && !activeAnalysis?.boardRecognized
        ? 'Need Clearer View'
        : recommendedMove
          ? 'Recommendation Ready'
          : activeAnalysis?.boardRecognized
            ? 'Board Recognized'
            : activeAnalysis?.ludoDetected
              ? 'Ludo Detected'
              : activeAnalysis?.errorMessage
                ? 'Paused'
                : 'Searching for Ludo';

  const ludoDetectionLabel = !isStreamLive
    ? 'Waiting'
    : activeAnalysis?.ludoDetected
      ? 'LUDO NAIRA DETECTED'
      : isAiAnalyzing
        ? 'AI analyzing'
        : 'SEARCHING FOR LUDO NAIRA';

  const boardRecognitionLabel = !isStreamLive
    ? 'Waiting'
    : activeAnalysis?.boardRecognized
      ? 'BOARD RECOGNIZED'
      : activeAnalysis?.ludoDetected
        ? isAiAnalyzing
          ? 'AI analyzing'
          : 'Scanning board...'
        : isCameraMode && cvMetrics?.boardSufficientlyVisible
          ? '4-Color Board Framing OK'
          : 'Waiting';

  const currentTurnLabel =
    !isStreamLive || !board?.boardRecognized
      ? 'Waiting'
      : board.gamePhase === 'GAME_OVER' && board.winner
        ? `${capitalize(board.winner)} Won`
        : board.isUserTurn
          ? `Your Turn (${capitalize(board.userColor !== 'unknown' ? board.userColor : board.activePlayer)}${board.diceVisible && board.diceValue > 0 ? ` · Dice ${board.diceValue}` : ''})`
          : board.activePlayer !== 'unknown'
            ? `Opponent Turn (${capitalize(board.activePlayer)})`
            : 'Detecting turn...';

  const aiRecommendationLabel = !isStreamLive
    ? hasStoppedLocally
      ? isCameraMode
        ? 'Camera stopped'
        : 'Screen sharing stopped'
      : 'Waiting'
    : isAiAnalyzing && !recommendedMove
      ? 'AI analyzing'
      : recommendedMove
        ? recommendedMove.actionSummary
        : board?.uncertaintyReason
          ? 'Unclear view — adjust camera'
          : activeAnalysis?.errorMessage
            ? 'Analysis paused'
            : activeAnalysis?.strategy?.statusNote ?? 'Waiting for your turn';

  const tabWarningNotice =
    !isCameraMode && browserCapturing && displaySurface === 'browser'
      ? 'You shared a single browser tab. If you switch to Ludo Naira outside this tab, stop and choose Entire Screen or the Ludo Naira window.'
      : null;

  const nativeError = !isCameraMode && isNativeMobile ? nativeState?.lastError ?? null : null;
  const connectionLostNotice = isConnectionLost
    ? 'Connection lost to the live analysis server. Reconnecting automatically...'
    : null;

  const errorBannerText = isCameraMode
    ? actionError ??
      cameraError ??
      connectionLostNotice ??
      (!browserCameraSupported ? getUnsupportedCameraMessage(browserCameraCaps) : null)
    : nativeError ??
      actionError ??
      screenCaptureError ??
      connectionLostNotice ??
      (!browserScreenSupported ? getUnsupportedCaptureMessage(browserCaptureCaps) : null);

  const anyScreenCaptureActive =
    (!isCameraMode && isVerifiedSharing) || browserCapturing || nativeCapturing;

  const unclearBoardMessage =
    isStreamLive &&
    (board?.uncertaintyReason ||
      (isCameraMode && cvMetrics && !cvMetrics.boardSufficientlyVisible && !recommendedMove
        ? cvMetrics.guidanceHint
        : null));

  return (
    <div className="space-y-6">
      {/* Primary Hero & Mode Command Surface */}
      <section className="glass-panel rounded-3xl p-6 sm:p-10 text-center relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[520px] h-[220px] rounded-full bg-emerald-500/[0.08] blur-[90px]"
        />

        <div className="relative z-10 max-w-2xl mx-auto space-y-5">
          {/* Mode Switcher + Live Status Dot */}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <div className="inline-flex items-center p-1 rounded-xl bg-[#070B11] border border-white/[0.08]">
              <button
                type="button"
                onClick={() => handleModeSwitch('camera')}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  isCameraMode
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Live Camera AI</span>
              </button>
              <button
                type="button"
                onClick={() => handleModeSwitch('screen')}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  !isCameraMode
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <MonitorUp className="w-3.5 h-3.5" />
                <span>Screen Share</span>
              </button>
            </div>

            <div className="inline-flex items-center gap-2 text-xs font-medium">
              <span
                className={`w-2 h-2 rounded-full ${
                  connectionPhase === 'Connection lost'
                    ? 'bg-rose-400 animate-pulse'
                    : connectionPhase === 'AI analyzing'
                      ? 'bg-blue-400 animate-pulse'
                      : connectionPhase === 'Camera active' ||
                          connectionPhase === 'Screen sharing active'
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
                        : connectionPhase === 'Camera active' ||
                            connectionPhase === 'Screen sharing active'
                          ? 'text-emerald-400'
                          : 'text-slate-400'
                }
              >
                {connectionPhase}
              </span>
            </div>
          </div>

          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
            {isCameraMode ? 'Live Camera AI Mode' : 'Ready to play?'}
          </h1>

          <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
            {isCameraMode
              ? 'Use your phone’s built-in rear camera directly in the browser to scan Ludo Naira in real time and receive spoken move recommendations.'
              : isNativeiOS
                ? 'Share your iPhone screen with Apple ReplayKit and let LUDO AI analyze your Ludo Naira game in real time.'
                : isNativeAndroid
                  ? 'Share your Android screen and let LUDO AI analyze your Ludo Naira game in real time.'
                  : 'Share your screen directly from your browser and let LUDO AI analyze your Ludo game in real time.'}
          </p>

          {/* Primary Command Controls */}
          {isCameraMode ? (
            <div className="pt-2 flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3.5">
              <button
                type="button"
                onClick={handleStartLiveCamera}
                disabled={startingCamera || cameraActive}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-3 px-8 py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 disabled:opacity-65 text-slate-950 font-display text-sm sm:text-base font-bold tracking-wide shadow-[0_12px_36px_rgba(16,185,129,0.28)] transition-all cursor-pointer whitespace-nowrap"
              >
                <Camera className="w-5 h-5 shrink-0" />
                <span>
                  {startingCamera
                    ? 'REQUESTING CAMERA...'
                    : cameraActive
                      ? 'LIVE CAMERA ACTIVE'
                      : 'START LIVE CAMERA'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleStopCamera}
                disabled={!cameraActive}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-4 rounded-2xl glass-subtle hover:border-rose-400/40 disabled:opacity-40 text-slate-200 hover:text-rose-300 text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <CameraOff className="w-4 h-4 shrink-0" />
                <span>STOP CAMERA</span>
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
          ) : (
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
                disabled={!anyScreenCaptureActive}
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
          )}

          {/* Camera Switcher Bar when camera is active and devices are detected */}
          {isCameraMode && cameraActive && (
            <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5 text-xs">
              {cameraDevices.length > 0 && (
                <label className="inline-flex items-center gap-2 glass-subtle px-3 py-2 rounded-xl border border-white/[0.08]">
                  <span className="text-slate-400">Camera:</span>
                  <select
                    aria-label="Select camera device"
                    value={selectedDeviceId ?? ''}
                    onChange={(e) => {
                      if (e.target.value) {
                        void switchCamera(e.target.value);
                      }
                    }}
                    className="bg-transparent text-slate-100 font-medium focus:outline-none cursor-pointer max-w-[200px]"
                  >
                    {cameraDevices.map((cam) => (
                      <option key={cam.deviceId} value={cam.deviceId} className="bg-[#0B0F14]">
                        {cam.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {cameraDevices.length > 1 && (
                <button
                  type="button"
                  onClick={() => void switchCamera()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl glass-subtle hover:border-emerald-500/35 text-slate-200 hover:text-emerald-300 transition-colors cursor-pointer"
                >
                  <SwitchCamera className="w-3.5 h-3.5" />
                  <span>Switch Camera</span>
                </button>
              )}

              <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-300">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Camera active · Live only (not recorded)</span>
              </span>
            </div>
          )}

          {(errorBannerText || tabWarningNotice || actionNotice) && (
            <div
              className={`mt-3 max-w-xl mx-auto rounded-2xl px-5 py-3.5 text-xs text-left flex items-start gap-2.5 border ${
                errorBannerText
                  ? 'bg-amber-950/40 border-amber-500/35 text-amber-100'
                  : tabWarningNotice
                    ? 'bg-amber-950/30 border-amber-500/25 text-amber-100'
                    : 'bg-emerald-950/25 border-emerald-500/25 text-emerald-100'
              }`}
            >
              {errorBannerText ? (
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              )}
              <p className="leading-relaxed">
                {errorBannerText || tabWarningNotice || actionNotice}
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Camera Positioning Guide (always visible in Camera mode before starting, compact guide when live) */}
      {isCameraMode && <CameraPositionGuide compact={cameraActive} />}

      {/* AI Move Recommendation Panel */}
      {isStreamLive && recommendedMove && (
        <section className="rounded-2xl bg-blue-500/12 border border-blue-400/40 p-6 shadow-[0_0_32px_rgba(59,130,246,0.16)] space-y-4">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-11 h-11 rounded-2xl bg-blue-500/20 border border-blue-400/40 flex items-center justify-center shrink-0 mt-0.5">
                <Sparkles className="w-5 h-5 text-blue-300" />
              </div>
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                  AI Move Recommendation · {capitalize(recommendedMove.color)}
                  {board?.diceVisible && board.diceValue > 0 ? ` · Dice ${board.diceValue}` : ''}
                </div>
                <div className="mt-1 font-display text-lg sm:text-xl font-bold text-white">
                  {recommendedMove.actionSummary}
                </div>
                <p className="mt-1 text-xs sm:text-sm text-blue-100/90">
                  {recommendedMove.shortExplanation}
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
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-blue-400/20 text-xs">
            <div className="bg-[#070B11]/70 border border-white/[0.08] rounded-xl px-4 py-3">
              <div className="text-slate-400">Target Token</div>
              <div className="mt-1 font-display font-semibold text-white">
                {recommendedMove.tokenId} ({capitalize(recommendedMove.color)})
              </div>
            </div>
            <div className="bg-[#070B11]/70 border border-white/[0.08] rounded-xl px-4 py-3">
              <div className="text-slate-400">Destination</div>
              <div className="mt-1 font-display font-semibold text-emerald-300">
                {recommendedMove.destinationSummary || `${recommendedMove.toZone} (${recommendedMove.toProgress})`}
              </div>
            </div>
            <div className="bg-[#070B11]/70 border border-white/[0.08] rounded-xl px-4 py-3">
              <div className="text-slate-400">Spoken Guidance</div>
              <div className="mt-1 text-slate-200 italic">“{recommendedMove.voiceInstruction}”</div>
            </div>
          </div>

          {activeAnalysis?.strategy?.alternatives && activeAnalysis.strategy.alternatives.length > 0 && (
            <div className="pt-1 text-xs text-slate-300 flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <span className="text-slate-400 font-medium">Other legal moves:</span>
              {activeAnalysis.strategy.alternatives.map((alt) => (
                <span
                  key={`${alt.tokenId}-${alt.toProgress}`}
                  className="px-2.5 py-1 rounded-lg bg-white/[0.05] border border-white/[0.08] text-slate-200"
                >
                  {alt.actionSummary}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Unclear View / Confirmation Request Banner (never invents moves) */}
      {isStreamLive && !recommendedMove && unclearBoardMessage && (
        <section className="rounded-2xl bg-amber-950/35 border border-amber-500/35 px-6 py-4 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs sm:text-sm text-amber-100 space-y-1">
            <div className="font-semibold text-amber-200">
              Clearer camera view needed before recommending a move
            </div>
            <p className="text-amber-100/85 leading-relaxed">{unclearBoardMessage}</p>
          </div>
        </section>
      )}

      {/* 6-Item Live Status Strip */}
      <section className="glass-panel rounded-2xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.07]">
        <StatusCell
          label={isCameraMode ? 'Camera Status' : 'Device Connection'}
          value={isCameraMode ? cameraOnOffLabel : deviceConnectionLabel}
          tone={
            isCameraMode
              ? cameraActive
                ? 'emerald'
                : cameraError
                  ? 'amber'
                  : 'muted'
              : isConnectionLost
                ? 'rose'
                : status.mobileConnected || isVerifiedSharing
                  ? 'emerald'
                  : !browserScreenSupported
                    ? 'amber'
                    : 'muted'
          }
        />
        <StatusCell
          label={isCameraMode ? 'Camera Connection' : 'Screen-Sharing Status'}
          value={isCameraMode ? cameraConnectionLabel : connectionPhase}
          tone={
            isConnectionLost
              ? 'rose'
              : isCameraMode
                ? cameraError || !browserCameraSupported
                  ? 'amber'
                  : cameraActive
                    ? 'emerald'
                    : 'muted'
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
          label={isCameraMode ? 'AI Analysis Status' : 'Ludo Detection'}
          value={isCameraMode ? aiAnalysisStatusLabel : ludoDetectionLabel}
          tone={
            isCameraMode
              ? isAiAnalyzing
                ? 'blue'
                : recommendedMove || activeAnalysis?.boardRecognized
                  ? 'emerald'
                  : aiAnalysisStatusLabel === 'Need Clearer View'
                    ? 'amber'
                    : 'muted'
              : activeAnalysis?.ludoDetected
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
              : (isAiAnalyzing && activeAnalysis?.ludoDetected) ||
                  (isCameraMode && cvMetrics?.boardSufficientlyVisible)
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
              : activeAnalysis?.errorMessage || board?.uncertaintyReason
                ? 'amber'
                : 'muted'
          }
          borderTop
        />
      </section>

      {/* Live Camera Preview & CV Controls (Camera Mode) */}
      {isCameraMode && cameraActive && (
        <section className="glass-panel rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/[0.07] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  isConnectionLost
                    ? 'bg-rose-400 animate-pulse'
                    : isAiAnalyzing
                      ? 'bg-blue-400 animate-pulse'
                      : 'bg-emerald-400 animate-pulse'
                }`}
              />
              <span className="font-display text-sm font-semibold text-white">
                {isConnectionLost
                  ? 'Connection lost — camera preview live, reconnecting server...'
                  : isAiAnalyzing
                    ? 'AI analyzing live camera frame...'
                    : activeAnalysis?.boardRecognized
                      ? 'BOARD RECOGNIZED — LIVE CAMERA'
                      : activeAnalysis?.ludoDetected
                        ? 'LUDO NAIRA DETECTED — LIVE CAMERA'
                        : 'LIVE CAMERA FEED'}
              </span>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={triggerManualCapture}
                disabled={socketState !== 'connected'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 disabled:opacity-45 text-emerald-300 text-xs font-semibold transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Analyze Frame Now</span>
              </button>
              <span className="text-xs font-mono text-slate-400 tabular-nums">
                {cameraFps.toFixed(1)} fps
              </span>
            </div>
          </div>

          <div className="p-4 sm:p-6 bg-[#05070B] flex flex-col items-center justify-center">
            <div className="relative inline-block max-h-[560px] w-full max-w-2xl flex items-center justify-center">
              <video
                ref={attachStreamToVideo}
                autoPlay
                playsInline
                muted
                className="max-h-[540px] w-full object-contain rounded-xl border border-white/[0.1] bg-black"
              />

              {/* Alignment framing reticle */}
              <div className="pointer-events-none absolute inset-4 sm:inset-8 border border-emerald-400/25 rounded-2xl flex items-end justify-center pb-2">
                <span className="px-2.5 py-0.5 rounded-md bg-black/70 border border-white/10 text-[11px] text-slate-200 flex items-center gap-1.5">
                  <ScanLine className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Keep entire Ludo board inside frame</span>
                </span>
              </div>

              {/* Token Highlight Overlay from Real AI Board Analysis */}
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

            {/* Real-time Computer Vision & Bandwidth Control Bar */}
            <div className="mt-4 w-full max-w-2xl glass-subtle rounded-xl p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-4">
                  <div>
                    <span className="text-slate-400">Board Visibility: </span>
                    <span
                      className={`font-mono font-semibold ${
                        cvMetrics?.boardSufficientlyVisible ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {cvMetrics ? `${Math.round(cvMetrics.boardVisibilityScore * 100)}%` : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Light: </span>
                    <span className="font-mono text-slate-200">
                      {cvMetrics ? cvMetrics.brightness : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Focus: </span>
                    <span className="font-mono text-slate-200">
                      {cvMetrics ? cvMetrics.sharpness : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Sent / Skipped: </span>
                    <span className="font-mono text-slate-200 tabular-nums">
                      {framesTransmitted} / {framesSkippedIdentical + framesSkippedLowVisibility}
                    </span>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={autoVisibilityGate}
                    onChange={(e) => setAutoVisibilityGate(e.target.checked)}
                    className="accent-emerald-500 cursor-pointer"
                  />
                  <span>Skip unclear frames</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-white/[0.06]">
                <label className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 whitespace-nowrap">
                    Capture Rate ({cameraFps.toFixed(1)} fps)
                  </span>
                  <input
                    type="range"
                    min="0.5"
                    max="4.0"
                    step="0.5"
                    value={cameraFps}
                    onChange={(e) => setManualFps(parseFloat(e.target.value))}
                    className="w-36 accent-emerald-500 cursor-pointer"
                  />
                </label>

                <label className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 whitespace-nowrap">
                    JPEG Quality ({cameraJpegQuality}%)
                  </span>
                  <input
                    type="range"
                    min="45"
                    max="90"
                    step="5"
                    value={cameraJpegQuality}
                    onChange={(e) => setManualJpegQuality(parseInt(e.target.value, 10))}
                    className="w-36 accent-emerald-500 cursor-pointer"
                  />
                </label>
              </div>

              {cvMetrics && (
                <div className="text-slate-300 flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span>{cvMetrics.guidanceHint}</span>
                  {cvMetrics.detectedColors.length > 0 && (
                    <span className="text-slate-400">
                      Detected hues: {cvMetrics.detectedColors.join(', ')}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {activeAnalysis?.errorMessage && (
            <div className="px-6 py-3 border-t border-white/[0.07] bg-rose-950/40 text-xs text-rose-200">
              {activeAnalysis.errorMessage}
            </div>
          )}
        </section>
      )}

      {/* Recognized Ludo Board & Token Summary (when board is recognized in either mode) */}
      {isStreamLive && board?.boardRecognized && (
        <section className="glass-panel rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/[0.07]">
            <div>
              <h2 className="font-display text-sm font-semibold text-white">
                Recognized Ludo Board State
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">{board.sceneSummary}</p>
            </div>
            <div className="flex items-center gap-3 text-xs font-mono">
              <span className="px-2.5 py-1 rounded-lg bg-white/[0.05] text-slate-300">
                Confidence {Math.round(board.boardConfidence * 100)}%
              </span>
              {board.diceVisible && board.diceValue > 0 && (
                <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold">
                  Dice: {board.diceValue}
                </span>
              )}
            </div>
          </div>

          {board.players.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {board.players.map((player) => (
                <div
                  key={player.color}
                  className={`rounded-xl border px-4 py-3 text-xs ${PLAYER_BADGE_STYLES[player.color]}`}
                >
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span>
                      {capitalize(player.color)}
                      {player.isUser ? ' (You)' : ''}
                    </span>
                    {player.isActiveTurn && (
                      <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/15">
                        Turn
                      </span>
                    )}
                  </div>
                  <div className="mt-2 text-slate-200/90 font-mono text-[11px] flex items-center justify-between">
                    <span>Yard: {player.tokensInYard}</span>
                    <span>Active: {player.tokensActive}</span>
                    <span>Home: {player.tokensFinished}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {board.tokens.length > 0 && (
            <div className="pt-1">
              <div className="text-xs text-slate-400 mb-2">
                Detected Tokens &amp; Safe Squares ({board.tokens.length} visible)
              </div>
              <div className="flex flex-wrap gap-2">
                {board.tokens.map((t) => (
                  <span
                    key={`${t.color}-${t.id}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs font-mono text-slate-200"
                  >
                    <span className="font-semibold">{t.id}</span>
                    <span className="text-slate-400">
                      {t.zone === 'yard'
                        ? 'Yard'
                        : t.zone === 'finished'
                          ? 'Finished'
                          : t.zone === 'home_stretch'
                            ? `Home Col ${t.progress - 50}`
                            : `Track ${t.globalTrackIndex >= 0 ? t.globalTrackIndex + 1 : t.progress}`}
                    </span>
                    {t.onSafeSquare && (
                      <span className="text-emerald-400 text-[10px] font-sans font-semibold">
                        SAFE
                      </span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Live Screen Viewport (Screen Share Mode) */}
      {!isCameraMode && (isVerifiedSharing || isWaitingForFrames || latestFrame) && (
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
