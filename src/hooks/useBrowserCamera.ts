import { useCallback, useEffect, useRef, useState } from 'react';
import { CameraBoardDetector, type CameraCvMetrics } from '../vision/cameraBoardDetector';

export interface CameraDeviceOption {
  deviceId: string;
  label: string;
  facingHint: 'environment' | 'user' | 'unknown';
}

export interface BrowserCameraCapabilities {
  secureContext: boolean;
  hasGetUserMedia: boolean;
  inIframe: boolean;
  permissionsPolicyAllowed: boolean | null;
  supported: boolean;
  reason: 'ok' | 'insecure_context' | 'permissions_policy_blocked' | 'api_unavailable';
}

interface UseBrowserCameraOptions {
  sendJson: (payload: Record<string, unknown>) => boolean;
  isConnected: boolean;
  initialFps?: number;
  initialJpegQuality?: number;
  frameDiffThreshold?: number;
}

interface PolicyAwareDocument extends Document {
  permissionsPolicy?: {
    allowsFeature?: (feature: string) => boolean;
  };
  featurePolicy?: {
    allowsFeature?: (feature: string) => boolean;
  };
}

export function isCameraSecureContext(): boolean {
  if (typeof window === 'undefined') return false;
  return window.isSecureContext !== false;
}

export function canUseBrowserCamera(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function')
  );
}

export function checkCameraPolicy(): boolean | null {
  if (typeof document === 'undefined') return null;
  const doc = document as PolicyAwareDocument;
  try {
    if (doc.permissionsPolicy && typeof doc.permissionsPolicy.allowsFeature === 'function') {
      return doc.permissionsPolicy.allowsFeature('camera');
    }
    if (doc.featurePolicy && typeof doc.featurePolicy.allowsFeature === 'function') {
      return doc.featurePolicy.allowsFeature('camera');
    }
  } catch {
    return null;
  }
  return null;
}

export function detectBrowserCameraCapabilities(): BrowserCameraCapabilities {
  const secureContext = isCameraSecureContext();
  const hasGetUserMedia = canUseBrowserCamera();
  let inIframe = false;
  if (typeof window !== 'undefined') {
    try {
      inIframe = window.self !== window.top;
    } catch {
      inIframe = true;
    }
  }
  const permissionsPolicyAllowed = checkCameraPolicy();

  if (!secureContext) {
    return {
      secureContext,
      hasGetUserMedia,
      inIframe,
      permissionsPolicyAllowed,
      supported: false,
      reason: 'insecure_context',
    };
  }

  if (permissionsPolicyAllowed === false) {
    return {
      secureContext,
      hasGetUserMedia,
      inIframe,
      permissionsPolicyAllowed,
      supported: false,
      reason: 'permissions_policy_blocked',
    };
  }

  if (!hasGetUserMedia) {
    return {
      secureContext,
      hasGetUserMedia,
      inIframe,
      permissionsPolicyAllowed,
      supported: false,
      reason: 'api_unavailable',
    };
  }

  return {
    secureContext,
    hasGetUserMedia,
    inIframe,
    permissionsPolicyAllowed,
    supported: true,
    reason: 'ok',
  };
}

export function getUnsupportedCameraMessage(
  capabilities: BrowserCameraCapabilities = detectBrowserCameraCapabilities()
): string {
  if (capabilities.reason === 'insecure_context') {
    return 'Live camera access requires a secure HTTPS connection (or localhost). Open LUDO AI LIVE over HTTPS and try again.';
  }
  if (capabilities.reason === 'permissions_policy_blocked') {
    return capabilities.inIframe
      ? 'Camera access is blocked by the embedded frame permissions policy. Open LUDO AI LIVE in its own browser tab over HTTPS.'
      : 'Camera access is blocked by the browser Permissions-Policy header.';
  }
  return 'This browser does not support camera access (navigator.mediaDevices.getUserMedia). Use Chrome, Safari, Firefox, or Edge on your phone or computer.';
}

function classifyCameraFacing(label: string): 'environment' | 'user' | 'unknown' {
  const lower = label.toLowerCase();
  if (
    lower.includes('back') ||
    lower.includes('rear') ||
    lower.includes('environment') ||
    lower.includes('world')
  ) {
    return 'environment';
  }
  if (lower.includes('front') || lower.includes('user') || lower.includes('facetime')) {
    return 'user';
  }
  return 'unknown';
}

export function useBrowserCamera({
  sendJson,
  isConnected,
  initialFps = 2.0,
  initialJpegQuality = 75,
  frameDiffThreshold = 0.035,
}: UseBrowserCameraOptions) {
  const [cameraActive, setCameraActive] = useState(false);
  const [startingCamera, setStartingCamera] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [policyBlocked, setPolicyBlocked] = useState(false);
  const [devices, setDevices] = useState<CameraDeviceOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [activeDeviceLabel, setActiveDeviceLabel] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user' | 'unknown'>('environment');
  const [cvMetrics, setCvMetrics] = useState<CameraCvMetrics | null>(null);
  const [framesTransmitted, setFramesTransmitted] = useState(0);
  const [framesSkippedIdentical, setFramesSkippedIdentical] = useState(0);
  const [framesSkippedLowVisibility, setFramesSkippedLowVisibility] = useState(0);
  const [targetFps, setTargetFpsState] = useState(initialFps);
  const [jpegQuality, setJpegQualityState] = useState(initialJpegQuality);
  const [autoVisibilityGate, setAutoVisibilityGateState] = useState(true);

  const streamRef = useRef<MediaStream | null>(null);
  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectorRef = useRef<CameraBoardDetector>(new CameraBoardDetector());
  const timerRef = useRef<number | null>(null);
  const trackCleanupRef = useRef<(() => void) | null>(null);
  const isCapturingRef = useRef(false);
  const isConnectedRef = useRef(isConnected);
  isConnectedRef.current = isConnected;

  const seqRef = useRef(0);
  const fpsRef = useRef(initialFps);
  const qualityRef = useRef(initialJpegQuality / 100);
  const diffThresholdRef = useRef(frameDiffThreshold);
  diffThresholdRef.current = frameDiffThreshold;
  const autoGateRef = useRef(true);
  const lastSentAtRef = useRef(0);
  const lastDataUrlRef = useRef<string | null>(null);
  const wasConnectedRef = useRef(isConnected);

  const attachStreamToVideo = useCallback((videoEl: HTMLVideoElement | null) => {
    videoElementRef.current = videoEl;
    if (videoEl && streamRef.current) {
      if (videoEl.srcObject !== streamRef.current) {
        videoEl.srcObject = streamRef.current;
      }
      void videoEl.play().catch(() => {
        // Ignore autoplay rejection when muted/playsInline is already set
      });
    }
  }, []);

  const refreshCameraDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = all.filter((d) => d.kind === 'videoinput');
      const mapped: CameraDeviceOption[] = videoInputs.map((d, index) => {
        const cleanLabel = d.label?.trim() || `Camera ${index + 1}`;
        return {
          deviceId: d.deviceId,
          label: cleanLabel,
          facingHint: classifyCameraFacing(cleanLabel),
        };
      });
      setDevices(mapped);
      return mapped;
    } catch {
      return [];
    }
  }, []);

  const stopCamera = useCallback(
    (notifyBackend = true) => {
      isCapturingRef.current = false;

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      if (trackCleanupRef.current) {
        trackCleanupRef.current();
        trackCleanupRef.current = null;
      }

      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore already-stopped track errors
          }
        }
        streamRef.current = null;
      }

      if (videoElementRef.current) {
        try {
          videoElementRef.current.pause();
          videoElementRef.current.srcObject = null;
        } catch {
          // Ignore cleanup errors
        }
      }

      detectorRef.current.reset();
      lastDataUrlRef.current = null;
      lastSentAtRef.current = 0;
      setCameraActive(false);
      setCvMetrics(null);

      if (notifyBackend) {
        sendJson({ type: 'screen:sharing_stopped' });
      }
    },
    [sendJson]
  );

  const setManualFps = useCallback((nextFps: number) => {
    const clamped = Math.min(5.0, Math.max(0.5, nextFps));
    fpsRef.current = clamped;
    setTargetFpsState(clamped);
  }, []);

  const setManualJpegQuality = useCallback((nextQuality: number) => {
    const clamped = Math.round(Math.min(95, Math.max(35, nextQuality)));
    qualityRef.current = clamped / 100;
    setJpegQualityState(clamped);
  }, []);

  const setAutoVisibilityGate = useCallback((enabled: boolean) => {
    autoGateRef.current = enabled;
    setAutoVisibilityGateState(enabled);
  }, []);

  const applyAdaptiveAck = useCallback(
    (recommendedFps?: number, recommendedQuality?: number) => {
      if (typeof recommendedFps === 'number' && recommendedFps >= 0.5 && recommendedFps <= 5) {
        fpsRef.current = recommendedFps;
        setTargetFpsState(recommendedFps);
      }
      if (
        typeof recommendedQuality === 'number' &&
        recommendedQuality >= 35 &&
        recommendedQuality <= 95
      ) {
        qualityRef.current = recommendedQuality / 100;
        setJpegQualityState(Math.round(recommendedQuality));
      }
    },
    []
  );

  const captureAndTransmitFrame = useCallback(
    (forceTransmit = false) => {
      if (!isCapturingRef.current) return;

      const video = videoElementRef.current;
      const activeTrack = streamRef.current?.getVideoTracks()[0];
      if (!activeTrack || activeTrack.readyState === 'ended') {
        stopCamera(true);
        return;
      }

      if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return;
      }

      const cv = detectorRef.current.analyzeVideoFrame(video);
      setCvMetrics(cv);

      // Pause network transmission cleanly during WebSocket reconnects while keeping camera preview live
      if (!isConnectedRef.current) {
        return;
      }

      const now = Date.now();
      const isFirstFrame = seqRef.current === 0;

      // Avoid sending frames when board visibility is insufficient (after initial handshake frame)
      if (!forceTransmit && !isFirstFrame && autoGateRef.current && !cv.boardSufficientlyVisible) {
        setFramesSkippedLowVisibility((prev) => prev + 1);
        return;
      }

      // Avoid uploading identical / unchanged frames
      const keepaliveDue = now - lastSentAtRef.current >= 6000;
      if (
        !forceTransmit &&
        !isFirstFrame &&
        !keepaliveDue &&
        cv.diffRatio < diffThresholdRef.current
      ) {
        setFramesSkippedIdentical((prev) => prev + 1);
        return;
      }

      if (!captureCanvasRef.current) {
        captureCanvasRef.current = document.createElement('canvas');
      }
      const canvas = captureCanvasRef.current;
      const maxDim = 960;
      const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
      const targetW = Math.max(160, Math.round(video.videoWidth * scale));
      const targetH = Math.max(160, Math.round(video.videoHeight * scale));

      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, targetW, targetH);
      const dataUrl = canvas.toDataURL('image/jpeg', qualityRef.current);

      if (!forceTransmit && !isFirstFrame && !keepaliveDue && dataUrl === lastDataUrlRef.current) {
        setFramesSkippedIdentical((prev) => prev + 1);
        return;
      }

      seqRef.current += 1;
      lastDataUrlRef.current = dataUrl;
      lastSentAtRef.current = now;
      detectorRef.current.commitTransmittedSample();

      const sent = sendJson({
        type: 'screen:frame',
        captureMode: 'camera',
        source: 'camera',
        cvBoardVisible: forceTransmit ? true : cv.boardSufficientlyVisible,
        seq: seqRef.current,
        capturedAt: now,
        width: targetW,
        height: targetH,
        dataBase64: dataUrl,
      });

      if (sent) {
        setFramesTransmitted((prev) => prev + 1);
      }
    },
    [sendJson, stopCamera]
  );

  // When WebSocket recovers after an interruption while camera is still open, re-announce camera stream
  useEffect(() => {
    const recovered = !wasConnectedRef.current && isConnected && isCapturingRef.current;
    wasConnectedRef.current = isConnected;
    if (recovered && streamRef.current) {
      const track = streamRef.current.getVideoTracks()[0];
      const settings = track?.getSettings();
      sendJson({
        type: 'screen:sharing_started',
        captureMode: 'camera',
        source: 'camera',
        deviceName: activeDeviceLabel ?? 'Live Camera',
        screenWidth: settings?.width ?? 1280,
        screenHeight: settings?.height ?? 720,
      });
      captureAndTransmitFrame(true);
    }
  }, [isConnected, activeDeviceLabel, sendJson, captureAndTransmitFrame]);

  const startCamera = useCallback(
    async (preferredDeviceId?: string): Promise<boolean> => {
      setCameraError(null);
      setPolicyBlocked(false);

      const capabilities = detectBrowserCameraCapabilities();
      if (!capabilities.supported) {
        if (capabilities.reason === 'permissions_policy_blocked') {
          setPolicyBlocked(true);
        }
        setCameraError(getUnsupportedCameraMessage(capabilities));
        return false;
      }

      if (streamRef.current || isCapturingRef.current) {
        stopCamera(false);
      }

      setStartingCamera(true);
      try {
        const videoConstraints: MediaTrackConstraints = preferredDeviceId
          ? {
              deviceId: { exact: preferredDeviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
              frameRate: { ideal: 15, max: 30 },
            }
          : {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
              frameRate: { ideal: 15, max: 30 },
            };

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
            audio: false,
          });
        } catch (constraintErr) {
          if (
            constraintErr instanceof Error &&
            (constraintErr.name === 'OverconstrainedError' || constraintErr.name === 'TypeError')
          ) {
            stream = await navigator.mediaDevices.getUserMedia({
              video: preferredDeviceId
                ? { deviceId: preferredDeviceId }
                : { facingMode: { ideal: 'environment' } },
              audio: false,
            });
          } else {
            throw constraintErr;
          }
        }

        const videoTrack = stream.getVideoTracks()[0];
        if (!videoTrack) {
          for (const track of stream.getTracks()) {
            track.stop();
          }
          setCameraError('No camera video track was returned by the browser.');
          return false;
        }

        streamRef.current = stream;
        const settings = videoTrack.getSettings();
        const resolvedFacing: 'environment' | 'user' | 'unknown' =
          settings.facingMode === 'environment'
            ? 'environment'
            : settings.facingMode === 'user'
              ? 'user'
              : classifyCameraFacing(videoTrack.label || '');

        setFacingMode(resolvedFacing);
        setSelectedDeviceId(settings.deviceId ?? preferredDeviceId ?? null);
        setActiveDeviceLabel(videoTrack.label?.trim() || 'Rear Camera');

        // Refresh device list now that browser permission is granted (labels are unlocked)
        void refreshCameraDevices();

        if (videoElementRef.current) {
          videoElementRef.current.srcObject = stream;
          await videoElementRef.current.play().catch(() => {});
        }

        seqRef.current = 0;
        lastDataUrlRef.current = null;
        lastSentAtRef.current = 0;
        detectorRef.current.reset();
        setFramesTransmitted(0);
        setFramesSkippedIdentical(0);
        setFramesSkippedLowVisibility(0);

        isCapturingRef.current = true;
        setCameraActive(true);

        if (isConnectedRef.current) {
          sendJson({
            type: 'screen:sharing_started',
            captureMode: 'camera',
            source: 'camera',
            deviceName: videoTrack.label?.trim() || 'Live Rear Camera',
            screenWidth: settings.width ?? 1280,
            screenHeight: settings.height ?? 720,
          });
        }

        const handleTrackEnded = () => {
          stopCamera(true);
        };
        const tracks = stream.getVideoTracks();
        for (const track of tracks) {
          track.addEventListener('ended', handleTrackEnded);
        }
        trackCleanupRef.current = () => {
          for (const track of tracks) {
            track.removeEventListener('ended', handleTrackEnded);
          }
        };

        const scheduleNext = (delayMs: number) => {
          if (!isCapturingRef.current) return;
          timerRef.current = window.setTimeout(() => {
            captureAndTransmitFrame(false);
            const intervalMs = Math.max(200, Math.round(1000 / fpsRef.current));
            scheduleNext(intervalMs);
          }, delayMs);
        };

        scheduleNext(220);
        return true;
      } catch (err) {
        stopCamera(false);
        if (err instanceof Error) {
          const lower = err.message.toLowerCase();
          if (
            err.name === 'NotAllowedError' ||
            err.name === 'PermissionDeniedError' ||
            lower.includes('permission denied')
          ) {
            setCameraError(
              'Camera permission was denied. Please allow camera access in your browser prompt or site settings and tap START LIVE CAMERA again.'
            );
          } else if (
            lower.includes('permissions policy') ||
            lower.includes('feature policy')
          ) {
            setPolicyBlocked(true);
            setCameraError(
              'Camera access is blocked by browser Permissions-Policy. Open LUDO AI LIVE in a standard HTTPS tab.'
            );
          } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
            setCameraError('No camera hardware was detected on this device.');
          } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
            setCameraError(
              'Camera is currently busy in another app or tab. Close the other camera stream and try again.'
            );
          } else if (err.name === 'OverconstrainedError') {
            setCameraError(
              'Requested camera configuration is not supported on this device. Try switching cameras.'
            );
          } else if (err.name === 'SecurityError') {
            setCameraError('Camera access requires HTTPS or localhost.');
          } else {
            setCameraError(err.message || 'Unable to open device camera.');
          }
        } else {
          setCameraError('Unable to open device camera.');
        }
        return false;
      } finally {
        setStartingCamera(false);
      }
    },
    [captureAndTransmitFrame, refreshCameraDevices, sendJson, stopCamera]
  );

  const switchCamera = useCallback(
    async (explicitDeviceId?: string): Promise<boolean> => {
      const available = devices.length > 0 ? devices : await refreshCameraDevices();
      if (explicitDeviceId) {
        return startCamera(explicitDeviceId);
      }
      if (available.length <= 1) {
        return startCamera(selectedDeviceId ?? undefined);
      }
      const currentIdx = available.findIndex((d) => d.deviceId === selectedDeviceId);
      const next = available[(currentIdx + 1) % available.length];
      return startCamera(next.deviceId);
    },
    [devices, refreshCameraDevices, selectedDeviceId, startCamera]
  );

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return;
    const onDeviceChange = () => {
      void refreshCameraDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
    };
  }, [refreshCameraDevices]);

  useEffect(() => {
    return () => {
      stopCamera(false);
    };
  }, [stopCamera]);

  return {
    cameraActive,
    startingCamera,
    cameraError,
    policyBlocked,
    devices,
    selectedDeviceId,
    activeDeviceLabel,
    facingMode,
    cvMetrics,
    framesTransmitted,
    framesSkippedIdentical,
    framesSkippedLowVisibility,
    targetFps,
    jpegQuality,
    autoVisibilityGate,
    attachStreamToVideo,
    startCamera,
    stopCamera,
    switchCamera,
    setManualFps,
    setManualJpegQuality,
    setAutoVisibilityGate,
    triggerManualCapture: () => captureAndTransmitFrame(true),
    applyAdaptiveAck,
  };
}
