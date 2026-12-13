# LUDO AI LIVE — Phase 1 System Architecture

## Overview

LUDO AI LIVE is an external, advisory-only intelligence assistant for Ludo Naira. All gameplay actions are performed manually by the user on their Android phone. No anti-cheat bypasses, automated taps, or third-party game credential collection are permitted.

## Three-Component Topology

1. **Windows-Compatible Web Dashboard (`src/`)**
   - React + TypeScript + Tailwind CSS monitoring console served on port `3000`.
   - Authenticates operators via `/api/auth/register` and `/api/auth/login` with Bearer tokens stored strictly in memory.
   - Connects over `/ws` to receive real-time authoritative device, session, and event broadcasts.
   - Displays strictly factual device status (`Disconnected` whenever no Android device is connected).

2. **Cloud Backend & Real-Time Orchestrator (`server/` & `server.ts`)**
   - Express HTTP server + `ws` WebSocket ConnectionManager + SQLite (`node:sqlite` `DatabaseSync` with WAL mode).
   - Modular structure:
     - `server/database/schema.ts`: 9 relational tables covering users, auth sessions, device connections, game sessions, board snapshots, recommendations, session events, error logs, and user settings.
     - `server/security/auth.ts`: `scrypt` salted password hashing, HMAC-SHA256 signed bearer tokens, and HTTP/WebSocket auth enforcement.
     - `server/sessions/stateMachine.ts`: 12-state session lifecycle (`Disconnected` through `Session ended`).
     - `server/ws/connectionManager.ts`: Tracks authenticated dashboard & Android sockets, prunes stale connections, and broadcasts authoritative updates.
     - `server/api/routes.ts`: Parameterized REST endpoints with strict ownership enforcement.
     - `server/logging/logger.ts`: Structured console + SQLite error and operational logging.

3. **Android Companion Application (`android-companion/`)**
   - Native Kotlin + Jetpack Compose project (`minSdk 26`, `compileSdk 35`).
   - Phase 1 implements account authentication, pairing token connection, `CompanionForegroundService`, and authenticated OkHttp WebSocket heartbeats with latency-based network quality classification.
   - Phase 2 will attach Android `MediaProjection` screen capture to `CompanionForegroundService` to stream JPEG frames to `/ws`.
