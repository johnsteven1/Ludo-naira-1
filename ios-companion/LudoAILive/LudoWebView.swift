import Foundation
import SwiftUI
import WebKit

final class LudoNativeiOSBridgeState: ObservableObject {
    @Published var showBroadcastSheet = false
    @Published var webLoadError: String?
}

struct LudoWebView: UIViewRepresentable {
    let urlString: String
    let wsManager: LudoWebSocketManager
    let voiceCoach: VoiceCoach
    @ObservedObject var bridgeState: LudoNativeiOSBridgeState
    let onRequestBroadcastPicker: () -> Void
    let onStopBroadcastCommand: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            wsManager: wsManager,
            voiceCoach: voiceCoach,
            bridgeState: bridgeState,
            onRequestBroadcastPicker: onRequestBroadcastPicker,
            onStopBroadcastCommand: onStopBroadcastCommand
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let contentController = WKUserContentController()
        let initialStateDict = buildNativeStateDict()
        let initialStateData = (try? JSONSerialization.data(withJSONObject: initialStateDict)) ?? Data("{}".utf8)
        let initialStateJson = String(data: initialStateData, encoding: .utf8) ?? "{}"

        let scriptSource = """
        (function() {
          window.__ludoIosState = \(initialStateJson);
          window.LudoNativeiOS = {
            isAvailable: function() { return true; },
            getPlatform: function() { return 'ios'; },
            getAppVersion: function() { return '1.0.0'; },
            getNativeStateJson: function() { return JSON.stringify(window.__ludoIosState); },
            setAuthSession: function(serverUrl, token) {
              window.webkit.messageHandlers.ludoNative.postMessage({
                action: 'setAuthSession',
                serverUrl: serverUrl || '',
                token: token || ''
              });
            },
            clearAuthSession: function() {
              window.webkit.messageHandlers.ludoNative.postMessage({ action: 'clearAuthSession' });
            },
            startScreenSharing: function(serverUrl, token) {
              window.webkit.messageHandlers.ludoNative.postMessage({
                action: 'startScreenSharing',
                serverUrl: serverUrl || '',
                token: token || ''
              });
            },
            stopScreenSharing: function() {
              window.webkit.messageHandlers.ludoNative.postMessage({ action: 'stopScreenSharing' });
            },
            setVoiceEnabled: function(enabled) {
              window.webkit.messageHandlers.ludoNative.postMessage({
                action: 'setVoiceEnabled',
                enabled: !!enabled
              });
            }
          };
        })();
        """

        let userScript = WKUserScript(
            source: scriptSource,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        contentController.addUserScript(userScript)
        contentController.add(context.coordinator, name: "ludoNative")

        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        config.allowsInlineMediaPlayback = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 7/255, green: 10/255, blue: 15/255, alpha: 1)
        webView.scrollView.backgroundColor = webView.backgroundColor
        context.coordinator.webView = webView

        if let url = URL(string: urlString) {
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        let stateDict = buildNativeStateDict()
        if let data = try? JSONSerialization.data(withJSONObject: stateDict),
           let json = String(data: data, encoding: .utf8) {
            let js = "window.__ludoIosState = \(json); if (typeof window.__onLudoNativeState === 'function') { window.__onLudoNativeState(\(json)); }"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func buildNativeStateDict() -> [String: Any] {
        let extState = SharedConfig.broadcastState
        let capturing = extState == "connecting" || extState == "active"
        let wsStatus: String
        switch wsManager.connectionStatus {
        case .connectionLost:
            wsStatus = "connection_lost"
        case .connecting:
            wsStatus = "connecting"
        default:
            wsStatus = wsManager.isConnected ? "connected" : "disconnected"
        }

        var dict: [String: Any] = [
            "available": true,
            "platform": "ios",
            "appVersion": "1.0.0",
            "osVersion": UIDevice.current.systemVersion,
            "wsConnected": wsManager.isConnected,
            "wsStatus": wsStatus,
            "capturing": capturing,
            "screenSharingVerified": wsManager.screenSharingVerified,
        ]
        if let err = SharedConfig.lastBroadcastError ?? wsManager.errorMessage {
            dict["lastError"] = err
        } else {
            dict["lastError"] = NSNull()
        }
        return dict
    }

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        weak var webView: WKWebView?
        private let wsManager: LudoWebSocketManager
        private let voiceCoach: VoiceCoach
        private let bridgeState: LudoNativeiOSBridgeState
        private let onRequestBroadcastPicker: () -> Void
        private let onStopBroadcastCommand: () -> Void

        init(
            wsManager: LudoWebSocketManager,
            voiceCoach: VoiceCoach,
            bridgeState: LudoNativeiOSBridgeState,
            onRequestBroadcastPicker: @escaping () -> Void,
            onStopBroadcastCommand: @escaping () -> Void
        ) {
            self.wsManager = wsManager
            self.voiceCoach = voiceCoach
            self.bridgeState = bridgeState
            self.onRequestBroadcastPicker = onRequestBroadcastPicker
            self.onStopBroadcastCommand = onStopBroadcastCommand
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "ludoNative",
                  let body = message.body as? [String: Any],
                  let action = body["action"] as? String else { return }

            Task { @MainActor in
                switch action {
                case "setAuthSession":
                    let serverUrl = (body["serverUrl"] as? String) ?? ""
                    let token = (body["token"] as? String) ?? ""
                    if !serverUrl.isEmpty { SharedConfig.serverUrl = serverUrl }
                    if !token.isEmpty {
                        SharedConfig.bearerToken = token
                        wsManager.connect(serverUrl: SharedConfig.serverUrl, token: token)
                    }
                case "clearAuthSession":
                    SharedConfig.clearSession()
                    wsManager.disconnect(manual: true)
                    voiceCoach.stop()
                case "startScreenSharing":
                    let serverUrl = (body["serverUrl"] as? String) ?? ""
                    let token = (body["token"] as? String) ?? ""
                    if !serverUrl.isEmpty { SharedConfig.serverUrl = serverUrl }
                    if !token.isEmpty { SharedConfig.bearerToken = token }
                    SharedConfig.lastBroadcastError = nil
                    onRequestBroadcastPicker()
                case "stopScreenSharing":
                    onStopBroadcastCommand()
                case "setVoiceEnabled":
                    let enabled = (body["enabled"] as? Bool) ?? true
                    SharedConfig.voiceEnabled = enabled
                    if !enabled { voiceCoach.stop() }
                default:
                    break
                }
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            Task { @MainActor in
                bridgeState.webLoadError = nil
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            Task { @MainActor in
                bridgeState.webLoadError = error.localizedDescription
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            Task { @MainActor in
                bridgeState.webLoadError = error.localizedDescription
            }
        }
    }
}
