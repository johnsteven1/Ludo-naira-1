import ReplayKit
import SwiftUI

struct ContentView: View {
    @StateObject private var wsManager = LudoWebSocketManager()
    @StateObject private var bridgeState = LudoNativeiOSBridgeState()
    @State private var serverUrl = SharedConfig.serverUrl
    @State private var bearerToken = SharedConfig.bearerToken
    @State private var email = ""
    @State private var password = ""
    @State private var loading = false
    @State private var authError: String?
    @State private var voiceEnabled = SharedConfig.voiceEnabled
    @State private var useNativeFallbackView = false
    @State private var hiddenPickerRef: RPSystemBroadcastPickerView?

    private let authClient = LudoAuthClient()
    private let voiceCoach = VoiceCoach()
    private let statusTimer = Timer.publish(every: 1.0, on: .main, in: .common).autoconnect()
    @State private var extBroadcastState = SharedConfig.broadcastState

    var body: some View {
        ZStack {
            Color(red: 7/255, green: 10/255, blue: 15/255).ignoresSafeArea()

            if !useNativeFallbackView && bridgeState.webLoadError == nil {
                ZStack {
                    LudoWebView(
                        urlString: serverUrl,
                        wsManager: wsManager,
                        voiceCoach: voiceCoach,
                        bridgeState: bridgeState,
                        onRequestBroadcastPicker: {
                            if !ReplayKitPickerView.triggerSystemPicker(hiddenPickerRef) {
                                bridgeState.showBroadcastSheet = true
                            }
                        },
                        onStopBroadcastCommand: {
                            stopBroadcastViaApi()
                        }
                    )
                    .ignoresSafeArea(edges: .bottom)

                    // Invisible ReplayKit picker kept mounted so START LIVE SCREEN SHARING triggers Apple's broadcast prompt cleanly
                    ReplayKitPickerView { picker in
                        hiddenPickerRef = picker
                    }
                    .frame(width: 1, height: 1)
                    .opacity(0.01)
                    .allowsHitTesting(false)
                }
            } else {
                nativeFallbackBody
            }
        }
        .sheet(isPresented: $bridgeState.showBroadcastSheet) {
            replayKitSheet
                .presentationDetents([.medium])
        }
        .onOpenURL { url in
            guard url.scheme == "ludoailive", url.host == "share",
                  let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return }
            if let s = comps.queryItems?.first(where: { $0.name == "server" })?.value {
                serverUrl = s
                SharedConfig.serverUrl = s
            }
            if let t = comps.queryItems?.first(where: { $0.name == "token" })?.value {
                bearerToken = t
                SharedConfig.bearerToken = t
                wsManager.connect(serverUrl: serverUrl, token: bearerToken)
            }
            bridgeState.showBroadcastSheet = true
        }
        .onAppear {
            if !bearerToken.isEmpty && !serverUrl.isEmpty {
                wsManager.connect(serverUrl: serverUrl, token: bearerToken)
            }
        }
        .onReceive(statusTimer) { _ in
            extBroadcastState = SharedConfig.broadcastState
        }
        .onChange(of: wsManager.recommendationKey) { key in
            if let key, let spoken = wsManager.voiceInstruction, wsManager.screenSharingVerified {
                voiceCoach.speakIfNew(key: key, text: spoken, enabled: SharedConfig.voiceEnabled)
            }
        }
    }

    private var replayKitSheet: some View {
        ZStack {
            Color(red: 10/255, green: 14/255, blue: 22/255).ignoresSafeArea()

            VStack(spacing: 18) {
                Text("LUDO AI LIVE")
                    .font(.caption.bold())
                    .foregroundColor(Color(red: 16/255, green: 185/255, blue: 129/255))

                Text("Start iPhone Screen Broadcast")
                    .font(.title3.bold())
                    .foregroundColor(.white)

                Text("Tap the button below to open Apple ReplayKit, confirm LUDO AI LIVE Screen Broadcast, then switch to Ludo Naira.")
                    .font(.subheadline)
                    .foregroundColor(Color.white.opacity(0.78))
                    .multilineTextAlignment(.center)

                ZStack {
                    RoundedRectangle(cornerRadius: 16)
                        .fill(Color(red: 16/255, green: 185/255, blue: 129/255))
                        .frame(height: 56)

                    HStack(spacing: 10) {
                        Image(systemName: "record.circle")
                        Text("START BROADCAST")
                            .font(.subheadline.bold())
                    }
                    .foregroundColor(Color(red: 3/255, green: 18/255, blue: 11/255))

                    ReplayKitPickerView()
                        .frame(height: 56)
                        .opacity(0.02)
                }

                Button("Close") {
                    bridgeState.showBroadcastSheet = false
                }
                .font(.subheadline.weight(.medium))
                .foregroundColor(.gray)
                .padding(.top, 4)
            }
            .padding(24)
        }
    }

    private var nativeFallbackBody: some View {
        ScrollView {
            VStack(spacing: 20) {
                HStack {
                    Text("LUDO AI LIVE")
                        .font(.headline.bold())
                        .foregroundColor(.white)
                    Spacer()
                    if !bearerToken.isEmpty {
                        Button("Sign Out") {
                            wsManager.disconnect()
                            SharedConfig.clearSession()
                            bearerToken = ""
                        }
                        .font(.caption)
                        .foregroundColor(.gray)
                    }
                }

                if bearerToken.isEmpty {
                    signInCard
                } else {
                    mainPlayCard
                    if wsManager.screenSharingVerified, let recTitle = wsManager.recommendationTitle {
                        blueRecommendationCard(title: recTitle, reason: wsManager.recommendationReason)
                    }
                    statusGrid
                }

                if bridgeState.webLoadError != nil {
                    Button("Retry Live Dashboard") {
                        bridgeState.webLoadError = nil
                        useNativeFallbackView = false
                    }
                    .font(.caption.bold())
                    .foregroundColor(Color(red: 16/255, green: 185/255, blue: 129/255))
                }
            }
            .padding(20)
        }
    }

    private var signInCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Sign in to LUDO AI LIVE")
                .font(.title3.bold())
                .foregroundColor(.white)

            TextField("App Link", text: $serverUrl)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .padding(12)
                .background(Color.white.opacity(0.06))
                .cornerRadius(12)
                .foregroundColor(.white)

            TextField("Email", text: $email)
                .textInputAutocapitalization(.never)
                .keyboardType(.emailAddress)
                .padding(12)
                .background(Color.white.opacity(0.06))
                .cornerRadius(12)
                .foregroundColor(.white)

            SecureField("Password", text: $password)
                .padding(12)
                .background(Color.white.opacity(0.06))
                .cornerRadius(12)
                .foregroundColor(.white)

            if let authError {
                Text(authError).font(.caption).foregroundColor(.red)
            }

            Button {
                Task {
                    loading = true
                    authError = nil
                    do {
                        let token = try await authClient.login(serverUrl: serverUrl, email: email, password: password)
                        SharedConfig.serverUrl = serverUrl
                        SharedConfig.bearerToken = token
                        bearerToken = token
                        wsManager.connect(serverUrl: serverUrl, token: token)
                    } catch {
                        authError = error.localizedDescription
                    }
                    loading = false
                }
            } label: {
                Text(loading ? "SIGNING IN..." : "SIGN IN")
                    .font(.subheadline.bold())
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(Color(red: 16/255, green: 185/255, blue: 129/255))
                    .foregroundColor(.black)
                    .cornerRadius(14)
            }
            .disabled(loading || serverUrl.isEmpty || email.isEmpty || password.isEmpty)
        }
        .padding(20)
        .background(Color(red: 16/255, green: 22/255, blue: 32/255))
        .cornerRadius(20)
    }

    private var mainPlayCard: some View {
        VStack(spacing: 14) {
            Text(wsManager.connectionStatus.rawValue.uppercased())
                .font(.caption.bold())
                .foregroundColor(statusColor)

            Text("Ready to play?")
                .font(.title.bold())
                .foregroundColor(.white)

            Text("Share your phone screen and let LUDO AI analyze your Ludo game in real time.")
                .font(.subheadline)
                .foregroundColor(Color.white.opacity(0.75))
                .multilineTextAlignment(.center)

            ZStack {
                RoundedRectangle(cornerRadius: 16)
                    .fill(Color(red: 16/255, green: 185/255, blue: 129/255))
                    .frame(height: 56)

                HStack(spacing: 10) {
                    Image(systemName: "record.circle")
                    Text("START LIVE SCREEN SHARING")
                        .font(.subheadline.bold())
                }
                .foregroundColor(Color(red: 3/255, green: 18/255, blue: 11/255))

                ReplayKitPickerView()
                    .frame(height: 56)
                    .opacity(0.02)
            }

            HStack(spacing: 10) {
                Button {
                    stopBroadcastViaApi()
                } label: {
                    Text("STOP SCREEN SHARING")
                        .font(.caption.bold())
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(Color.white.opacity(0.06))
                        .foregroundColor(.white)
                        .cornerRadius(12)
                }

                Button {
                    voiceEnabled.toggle()
                    SharedConfig.voiceEnabled = voiceEnabled
                    if !voiceEnabled { voiceCoach.stop() }
                } label: {
                    Text(voiceEnabled ? "VOICE ON" : "VOICE OFF")
                        .font(.caption.bold())
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(Color.white.opacity(0.06))
                        .foregroundColor(voiceEnabled ? .green : .gray)
                        .cornerRadius(12)
                }
            }
        }
        .padding(24)
        .background(Color(red: 16/255, green: 22/255, blue: 32/255))
        .cornerRadius(24)
    }

    private var statusColor: Color {
        switch wsManager.connectionStatus {
        case .screenSharingActive: return .green
        case .aiAnalyzing: return .blue
        case .connecting: return .orange
        case .connectionLost: return .red
        case .screenSharingStopped: return .gray
        }
    }

    private func blueRecommendationCard(title: String, reason: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("AI RECOMMENDATION")
                .font(.caption.bold())
                .foregroundColor(Color.blue.opacity(0.9))
            Text(title)
                .font(.headline.bold())
                .foregroundColor(.white)
            if let reason {
                Text(reason)
                    .font(.caption)
                    .foregroundColor(Color.white.opacity(0.85))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(18)
        .background(Color.blue.opacity(0.18))
        .overlay(
            RoundedRectangle(cornerRadius: 18)
                .stroke(Color.blue.opacity(0.7), lineWidth: 1)
        )
        .cornerRadius(18)
    }

    private var statusGrid: some View {
        VStack(spacing: 12) {
            statusRow("Device Connection", wsManager.isConnected ? "Connected (iPhone)" : wsManager.connectionStatus.rawValue)
            statusRow("Screen-Sharing Status", wsManager.connectionStatus.rawValue)
            statusRow("Ludo Detection", !wsManager.screenSharingVerified ? "Waiting" : (wsManager.ludoDetected ? "LUDO NAIRA DETECTED" : "SEARCHING FOR LUDO NAIRA"))
            statusRow("Board Recognition", !wsManager.screenSharingVerified ? "Waiting" : (wsManager.boardRecognized ? "BOARD RECOGNIZED" : "Scanning..."))
            statusRow("Current Turn", wsManager.currentTurnLabel)
            statusRow("AI Recommendation", wsManager.recommendationTitle ?? "Waiting")
        }
        .padding(18)
        .background(Color(red: 16/255, green: 22/255, blue: 32/255))
        .cornerRadius(20)
    }

    private func statusRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).font(.caption).foregroundColor(.gray)
            Spacer()
            Text(value).font(.caption.bold()).foregroundColor(.white)
        }
    }

    private func stopBroadcastViaApi() {
        let cleanBase = SharedConfig.serverUrl
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(cleanBase)/api/stream/command"),
              !SharedConfig.bearerToken.isEmpty else { return }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(SharedConfig.bearerToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["command": "stop_screen_share"])
        URLSession.shared.dataTask(with: req).resume()
    }
}
