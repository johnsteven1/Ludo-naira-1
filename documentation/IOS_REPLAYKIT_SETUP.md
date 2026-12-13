# LUDO AI LIVE — iPhone ReplayKit Screen Sharing Build & Install Guide

## Why iOS Requires a Native ReplayKit Extension
Apple iOS does **not** allow Safari or mobile web browsers to capture other apps (such as Ludo Naira) via `navigator.mediaDevices.getDisplayMedia`. Screen recording across apps on iPhone is restricted by iOS to native **ReplayKit Broadcast Upload Extensions** (`RPBroadcastSampleHandler`).

The native iOS project in `ios-companion/` includes:
- `LudoAILive` (`com.ludoailive.app`): Loads the LUDO AI LIVE dashboard (`WKWebView` + `window.LudoNativeiOS` bridge), syncs your signed-in session token to App Group `group.com.ludoailive.shared`, presents the Apple ReplayKit broadcast picker, and speaks recommended moves aloud via background `AVAudioSession` (`VoiceCoach`).
- `LudoBroadcastExtension` (`com.ludoailive.app.broadcast`): Apple ReplayKit Broadcast Upload Extension (`SampleHandler.swift`) that captures live video frames, handles portrait/landscape orientation, compresses to JPEG within ReplayKit's 50 MB memory cap, and streams frames securely over `wss://.../ws` to the LUDO AI LIVE backend.

---

## Prerequisites
- A Mac with **Xcode 15+** and **Homebrew** (`xcodegen` installed via `brew install xcodegen`)
- An **Apple Developer Account** (free Personal Team works for USB install on your own iPhone for 7 days; paid Apple Developer Program `$99/yr` supports TestFlight & long-lived provisioning)
- Your iPhone running **iOS 16.0 or newer**

---

## Step 1 — Generate the Xcode Project
From the `ios-companion/` folder on your Mac:
```bash
cd ios-companion
brew install xcodegen   # if not already installed
xcodegen generate
open LudoAILive.xcodeproj
```

## Step 2 — Configure Bundle IDs, App Group & Signing
Because Apple requires unique Bundle IDs per Developer Team:
1. Select the **LudoAILive** project in Xcode's left navigator.
2. Under **Signing & Capabilities** for target **`LudoAILive`**:
   - Select your **Team**.
   - Ensure Bundle Identifier is unique if needed (e.g. `com.yourname.ludoailive.app`).
   - Confirm **App Groups** contains `group.com.ludoailive.shared` (or your custom group ID).
3. Repeat under **Signing & Capabilities** for target **`LudoBroadcastExtension`**:
   - Select the **same Team**.
   - Set Bundle Identifier to `<AppBundleId>.broadcast` (e.g. `com.yourname.ludoailive.app.broadcast`).
   - Confirm **App Groups** matches the exact same group ID.
   - If you changed the Bundle ID or App Group, update `appGroupId` and `broadcastExtensionBundleId` in `ios-companion/Shared/SharedConfig.swift`.
4. Confirm `LUDO_DEFAULT_SERVER_URL` in both `Info.plist` files points to your deployed HTTPS LUDO AI LIVE URL.

## Step 3 — Build & Install onto iPhone
### Option A: Direct USB Install via Xcode
1. Connect your iPhone to your Mac via USB and unlock it (enable **Developer Mode** under iPhone *Settings → Privacy & Security → Developer Mode* if prompted).
2. Choose your iPhone as the run destination in Xcode and click **Run (⌘R)**.
3. On first install with a free team, trust the developer certificate under *iPhone Settings → General → VPN & Device Management*.

### Option B: Cloud Build via GitHub Actions
The repository includes `.github/workflows/build-ios.yml`, which generates `LudoAILive.xcodeproj` on `macos-latest`, verifies compilation, and builds a signed `.xcarchive` when Apple Developer signing secrets (`APPLE_CERTIFICATE_P12_BASE64`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_PROVISIONING_APP_BASE64`, `APPLE_PROVISIONING_EXT_BASE64`) are configured in GitHub Secrets.

---

## Step 4 — How to Play Ludo Naira with LUDO AI LIVE on iPhone
1. Open **LUDO AI LIVE** on your iPhone and sign in to your account.
2. Tap **START LIVE SCREEN SHARING**.
3. In Apple's ReplayKit Broadcast prompt, confirm **LUDO AI LIVE Screen Broadcast** and tap **Start Broadcast** (or open Control Center → long-press Screen Recording → choose **LUDO AI LIVE Screen Broadcast**).
4. Once the red broadcast indicator appears, switch to **Ludo Naira**.
5. LUDO AI LIVE stays connected in the background, detects Ludo Naira, analyzes the board and dice, and speaks the strongest legal move aloud.
6. Tap the red status bar pill or **STOP SCREEN SHARING** in LUDO AI LIVE when finished.
