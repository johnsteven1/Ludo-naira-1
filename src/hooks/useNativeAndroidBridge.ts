import { useCallback, useEffect, useState } from 'react';

export type NativeMobilePlatform = 'android' | 'ios';

export interface NativeMobileState {
  available: boolean;
  platform: NativeMobilePlatform;
  appVersion?: string;
  sdkInt?: number;
  osVersion?: string;
  wsConnected: boolean;
  wsStatus?: string;
  capturing: boolean;
  screenSharingVerified: boolean;
  lastError: string | null;
}

export type NativeAndroidState = NativeMobileState;

export interface NativeMobileBridge {
  isAvailable: () => boolean;
  getPlatform?: () => string;
  getAppVersion?: () => string;
  getAndroidSdk?: () => number;
  getNativeStateJson: () => string;
  setAuthSession: (serverUrl: string, token: string) => void;
  clearAuthSession: () => void;
  startScreenSharing: (serverUrl: string, token: string) => void;
  stopScreenSharing: () => void;
  setVoiceEnabled?: (enabled: boolean) => void;
}

export type NativeAndroidBridge = NativeMobileBridge;

declare global {
  interface Window {
    LudoNativeAndroid?: NativeMobileBridge;
    LudoNativeiOS?: NativeMobileBridge;
    __onLudoNativeState?: (state: NativeMobileState) => void;
  }
}

export function getNativeMobileBridge(): {
  bridge: NativeMobileBridge;
  platform: NativeMobilePlatform;
} | null {
  if (typeof window === 'undefined') return null;

  const iosBridge = window.LudoNativeiOS;
  if (iosBridge && typeof iosBridge.isAvailable === 'function') {
    try {
      if (iosBridge.isAvailable()) {
        return { bridge: iosBridge, platform: 'ios' };
      }
    } catch {
      // Ignore bridge probe error
    }
  }

  const androidBridge = window.LudoNativeAndroid;
  if (androidBridge && typeof androidBridge.isAvailable === 'function') {
    try {
      if (androidBridge.isAvailable()) {
        return { bridge: androidBridge, platform: 'android' };
      }
    } catch {
      // Ignore bridge probe error
    }
  }

  return null;
}

export function getNativeAndroidBridge(): NativeMobileBridge | null {
  const detected = getNativeMobileBridge();
  return detected?.platform === 'android' ? detected.bridge : null;
}

function readInitialBridgeState(): NativeMobileState | null {
  const detected = getNativeMobileBridge();
  if (!detected) return null;
  try {
    const raw = detected.bridge.getNativeStateJson();
    const parsed = JSON.parse(raw) as NativeMobileState;
    return {
      ...parsed,
      platform: parsed.platform ?? detected.platform,
    };
  } catch {
    return {
      available: true,
      platform: detected.platform,
      wsConnected: false,
      capturing: false,
      screenSharingVerified: false,
      lastError: null,
    };
  }
}

export function useNativeMobileBridge() {
  const [nativeState, setNativeState] = useState<NativeMobileState | null>(() =>
    readInitialBridgeState()
  );

  const detected = getNativeMobileBridge();
  const nativePlatform: NativeMobilePlatform | null =
    nativeState?.platform ?? detected?.platform ?? null;
  const isNativeMobile = nativeState !== null || detected !== null;
  const isNativeAndroid = nativePlatform === 'android';
  const isNativeiOS = nativePlatform === 'ios';

  useEffect(() => {
    const initial = readInitialBridgeState();
    if (initial) {
      setNativeState(initial);
    }

    const previousHandler = window.__onLudoNativeState;
    window.__onLudoNativeState = (nextState: NativeMobileState) => {
      setNativeState(nextState);
      if (typeof previousHandler === 'function') {
        previousHandler(nextState);
      }
    };

    return () => {
      if (window.__onLudoNativeState) {
        window.__onLudoNativeState = previousHandler;
      }
    };
  }, []);

  const syncAuthSession = useCallback((token: string) => {
    const current = getNativeMobileBridge();
    if (!current || typeof window === 'undefined') return false;
    current.bridge.setAuthSession(window.location.origin, token);
    return true;
  }, []);

  const clearAuthSession = useCallback(() => {
    const current = getNativeMobileBridge();
    if (!current) return;
    current.bridge.clearAuthSession();
  }, []);

  const startNativeScreenSharing = useCallback((token: string): boolean => {
    const current = getNativeMobileBridge();
    if (!current || typeof window === 'undefined') return false;
    current.bridge.startScreenSharing(window.location.origin, token);
    return true;
  }, []);

  const stopNativeScreenSharing = useCallback((): boolean => {
    const current = getNativeMobileBridge();
    if (!current) return false;
    current.bridge.stopScreenSharing();
    return true;
  }, []);

  const syncVoiceEnabled = useCallback((enabled: boolean) => {
    const current = getNativeMobileBridge();
    if (!current || typeof current.bridge.setVoiceEnabled !== 'function') return;
    current.bridge.setVoiceEnabled(enabled);
  }, []);

  return {
    isNativeMobile,
    isNativeAndroid,
    isNativeiOS,
    nativePlatform,
    nativeState,
    syncAuthSession,
    clearAuthSession,
    startNativeScreenSharing,
    stopNativeScreenSharing,
    syncVoiceEnabled,
  };
}

export const useNativeAndroidBridge = useNativeMobileBridge;
