# LUDO AI LIVE — Phase 1 API & WebSocket Specification

## REST Endpoints

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Server, SQLite, and Phase 1 capability status |
| `POST` | `/api/auth/register` | Public | Create operator account and return Bearer token |
| `POST` | `/api/auth/login` | Public | Authenticate operator and return Bearer token |
| `POST` | `/api/auth/logout` | Bearer | Revoke current session token |
| `GET` | `/api/auth/me` | Bearer | Retrieve authenticated user profile |
| `POST` | `/api/devices/android-token` | Bearer | Issue 24h scoped Android companion Bearer token |
| `GET` | `/api/status` | Bearer | Authoritative runtime status, connected device, and 25 recent events |
| `GET` | `/api/sessions` | Bearer | List recorded game sessions and aggregate counters |
| `POST` | `/api/sessions/:id/end` | Bearer | Transition an active session to `Session ended` |
| `GET` | `/api/logs` | Bearer | Query persisted operational/error logs (`?severity=&component=`) |
| `DELETE` | `/api/logs` | Bearer | Clear user log entries |
| `GET` | `/api/settings` | Bearer | Read voice and adaptive streaming configuration |
| `PUT` | `/api/settings` | Bearer | Validate and persist voice and streaming configuration |

## WebSocket Protocol (`/ws`)

- **Android Authentication**: Send `Authorization: Bearer <token>` on upgrade (plus optional `x-device-name`, `x-device-model`, `x-android-version` headers).
- **Dashboard Authentication**: Connect to `/ws` and send `{ "type": "auth", "token": "<bearer>", "clientType": "dashboard" }` within 6 seconds.
- **Server Events**:
  - `auth:ok`: Confirms connection and sends initial `status` snapshot.
  - `status:update`: Authoritative real-time broadcast whenever Android connects, disconnects, sends heartbeat telemetry, or changes session state.
  - `pong`: Latency echo for RTT calculation.
- **Client Events**:
  - `device:heartbeat` / `ping`: Updates latency and network quality (`excellent | good | fair | poor | unknown`).
  - `screen:sharing_started` / `screen:sharing_stopped`: Transitions active session state between `Connected`, `Waiting for game`, and `Session ended`.
