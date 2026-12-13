package com.ludoailive.companion.network

import android.os.Build
import android.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.min
import kotlin.math.pow

enum class ConnectionStatus {
    DISCONNECTED,
    CONNECTING,
    CONNECTED,
    RECONNECTING
}

data class LiveAiState(
    val screenSharingVerified: Boolean = false,
    val ludoDetected: Boolean = false,
    val boardRecognized: Boolean = false,
    val currentTurnLabel: String = "Waiting",
    val recommendationTitle: String? = null,
    val recommendationReason: String? = null,
    val voiceInstruction: String? = null,
    val recommendationKey: String? = null,
    val fps: Double = 0.0
)

object WebSocketHelpers {
    fun buildWsUrl(baseUrl: String): String {
        val cleaned = baseUrl.trim().trimEnd('/')
        return when {
            cleaned.startsWith("https://", ignoreCase = true) ->
                "wss://" + cleaned.substring(8) + "/ws"
            cleaned.startsWith("http://", ignoreCase = true) ->
                "ws://" + cleaned.substring(7) + "/ws"
            cleaned.startsWith("wss://", ignoreCase = true) || cleaned.startsWith("ws://", ignoreCase = true) ->
                "$cleaned/ws"
            else -> "wss://$cleaned/ws"
        }
    }

    fun classifyLatency(rttMs: Long): String = when {
        rttMs <= 80L -> "excellent"
        rttMs <= 180L -> "good"
        rttMs <= 350L -> "fair"
        else -> "poor"
    }
}

class LudoWebSocketClient {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val okHttpClient = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .connectTimeout(15, TimeUnit.SECONDS)
        .build()

    private val _status = MutableStateFlow(ConnectionStatus.DISCONNECTED)
    val status: StateFlow<ConnectionStatus> = _status

    private val _networkQuality = MutableStateFlow("unknown")
    val networkQuality: StateFlow<String> = _networkQuality

    private val _latencyMs = MutableStateFlow<Long?>(null)
    val latencyMs: StateFlow<Long?> = _latencyMs

    private val _lastError = MutableStateFlow<String?>(null)
    val lastError: StateFlow<String?> = _lastError

    private val _aiState = MutableStateFlow(LiveAiState())
    val aiState: StateFlow<LiveAiState> = _aiState

    private val _capturing = MutableStateFlow(false)
    val capturing: StateFlow<Boolean> = _capturing

    private val _commands = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val commands: SharedFlow<String> = _commands

    @Volatile var recommendedFps: Double = 2.0
    @Volatile var recommendedJpegQuality: Int = 75

    private val frameSeq = AtomicInteger(0)
    @Volatile private var activeCaptureWidth: Int = 0
    @Volatile private var activeCaptureHeight: Int = 0

    private var webSocket: WebSocket? = null
    private var heartbeatJob: Job? = null
    private var reconnectJob: Job? = null
    private var manualDisconnect = false
    private var reconnectAttempt = 0
    private var currentBaseUrl: String? = null
    private var currentToken: String? = null

    fun connect(baseUrl: String, bearerToken: String) {
        val normalizedUrl = baseUrl.trim().trimEnd('/')
        if (normalizedUrl.isBlank() || bearerToken.isBlank()) return
        if (
            currentBaseUrl == normalizedUrl &&
            currentToken == bearerToken &&
            (_status.value == ConnectionStatus.CONNECTED || _status.value == ConnectionStatus.CONNECTING)
        ) {
            return
        }
        reconnectJob?.cancel()
        heartbeatJob?.cancel()
        webSocket?.close(1000, "Re-authenticating")
        webSocket = null

        manualDisconnect = false
        currentBaseUrl = normalizedUrl
        currentToken = bearerToken
        reconnectAttempt = 0
        openSocket()
    }

    fun reportCaptureError(message: String) {
        _lastError.value = message
    }

    fun clearError() {
        _lastError.value = null
    }

    fun disconnect() {
        manualDisconnect = true
        _capturing.value = false
        reconnectJob?.cancel()
        heartbeatJob?.cancel()
        webSocket?.close(1000, "User disconnected")
        webSocket = null
        currentToken = null
        _status.value = ConnectionStatus.DISCONNECTED
        _latencyMs.value = null
        _networkQuality.value = "unknown"
        _aiState.value = LiveAiState()
    }

    fun notifySharingStarted(width: Int, height: Int) {
        activeCaptureWidth = width
        activeCaptureHeight = height
        _capturing.value = true
        _lastError.value = null
        frameSeq.set(0)
        sendSharingStartedPayload(width, height)
    }

    fun notifySharingStopped() {
        _capturing.value = false
        activeCaptureWidth = 0
        activeCaptureHeight = 0
        _aiState.value = LiveAiState()
        val payload = JSONObject().apply {
            put("type", "screen:sharing_stopped")
        }
        webSocket?.send(payload.toString())
    }

    fun sendJpegFrame(jpegBytes: ByteArray, width: Int, height: Int, capturedAt: Long) {
        val socket = webSocket ?: return
        if (_status.value != ConnectionStatus.CONNECTED) return
        // Avoid piling up stale video frames on slow mobile networks
        if (socket.queueSize() >= 1_500_000L) return

        val seq = frameSeq.incrementAndGet()
        val encoded = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)
        val payload = JSONObject().apply {
            put("type", "screen:frame")
            put("seq", seq)
            put("capturedAt", capturedAt)
            put("width", width)
            put("height", height)
            put("dataBase64", encoded)
        }
        socket.send(payload.toString())
    }

    private fun sendSharingStartedPayload(width: Int, height: Int) {
        val payload = JSONObject().apply {
            put("type", "screen:sharing_started")
            put("screenWidth", width)
            put("screenHeight", height)
        }
        webSocket?.send(payload.toString())
    }

    private fun openSocket() {
        val baseUrl = currentBaseUrl ?: return
        val token = currentToken ?: return
        val wsUrl = WebSocketHelpers.buildWsUrl(baseUrl)

        _status.value = if (reconnectAttempt == 0) {
            ConnectionStatus.CONNECTING
        } else {
            ConnectionStatus.RECONNECTING
        }
        _lastError.value = null

        val request = Request.Builder()
            .url(wsUrl)
            .addHeader("Authorization", "Bearer $token")
            .addHeader("x-device-platform", "android")
            .addHeader("x-device-name", "${Build.MANUFACTURER} ${Build.MODEL}")
            .addHeader("x-device-model", Build.MODEL)
            .addHeader("x-android-version", Build.VERSION.RELEASE ?: "unknown")
            .build()

        webSocket = okHttpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                reconnectAttempt = 0
                frameSeq.set(0)
                startHeartbeatLoop(webSocket)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
                when (msg.optString("type")) {
                    "auth:ok" -> {
                        _status.value = ConnectionStatus.CONNECTED
                        // If projection remained active across a brief drop, re-announce capture on the new socket
                        if (_capturing.value && activeCaptureWidth > 0 && activeCaptureHeight > 0) {
                            sendSharingStartedPayload(activeCaptureWidth, activeCaptureHeight)
                        }
                    }
                    "pong" -> {
                        val sentAt = msg.optLong("clientTimestamp", 0L)
                        if (sentAt > 0L) {
                            val rtt = (System.currentTimeMillis() - sentAt).coerceAtLeast(1L)
                            _latencyMs.value = rtt
                            _networkQuality.value = WebSocketHelpers.classifyLatency(rtt)
                        }
                    }
                    "frame:ack" -> {
                        if (msg.optBoolean("accepted", false)) {
                            _aiState.value = _aiState.value.copy(
                                screenSharingVerified = true,
                                fps = msg.optDouble("measuredFps", _aiState.value.fps)
                            )
                        }
                        if (msg.has("recommendedFps")) {
                            recommendedFps = msg.optDouble("recommendedFps", 2.0)
                        }
                        if (msg.has("recommendedJpegQuality")) {
                            recommendedJpegQuality = msg.optInt("recommendedJpegQuality", 75)
                        }
                    }
                    "status:update" -> {
                        val payload = msg.optJSONObject("payload") ?: return
                        _aiState.value = _aiState.value.copy(
                            screenSharingVerified = payload.optBoolean("screenSharingActive", false)
                        )
                    }
                    "ai:analysis" -> {
                        val payload = msg.optJSONObject("payload") ?: return
                        val board = payload.optJSONObject("board")
                        val strategy = payload.optJSONObject("strategy")
                        val rec = strategy?.optJSONObject("recommendedMove")

                        val turnText = when {
                            board == null || !payload.optBoolean("boardRecognized", false) -> "Waiting"
                            board.optBoolean("isUserTurn", false) -> {
                                val dice = board.optInt("diceValue", 0)
                                if (dice > 0) "Your Turn · Dice $dice" else "Your Turn"
                            }
                            else -> "Opponent Turn"
                        }

                        val frameSeqNum = payload.optInt("frameSeq", 0)
                        val tokenId = rec?.optString("tokenId", "") ?: ""
                        val diceVal = board?.optInt("diceValue", 0) ?: 0

                        _aiState.value = _aiState.value.copy(
                            ludoDetected = payload.optBoolean("ludoDetected", false),
                            boardRecognized = payload.optBoolean("boardRecognized", false),
                            currentTurnLabel = turnText,
                            recommendationTitle = rec?.optString("actionSummary"),
                            recommendationReason = rec?.optString("shortExplanation"),
                            voiceInstruction = rec?.optString("voiceInstruction"),
                            recommendationKey = if (rec != null) "$frameSeqNum:$tokenId:$diceVal" else null
                        )
                    }
                    "command:start_screen_share" -> {
                        _commands.tryEmit("start_screen_share")
                    }
                    "command:stop_screen_share" -> {
                        _commands.tryEmit("stop_screen_share")
                    }
                    "auth:error", "error", "frame:error" -> {
                        _lastError.value = msg.optString("message", "Server rejected request")
                    }
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                heartbeatJob?.cancel()
                if (!manualDisconnect) {
                    scheduleReconnect()
                } else {
                    _status.value = ConnectionStatus.DISCONNECTED
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                heartbeatJob?.cancel()
                _lastError.value = t.message ?: "WebSocket connection failed"
                if (!manualDisconnect) {
                    scheduleReconnect()
                } else {
                    _status.value = ConnectionStatus.DISCONNECTED
                }
            }
        })
    }

    private fun startHeartbeatLoop(socket: WebSocket) {
        heartbeatJob?.cancel()
        heartbeatJob = scope.launch {
            while (isActive) {
                val payload = JSONObject().apply {
                    put("type", "device:heartbeat")
                    put("timestamp", System.currentTimeMillis())
                    put("networkQuality", _networkQuality.value)
                    _latencyMs.value?.let { put("latencyMs", it) }
                }
                socket.send(payload.toString())
                delay(10_000L)
            }
        }
    }

    private fun scheduleReconnect() {
        reconnectJob?.cancel()
        reconnectAttempt += 1
        val delayMs = min(15_000L, (1_000.0 * 1.6.pow(reconnectAttempt.toDouble())).toLong())
        _status.value = ConnectionStatus.RECONNECTING
        reconnectJob = scope.launch {
            delay(delayMs)
            if (!manualDisconnect) {
                openSocket()
            }
        }
    }
}

object CompanionRuntime {
    val wsClient = LudoWebSocketClient()
}
