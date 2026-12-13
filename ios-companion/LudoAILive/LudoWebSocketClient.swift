import Foundation
import UIKit

enum LudoConnectionStatus: String {
    case connecting = "Connecting"
    case screenSharingActive = "Screen sharing active"
    case aiAnalyzing = "AI analyzing"
    case connectionLost = "Connection lost"
    case screenSharingStopped = "Screen sharing stopped"
}

@MainActor
final class LudoAuthClient {
    struct AuthResponse: Decodable {
        let token: String
    }

    func login(serverUrl: String, email: String, password: String) async throws -> String {
        let cleanBase = serverUrl
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(cleanBase)/api/auth/login") else {
            throw NSError(domain: "LudoAuth", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid app link"])
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "email": email.trimmingCharacters(in: .whitespacesAndNewlines),
            "password": password,
            "clientType": "ios",
        ])

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            let errObj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw NSError(domain: "LudoAuth", code: 401, userInfo: [NSLocalizedDescriptionKey: errObj ?? "Sign-in failed"])
        }

        let decoded = try JSONDecoder().decode(AuthResponse.self, from: data)
        return decoded.token
    }
}

@MainActor
final class LudoWebSocketManager: ObservableObject {
    @Published var isConnected = false
    @Published var hasConnectedOnce = false
    @Published var screenSharingVerified = false
    @Published var capturePending = false
    @Published var aiAnalyzing = false
    @Published var ludoDetected = false
    @Published var boardRecognized = false
    @Published var currentTurnLabel = "Waiting"
    @Published var recommendationTitle: String?
    @Published var recommendationReason: String?
    @Published var voiceInstruction: String?
    @Published var recommendationKey: String?
    @Published var errorMessage: String?

    var connectionStatus: LudoConnectionStatus {
        let extState = SharedConfig.broadcastState
        if !isConnected && (hasConnectedOnce || extState == "connection_lost") {
            return .connectionLost
        }
        if screenSharingVerified && aiAnalyzing {
            return .aiAnalyzing
        }
        if screenSharingVerified {
            return .screenSharingActive
        }
        if !isConnected || capturePending || extState == "connecting" {
            return .connecting
        }
        return .screenSharingStopped
    }

    private var task: URLSessionWebSocketTask?
    private var heartbeatTimer: Timer?
    private var currentServerUrl = ""
    private var currentToken = ""
    private var manualDisconnect = false
    private var reconnectAttempt = 0

    func connect(serverUrl: String, token: String) {
        let cleanBase = serverUrl
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !cleanBase.isEmpty, !token.isEmpty else { return }

        disconnect(manual: false)
        manualDisconnect = false
        currentServerUrl = cleanBase
        currentToken = token

        let wsBase = cleanBase
            .replacingOccurrences(of: "https://", with: "wss://")
            .replacingOccurrences(of: "http://", with: "ws://")
        guard let url = URL(string: "\(wsBase)/ws") else { return }

        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("ios", forHTTPHeaderField: "x-device-platform")
        request.setValue(UIDevice.current.name, forHTTPHeaderField: "x-device-name")
        request.setValue(UIDevice.current.model, forHTTPHeaderField: "x-device-model")
        request.setValue(UIDevice.current.systemVersion, forHTTPHeaderField: "x-os-version")

        let wsTask = URLSession.shared.webSocketTask(with: request)
        self.task = wsTask
        wsTask.resume()
        receiveLoop(wsTask)

        heartbeatTimer = Timer.scheduledTimer(withTimeInterval: 10.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.sendHeartbeat()
            }
        }
    }

    func disconnect(manual: Bool = true) {
        manualDisconnect = manual
        heartbeatTimer?.invalidate()
        heartbeatTimer = nil
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        isConnected = false
        if manual {
            hasConnectedOnce = false
            reconnectAttempt = 0
            screenSharingVerified = false
            capturePending = false
            aiAnalyzing = false
            ludoDetected = false
            boardRecognized = false
            currentTurnLabel = "Waiting"
            recommendationTitle = nil
            recommendationReason = nil
        }
    }

    private func sendHeartbeat() {
        let payload: [String: Any] = [
            "type": "device:heartbeat",
            "timestamp": Int(Date().timeIntervalSince1970 * 1000),
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        task?.send(.string(text)) { _ in }
    }

    private func receiveLoop(_ wsTask: URLSessionWebSocketTask) {
        wsTask.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.task === wsTask else { return }
                switch result {
                case .success(let message):
                    if case .string(let text) = message {
                        self.handleMessage(text)
                    }
                    self.receiveLoop(wsTask)
                case .failure(let err):
                    self.isConnected = false
                    self.errorMessage = err.localizedDescription
                    if !self.manualDisconnect {
                        self.reconnectAttempt += 1
                        let delay = min(10.0, 1.5 * Double(self.reconnectAttempt))
                        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                            if !self.manualDisconnect {
                                self.connect(serverUrl: self.currentServerUrl, token: self.currentToken)
                            }
                        }
                    }
                }
            }
        }
    }

    private func handleMessage(_ text: String) {
        guard let data = text.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String else { return }

        switch type {
        case "auth:ok":
            isConnected = true
            hasConnectedOnce = true
            reconnectAttempt = 0
            errorMessage = nil
        case "status:update":
            if let payload = json["payload"] as? [String: Any] {
                screenSharingVerified = (payload["screenSharingActive"] as? Bool) ?? false
                capturePending = (payload["capturePending"] as? Bool) ?? false
                aiAnalyzing = (payload["aiAnalyzing"] as? Bool) ?? false
            }
        case "ai:analysis":
            guard let payload = json["payload"] as? [String: Any] else { return }
            aiAnalyzing = false
            ludoDetected = (payload["ludoDetected"] as? Bool) ?? false
            boardRecognized = (payload["boardRecognized"] as? Bool) ?? false

            let board = payload["board"] as? [String: Any]
            let strategy = payload["strategy"] as? [String: Any]
            let rec = strategy?["recommendedMove"] as? [String: Any]

            if let board, boardRecognized {
                let isUser = (board["isUserTurn"] as? Bool) ?? false
                let dice = (board["diceValue"] as? Int) ?? 0
                currentTurnLabel = isUser ? (dice > 0 ? "Your Turn · Dice \(dice)" : "Your Turn") : "Opponent Turn"
            } else {
                currentTurnLabel = "Waiting"
            }

            recommendationTitle = rec?["actionSummary"] as? String
            recommendationReason = rec?["shortExplanation"] as? String
            voiceInstruction = rec?["voiceInstruction"] as? String

            if let rec, let seq = payload["frameSeq"] as? Int {
                let tokenId = (rec["tokenId"] as? String) ?? ""
                let dice = (board?["diceValue"] as? Int) ?? 0
                recommendationKey = "\(seq):\(tokenId):\(dice)"
            }
        case "auth:error", "error":
            errorMessage = json["message"] as? String
        default:
            break
        }
    }
}
