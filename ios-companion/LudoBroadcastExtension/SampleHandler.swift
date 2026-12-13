import CoreImage
import CryptoKit
import ImageIO
import ReplayKit
import UIKit

final class SampleHandler: RPBroadcastSampleHandler, URLSessionWebSocketDelegate {
    private let ciContext = CIContext(options: [.cacheIntermediates: false])
    private let workQueue = DispatchQueue(label: "com.ludoailive.broadcast.queue", qos: .userInitiated)

    private var urlSession: URLSession?
    private var webSocketTask: URLSessionWebSocketTask?
    private var isSocketAuthenticated = false
    private var isSendingFrame = false
    private var isFinishing = false
    private var isPaused = false
    private var pendingStartWidth = 1080
    private var pendingStartHeight = 1920

    private var lastFrameSentAt: TimeInterval = 0
    private var lastFrameHash: Data?
    private var frameSeq = 0
    private var targetFps: Double = 2.0
    private var jpegQuality: CGFloat = 0.72
    private var reconnectAttempt = 0

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        workQueue.async { [weak self] in
            guard let self else { return }
            self.isFinishing = false
            self.isPaused = false
            self.frameSeq = 0
            self.lastFrameSentAt = 0
            self.lastFrameHash = nil
            self.reconnectAttempt = 0
            SharedConfig.lastBroadcastError = nil
            SharedConfig.broadcastState = "connecting"
            self.openWebSocket()
        }
    }

    override func broadcastPaused() {
        workQueue.async { [weak self] in
            self?.isPaused = true
        }
    }

    override func broadcastResumed() {
        workQueue.async { [weak self] in
            self?.isPaused = false
        }
    }

    override func broadcastFinished() {
        let semaphore = DispatchSemaphore(value: 0)
        workQueue.async { [weak self] in
            guard let self else {
                semaphore.signal()
                return
            }
            self.isFinishing = true
            self.isSocketAuthenticated = false
            SharedConfig.broadcastState = "stopped"

            if let task = self.webSocketTask,
               let data = try? JSONSerialization.data(withJSONObject: ["type": "screen:sharing_stopped"]),
               let text = String(data: data, encoding: .utf8) {
                task.send(.string(text)) { _ in
                    semaphore.signal()
                }
            } else {
                semaphore.signal()
            }
        }
        _ = semaphore.wait(timeout: .now() + 0.3)

        workQueue.sync {
            webSocketTask?.cancel(with: .normalClosure, reason: nil)
            webSocketTask = nil
            urlSession?.invalidateAndCancel()
            urlSession = nil
        }
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard sampleBufferType == .video else { return }

        workQueue.async { [weak self] in
            guard let self else { return }
            guard !self.isFinishing, !self.isPaused, self.isSocketAuthenticated, !self.isSendingFrame else {
                return
            }

            let now = Date().timeIntervalSince1970
            let minInterval = 1.0 / max(0.5, min(5.0, self.targetFps))
            guard now - self.lastFrameSentAt >= minInterval else { return }

            guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
            let rawWidth = CVPixelBufferGetWidth(pixelBuffer)
            let rawHeight = CVPixelBufferGetHeight(pixelBuffer)
            if rawWidth > 0 && rawHeight > 0 {
                self.pendingStartWidth = rawWidth
                self.pendingStartHeight = rawHeight
            }

            let orientation = self.extractOrientation(from: sampleBuffer)
            var encodedBase64: String?
            var targetWidth = rawWidth
            var targetHeight = rawHeight
            var frameDigest: Data?

            // Tight autoreleasepool keeps ReplayKit extension well below its ~50 MB Jetsam RAM ceiling
            autoreleasepool {
                var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
                if orientation != .up {
                    ciImage = ciImage.oriented(orientation)
                }

                let extent = ciImage.extent
                guard extent.width > 0, extent.height > 0 else { return }

                let maxDim: CGFloat = 960.0
                let scale = min(1.0, maxDim / max(extent.width, extent.height))
                let scaledImage = scale < 1.0
                    ? ciImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
                    : ciImage

                let normalizedExtent = scaledImage.extent.integral
                guard let cgImage = self.ciContext.createCGImage(scaledImage, from: normalizedExtent) else { return }
                let uiImage = UIImage(cgImage: cgImage)
                guard let jpegData = uiImage.jpegData(compressionQuality: self.jpegQuality) else { return }

                let digest = Data(SHA256.hash(data: jpegData))
                let keepaliveDue = (now - self.lastFrameSentAt) >= 4.0
                if self.frameSeq > 0 && digest == self.lastFrameHash && !keepaliveDue {
                    return
                }

                frameDigest = digest
                targetWidth = Int(normalizedExtent.width)
                targetHeight = Int(normalizedExtent.height)
                encodedBase64 = jpegData.base64EncodedString()
            }

            guard let base64 = encodedBase64, let digest = frameDigest else { return }

            self.lastFrameHash = digest
            self.lastFrameSentAt = now
            self.frameSeq += 1
            self.isSendingFrame = true
            SharedConfig.lastFrameAt = now

            let payload: [String: Any] = [
                "type": "screen:frame",
                "seq": self.frameSeq,
                "capturedAt": Int(now * 1000),
                "width": targetWidth,
                "height": targetHeight,
                "dataBase64": base64,
            ]

            self.sendJson(payload) { [weak self] sendError in
                self?.workQueue.async {
                    guard let self else { return }
                    self.isSendingFrame = false
                    if let sendError {
                        SharedConfig.lastBroadcastError = sendError.localizedDescription
                        SharedConfig.broadcastState = "connection_lost"
                    }
                }
            }
        }
    }

    private func openWebSocket() {
        let serverUrl = SharedConfig.serverUrl
        let token = SharedConfig.bearerToken
        guard !serverUrl.isEmpty, !token.isEmpty else {
            let err = NSError(
                domain: "LudoBroadcast",
                code: 401,
                userInfo: [NSLocalizedDescriptionKey: "Please sign in inside LUDO AI LIVE before starting screen broadcast."]
            )
            SharedConfig.broadcastState = "error"
            SharedConfig.lastBroadcastError = err.localizedDescription
            finishBroadcastWithError(err)
            return
        }

        let cleanBase = serverUrl
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let wsBase = cleanBase
            .replacingOccurrences(of: "https://", with: "wss://")
            .replacingOccurrences(of: "http://", with: "ws://")

        guard let url = URL(string: "\(wsBase)/ws") else {
            let err = NSError(
                domain: "LudoBroadcast",
                code: 400,
                userInfo: [NSLocalizedDescriptionKey: "Invalid LUDO AI LIVE server URL."]
            )
            SharedConfig.broadcastState = "error"
            SharedConfig.lastBroadcastError = err.localizedDescription
            finishBroadcastWithError(err)
            return
        }

        webSocketTask?.cancel(with: .goingAway, reason: nil)
        urlSession?.invalidateAndCancel()

        let config = URLSessionConfiguration.default
        config.waitsForConnectivity = true
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        self.urlSession = session

        var request = URLRequest(url: url)
        request.timeoutInterval = 15
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("ios", forHTTPHeaderField: "x-device-platform")
        request.setValue(UIDevice.current.name, forHTTPHeaderField: "x-device-name")
        request.setValue(UIDevice.current.model, forHTTPHeaderField: "x-device-model")
        request.setValue(UIDevice.current.systemVersion, forHTTPHeaderField: "x-os-version")

        let task = session.webSocketTask(with: request)
        self.webSocketTask = task
        self.isSocketAuthenticated = false
        task.resume()
        listenForMessages(task)
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didOpenWithProtocol protocol: String?
    ) {
        workQueue.async { [weak self] in
            guard let self, webSocketTask === self.webSocketTask, !self.isFinishing else { return }
            self.reconnectAttempt = 0
            let token = SharedConfig.bearerToken
            if !self.isSocketAuthenticated && !token.isEmpty {
                // Redundant JSON auth handshake ensures compatibility even if proxies strip WS headers
                self.sendJson([
                    "type": "auth",
                    "token": token,
                    "clientType": "ios",
                    "deviceName": UIDevice.current.name,
                    "deviceModel": UIDevice.current.model,
                    "osVersion": UIDevice.current.systemVersion,
                ])
            }
        }
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        handleDisconnect(errorMessage: "WebSocket closed (\(closeCode.rawValue))")
    }

    private func listenForMessages(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let message):
                if case .string(let text) = message {
                    self.handleServerMessage(text)
                }
                self.workQueue.async {
                    if !self.isFinishing && self.webSocketTask === task {
                        self.listenForMessages(task)
                    }
                }
            case .failure(let err):
                self.handleDisconnect(errorMessage: err.localizedDescription)
            }
        }
    }

    private func handleServerMessage(_ text: String) {
        guard let data = text.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String else { return }

        workQueue.async { [weak self] in
            guard let self else { return }
            switch type {
            case "auth:ok":
                let wasAuthed = self.isSocketAuthenticated
                self.isSocketAuthenticated = true
                self.reconnectAttempt = 0
                SharedConfig.broadcastState = "active"
                SharedConfig.lastBroadcastError = nil
                if !wasAuthed {
                    self.sendJson([
                        "type": "screen:sharing_started",
                        "screenWidth": self.pendingStartWidth,
                        "screenHeight": self.pendingStartHeight,
                    ])
                }
            case "auth:error":
                let msg = (json["message"] as? String) ?? "Session expired. Sign in again inside LUDO AI LIVE."
                SharedConfig.broadcastState = "error"
                SharedConfig.lastBroadcastError = msg
                let err = NSError(domain: "LudoBroadcast", code: 401, userInfo: [NSLocalizedDescriptionKey: msg])
                self.finishBroadcastWithError(err)
            case "frame:ack":
                SharedConfig.broadcastState = "active"
                if let fps = json["recommendedFps"] as? Double {
                    self.targetFps = fps
                }
                if let q = json["recommendedJpegQuality"] as? Int {
                    self.jpegQuality = CGFloat(max(30, min(95, q))) / 100.0
                }
            case "command:stop_screen_share":
                let err = NSError(
                    domain: "LudoBroadcast",
                    code: 0,
                    userInfo: [NSLocalizedDescriptionKey: "Screen sharing stopped from dashboard."]
                )
                SharedConfig.broadcastState = "stopped"
                self.finishBroadcastWithError(err)
            default:
                break
            }
        }
    }

    private func handleDisconnect(errorMessage: String) {
        workQueue.async { [weak self] in
            guard let self, !self.isFinishing else { return }
            self.isSocketAuthenticated = false
            self.isSendingFrame = false
            SharedConfig.broadcastState = "connection_lost"
            SharedConfig.lastBroadcastError = errorMessage

            self.reconnectAttempt += 1
            if self.reconnectAttempt <= 4 {
                let delay = min(5.0, 1.2 * Double(self.reconnectAttempt))
                self.workQueue.asyncAfter(deadline: .now() + delay) { [weak self] in
                    guard let self, !self.isFinishing else { return }
                    SharedConfig.broadcastState = "connecting"
                    self.openWebSocket()
                }
            }
        }
    }

    private func extractOrientation(from sampleBuffer: CMSampleBuffer) -> CGImagePropertyOrientation {
        guard let rawValue = CMGetAttachment(
            sampleBuffer,
            key: RPVideoSampleOrientationKey as CFString,
            attachmentModeOut: nil
        ) as? NSNumber else {
            return .up
        }
        return CGImagePropertyOrientation(rawValue: rawValue.uint32Value) ?? .up
    }

    private func sendJson(_ obj: [String: Any], completion: ((Error?) -> Void)? = nil) {
        guard let data = try? JSONSerialization.data(withJSONObject: obj),
              let text = String(data: data, encoding: .utf8),
              let task = webSocketTask else {
            completion?(nil)
            return
        }
        task.send(.string(text)) { error in
            completion?(error)
        }
    }
}
