import Foundation

enum SharedConfig {
    static let appGroupId = "group.com.ludoailive.shared"
    static let broadcastExtensionBundleId = "com.ludoailive.app.broadcast"
    static let fallbackServerUrl = "https://ais-dev-kptnhljbumx44mu4uiboeh-469673034188.us-east1.run.app"

    private static var defaults: UserDefaults? {
        UserDefaults(suiteName: appGroupId)
    }

    static var defaultServerUrl: String {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "LUDO_DEFAULT_SERVER_URL") as? String {
            let trimmed = configured.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                return trimmed
            }
        }
        return fallbackServerUrl
    }

    static var serverUrl: String {
        get {
            let stored = defaults?.string(forKey: "server_url")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return stored.isEmpty ? defaultServerUrl : stored
        }
        set {
            defaults?.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "server_url")
        }
    }

    static var bearerToken: String {
        get { defaults?.string(forKey: "bearer_token") ?? "" }
        set { defaults?.set(newValue, forKey: "bearer_token") }
    }

    static var voiceEnabled: Bool {
        get {
            if defaults?.object(forKey: "voice_enabled") == nil { return true }
            return defaults?.bool(forKey: "voice_enabled") ?? true
        }
        set { defaults?.set(newValue, forKey: "voice_enabled") }
    }

    static var broadcastState: String {
        get { defaults?.string(forKey: "broadcast_state") ?? "stopped" }
        set { defaults?.set(newValue, forKey: "broadcast_state") }
    }

    static var lastBroadcastError: String? {
        get { defaults?.string(forKey: "last_broadcast_error") }
        set {
            if let newValue, !newValue.isEmpty {
                defaults?.set(newValue, forKey: "last_broadcast_error")
            } else {
                defaults?.removeObject(forKey: "last_broadcast_error")
            }
        }
    }

    static var lastFrameAt: TimeInterval {
        get { defaults?.double(forKey: "last_frame_at") ?? 0 }
        set { defaults?.set(newValue, forKey: "last_frame_at") }
    }

    static func clearSession() {
        defaults?.removeObject(forKey: "bearer_token")
        defaults?.set("stopped", forKey: "broadcast_state")
        defaults?.removeObject(forKey: "last_broadcast_error")
    }
}
