import { useCallback, useEffect, useRef, useState } from 'react';

export type DisplaySurfaceType = 'monitor' | 'window' | 'browser' | 'unknown';

export interface BrowserCaptureCapabilities {
  secureContext: boolean;
  hasMediaDevicesApi: boolean;
  inIframe: boolean;
  permissionsPolicyAllowed: boolean | null;
  supported: boolean;
  reason: 'ok' | 'insecure_context' | 'permissions_policy_blocked' | 'api_unavailable';
}

interface UseBrowserScreenShareOptions {
  sendJson: (payload: Record<string, unknown>) => boolean;
  isConnected: boolean;
}

interface ExtendedDisplayMediaOptions extends MediaStreamConstraints {
  monitorTypeSurfaces?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
  selfBrowserSurface?: 'include' | 'exclude';
}

interface PolicyAwareDocument extends Document {
  permissionsPolicy?: {
    allowsFeature?: (feature: string) => boolean;
  };
  featurePolicy?: {
    allowsFeature?: (feature: string) => boolean;
  };
}

export function isSecureCaptureContext(): boolean {
  if (typeof window === 'undefined') return false;
  return window.isSecureContext !== false;
}

export function canCaptureDisplayMedia(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function')
  );
}

export function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function checkDisplayCapturePolicy(): boolean | null {
  if (typeof document === 'undefined') return null;
  const doc = document as PolicyAwareDocument;
  try {
    if (doc.permissionsPolicy && typeof doc.permissionsPolicy.allowsFeature === 'function') {
      return doc.permissionsPolicy.allowsFeature('display-capture');
    }
    if (doc.featurePolicy && typeof doc.featurePolicy.allowsFeature === 'function') {
      return doc.featurePolicy.allowsFeature('display-capture');
    }
  } catch {
    return null;
  }
  return null;
}

export function detectBrowserCaptureCapabilities(): BrowserCaptureCapabilities {
  const secureContext = isSecureCaptureContext();
  const hasMediaDevicesApi = canCaptureDisplayMedia();
  const inIframe = isEmbeddedIframe();
  const permissionsPolicyAllowed = checkDisplayCapturePolicy();

  if (!secureContext) {
    return {
      secureContext,
      hasMediaDevicesApi,
      inIframe,
      permissionsPolicyAllowed,
      supported: false,
      reason: 'insecure_context',
    };
  }

  if (permissionsPolicyAllowed === false) {
    return {
      secureContext,
      hasMediaDevicesApi,
      inIframe,
      permissionsPolicyAllowed,
      supported: false,
      reason: 'permissions_policy_blocked',
    };
  }

  if (!hasMediaDevicesApi) {
    return {
      secureContext,
      hasMediaDevicesApi,
      inIframe,
      permissionsPolicyAllowed,
      supported: false,
      reason: 'api_unavailable',
    };
  }

  return {
    secureContext,
    hasMediaDevicesApi,
    inIframe,
    permissionsPolicyAllowed,
    supported: true,
    reason: 'ok',
  };
}

export function getUnsupportedCaptureMessage(
  capabilities: BrowserCaptureCapabilities = detectBrowserCaptureCapabilities()
): string {
  if (capabilities.reason === 'insecure_context') {
    return 'Browser screen sharing requires a secure HTTPS connection (or localhost). Open LUDO AI LIVE over HTTPS and try again.';
  }
  if (capabilities.reason === 'permissions_policy_blocked') {
    return capabilities.inIframe
      ? 'Screen sharing (display-capture) is blocked by this embedded frame permissions policy. Open LUDO AI LIVE directly in its own browser tab over HTTPS.'
      : 'Screen sharing is blocked by the active browser Permissions-Policy for display-capture.';
  }
  return 'This browser does not expose screen capture (getDisplayMedia). Mobile browsers such as iOS Safari cannot capture other apps like Ludo Naira; open the native LUDO AI LIVE iPhone (ReplayKit) or Android app, or use Chrome, Edge, Firefox, or Safari on desktop.';
}

export function useBrowserScreenShare({
  sendJson,
  isConnected,
}: UseBrowserScreenShareOptions) {
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [displaySurface, setDisplaySurface] = useState<DisplaySurfaceType | null>(null);
  const [policyBlocked, setPolicyBlocked] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const trackCleanupRef = useRef<(() => void) | null>(null);
  const isCapturingRef = useRef(false);
  const seqRef = useRef(0);
  const fpsRef = useRef(2);
  const qualityRef = useRef(0.75);
  const lastDataUrlRef = useRef<string | null>(null);
  const lastSentAtRef = useRef(0);

  const stopCapture = useCallback(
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

      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
        videoRef.current = null;
      }

      lastDataUrlRef.current = null;
      lastSentAtRef.current = 0;
      setCapturing(false);
      setDisplaySurface(null);

      if (notifyBackend) {
        sendJson({ type: 'screen:sharing_stopped' });
      }
    },
    [sendJson]
  );

  const applyAdaptiveAck = useCallback(
    (recommendedFps?: number, recommendedQuality?: number) => {
      if (typeof recommendedFps === 'number' && recommendedFps >= 0.5 && recommendedFps <= 5) {
        fpsRef.current = recommendedFps;
      }
      if (typeof recommendedQuality === 'number' && recommendedQuality >= 30 && recommendedQuality <= 95) {
        qualityRef.current = recommendedQuality / 100;
      }
    },
    []
  );

  const startCapture = useCallback(async (): Promise<boolean> => {
    setCaptureError(null);
    setPolicyBlocked(false);

    const capabilities = detectBrowserCaptureCapabilities();
    if (!capabilities.supported) {
      if (capabilities.reason === 'permissions_policy_blocked') {
        setPolicyBlocked(true);
      }
      setCaptureError(getUnsupportedCaptureMessage(capabilities));
      return false;
    }

    if (!isConnected) {
      setCaptureError('Connecting to the live server. Please wait a moment and try again.');
      return false;
    }

    // Stop any previous session before requesting a new display stream
    if (streamRef.current || isCapturingRef.current) {
      stopCapture(false);
    }

    try {
      const preferredConstraints: ExtendedDisplayMediaOptions = {
        video: {
          displaySurface: 'monitor',
          frameRate: { ideal: 3, max: 10 },
        } as MediaTrackConstraints,
        audio: false,
        monitorTypeSurfaces: 'include',
        surfaceSwitching: 'include',
        selfBrowserSurface: 'exclude',
      };

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia(preferredConstraints);
      } catch (constraintErr) {
        // Fallback for browsers that reject Chromium-specific display capture hints
        if (
          constraintErr instanceof Error &&
          (constraintErr.name === 'TypeError' || constraintErr.name === 'OverconstrainedError')
        ) {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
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
        setCaptureError('No screen video track was returned by the browser.');
        return false;
      }

      const settings = videoTrack.getSettings() as MediaTrackSettings & {
        displaySurface?: string;
      };
      const detectedSurface: DisplaySurfaceType =
        settings.displaySurface === 'monitor' ||
        settings.displaySurface === 'window' ||
        settings.displaySurface === 'browser'
          ? settings.displaySurface
          : 'unknown';

      streamRef.current = stream;
      setDisplaySurface(detectedSurface);

      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      videoRef.current = video;

      if (!canvasRef.current) {
        canvasRef.current = document.createElement('canvas');
      }

      seqRef.current = 0;
      lastDataUrlRef.current = null;
      lastSentAtRef.current = 0;
      isCapturingRef.current = true;
      setCapturing(true);

      const deviceName =
        detectedSurface === 'monitor'
          ? 'Browser Entire Screen'
          : detectedSurface === 'window'
            ? 'Browser Window'
            : detectedSurface === 'browser'
              ? 'Browser Tab'
              : 'Browser Screen';

      sendJson({
        type: 'screen:sharing_started',
        deviceName,
        screenWidth: settings.width ?? (video.videoWidth || 1280),
        screenHeight: settings.height ?? (video.videoHeight || 720),
      });

      const handleTrackEnded = () => {
        stopCapture(true);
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
        timerRef.current = window.setTimeout(captureAndSend, delayMs);
      };

      const captureAndSend = () => {
        if (!isCapturingRef.current) return;

        const v = videoRef.current;
        const canvas = canvasRef.current;
        const activeTrack = streamRef.current?.getVideoTracks()[0];

        if (!activeTrack || activeTrack.readyState === 'ended') {
          stopCapture(true);
          return;
        }

        if (v && canvas && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
          const maxDim = 960;
          const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
          const targetW = Math.max(160, Math.round(v.videoWidth * scale));
          const targetH = Math.max(160, Math.round(v.videoHeight * scale));

          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(v, 0, 0, targetW, targetH);
            const dataUrl = canvas.toDataURL('image/jpeg', qualityRef.current);
            const now = Date.now();
            const isFirstFrame = seqRef.current === 0;
            const changed = dataUrl !== lastDataUrlRef.current;
            const keepaliveDue = now - lastSentAtRef.current >= 4000;

            if (isFirstFrame || changed || keepaliveDue) {
              seqRef.current += 1;
              lastDataUrlRef.current = dataUrl;
              lastSentAtRef.current = now;

              sendJson({
                type: 'screen:frame',
                seq: seqRef.current,
                capturedAt: now,
                width: targetW,
                height: targetH,
                dataBase64: dataUrl,
              });
            }
          }
        }

        const intervalMs = Math.max(200, Math.round(1000 / fpsRef.current));
        scheduleNext(intervalMs);
      };

      // Capture the first real screen frame immediately after stream permission succeeds
      scheduleNext(120);
      return true;
    } catch (err) {
      stopCapture(false);
      if (err instanceof Error) {
        const msgLower = err.message.toLowerCase();
        if (
          msgLower.includes('permissions policy') ||
          msgLower.includes('display-capture') ||
          msgLower.includes('feature policy')
        ) {
          setPolicyBlocked(true);
          setCaptureError(
            capabilities.inIframe
              ? 'Screen sharing (display-capture) is disallowed by the parent iframe permissions policy. Open LUDO AI LIVE directly in its own browser tab over HTTPS.'
              : 'Screen sharing (display-capture) is blocked by the browser Permissions-Policy header.'
          );
        } else if (err.name === 'NotAllowedError') {
          setCaptureError('Screen-sharing permission was denied or canceled.');
        } else if (err.name === 'NotFoundError') {
          setCaptureError('No screen or window source was available to share.');
        } else if (err.name === 'NotReadableError') {
          setCaptureError(
            'The operating system blocked access to the selected screen or window. Check your OS screen-recording permissions.'
          );
        } else if (err.name === 'AbortError') {
          setCaptureError('Screen sharing was canceled before capture started.');
        } else if (err.name === 'NotSupportedError' || err.name === 'TypeError') {
          setCaptureError(getUnsupportedCaptureMessage(capabilities));
        } else if (err.name === 'SecurityError') {
          setCaptureError('Screen sharing was blocked by browser security policy.');
        } else {
          setCaptureError(err.message || 'Unable to start screen sharing in this browser.');
        }
      } else {
        setCaptureError('Unable to start screen sharing in this browser.');
      }
      return false;
    }
  }, [isConnected, sendJson, stopCapture]);

  useEffect(() => {
    return () => {
      stopCapture(false);
    };
  }, [stopCapture]);

  return {
    capturing,
    captureError,
    policyBlocked,
    displaySurface,
    startCapture,
    stopCapture,
    applyAdaptiveAck,
  };
}
