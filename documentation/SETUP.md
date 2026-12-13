# LUDO AI LIVE — Phase 1 Setup & Run Instructions

## 1. Web Dashboard & Backend Server

### Prerequisites
- Node.js `v22+` (with built-in `node:sqlite`)

### Environment Variables
Copy `.env.example` if running locally outside AI Studio:
- `GEMINI_API_KEY`: Reserved for Phase 5+ Gemini intelligence (server-side only).
- `SQLITE_DB_PATH`: Path to SQLite database file (defaults to `./data/ludo_ai_live.db`).
- `SESSION_SECRET`: Optional 32+ character HMAC signing key (falls back to secure runtime random bytes when unset).

### Run Commands
```bash
npm install
npm run test       # Runs Phase 1 backend, auth, SQLite, and WebSocket integration tests
npm run dev        # Starts Express + WebSocket + Vite middleware on port 3000
npm run build      # Builds production frontend bundle into dist/
npm run lint       # Type-checks TypeScript across frontend and backend
```

## 2. Android Companion App (`android-companion/`)

1. Open `android-companion/` in Android Studio (Ladybug or newer).
2. Sync Gradle (`compileSdk 35`, `minSdk 26`).
3. Run the app on a physical Android phone or emulator.
4. Enter the backend HTTPS URL (or `http://10.0.2.2:3000` for local emulator testing).
5. Sign in with your registered LUDO AI LIVE credentials or paste an Android pairing token generated from the dashboard's **Live Monitor** tab.
6. Verify that the Windows dashboard updates from `Disconnected` to `Connected` and displays your device name and latency.

## 3. iPhone ReplayKit App (`ios-companion/`)

See [`documentation/IOS_REPLAYKIT_SETUP.md`](./IOS_REPLAYKIT_SETUP.md) for XcodeGen, Apple Developer App Group signing, ReplayKit Broadcast Upload Extension (`SampleHandler.swift`), and iPhone USB/TestFlight installation instructions.

