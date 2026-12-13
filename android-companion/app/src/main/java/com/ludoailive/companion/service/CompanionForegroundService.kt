package com.ludoailive.companion.service

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import com.ludoailive.companion.audio.VoiceCoach
import com.ludoailive.companion.capture.ScreenCaptureManager
import com.ludoailive.companion.network.CompanionRuntime
import com.ludoailive.companion.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class CompanionForegroundService : Service() {
    companion object {
        const val CHANNEL_ID = "ludo_ai_live_companion"
        const val NOTIFICATION_ID = 1001
        const val ACTION_START = "com.ludoailive.companion.action.START"
        const val ACTION_START_PROJECTION = "com.ludoailive.companion.action.START_PROJECTION"
        const val ACTION_STOP_PROJECTION = "com.ludoailive.companion.action.STOP_PROJECTION"
        const val ACTION_SET_VOICE = "com.ludoailive.companion.action.SET_VOICE"
        const val ACTION_STOP = "com.ludoailive.companion.action.STOP"
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"
        const val EXTRA_VOICE_ENABLED = "voice_enabled"
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var captureManager: ScreenCaptureManager? = null
    private var voiceCoach: VoiceCoach? = null
    @Volatile private var voiceEnabled: Boolean = true

    private val screenStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> {
                    captureManager?.setPaused(true)
                    if (captureManager != null) {
                        promoteForeground("Screen locked · Paused until unlocked", isMediaProjection = true)
                    }
                }
                Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> {
                    captureManager?.setPaused(false)
                    if (captureManager != null) {
                        promoteForeground("Screen sharing active · Watching for Ludo Naira", isMediaProjection = true)
                    }
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        ensureNotificationChannel()
        voiceCoach = VoiceCoach(this)

        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        ContextCompat.registerReceiver(this, screenStateReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)

        // Keep spoken recommendations working while Ludo Naira is in the foreground
        serviceScope.launch {
            CompanionRuntime.wsClient.aiState.collect { aiState ->
                val key = aiState.recommendationKey
                val spoken = aiState.voiceInstruction
                if (key != null && spoken != null && aiState.screenSharingVerified) {
                    voiceCoach?.speakIfNew(key, spoken, voiceEnabled)
                }
            }
        }

        // Support remote STOP SCREEN SHARING commands dispatched from a Windows dashboard
        serviceScope.launch {
            CompanionRuntime.wsClient.commands.collect { cmd ->
                if (cmd == "stop_screen_share" && captureManager != null) {
                    stopCaptureAndReset("Connected to LUDO AI LIVE")
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ensureNotificationChannel()

        when (intent?.action) {
            ACTION_STOP -> {
                captureManager?.stop()
                captureManager = null
                voiceCoach?.stop()
                CompanionRuntime.wsClient.notifySharingStopped()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }

            ACTION_STOP_PROJECTION -> {
                stopCaptureAndReset("Connected to LUDO AI LIVE")
                return START_STICKY
            }

            ACTION_SET_VOICE -> {
                voiceEnabled = intent.getBooleanExtra(EXTRA_VOICE_ENABLED, true)
                if (!voiceEnabled) {
                    voiceCoach?.stop()
                }
                return START_STICKY
            }

            ACTION_START_PROJECTION -> {
                val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
                val data = IntentCompat.getParcelableExtra(intent, EXTRA_RESULT_DATA, Intent::class.java)
                if (resultCode != Activity.RESULT_OK || data == null) {
                    CompanionRuntime.wsClient.reportCaptureError("Screen-capture permission was not granted.")
                    return START_STICKY
                }

                // Android 14+ requires foreground service with mediaProjection type BEFORE getMediaProjection
                try {
                    promoteForeground("Starting screen capture · Waiting for first frame", isMediaProjection = true)
                } catch (sec: SecurityException) {
                    CompanionRuntime.wsClient.reportCaptureError(
                        sec.message ?: "Android denied foreground mediaProjection service."
                    )
                    return START_STICKY
                }

                val projectionManager =
                    getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                val projection = try {
                    projectionManager.getMediaProjection(resultCode, data)
                } catch (err: Throwable) {
                    CompanionRuntime.wsClient.reportCaptureError(
                        err.message ?: "Android MediaProjection could not be initialized."
                    )
                    promoteForeground("Connected to LUDO AI LIVE", isMediaProjection = false)
                    return START_STICKY
                }

                if (projection == null) {
                    CompanionRuntime.wsClient.reportCaptureError("Android MediaProjection could not be initialized.")
                    promoteForeground("Connected to LUDO AI LIVE", isMediaProjection = false)
                    return START_STICKY
                }

                captureManager?.stop()
                val manager = ScreenCaptureManager(
                    context = this,
                    mediaProjection = projection,
                    getTargetFps = { CompanionRuntime.wsClient.recommendedFps },
                    getJpegQuality = { CompanionRuntime.wsClient.recommendedJpegQuality },
                    onJpegFrame = { bytes, w, h, ts ->
                        CompanionRuntime.wsClient.sendJpegFrame(bytes, w, h, ts)
                    },
                    onStopped = { reason ->
                        captureManager = null
                        voiceCoach?.stop()
                        CompanionRuntime.wsClient.notifySharingStopped()
                        if (reason != null) {
                            CompanionRuntime.wsClient.reportCaptureError(reason)
                        }
                        promoteForeground("Connected to LUDO AI LIVE", isMediaProjection = false)
                    }
                )
                captureManager = manager

                try {
                    val (w, h) = manager.start()
                    CompanionRuntime.wsClient.notifySharingStarted(w, h)
                    promoteForeground("Screen sharing active · Open Ludo Naira", isMediaProjection = true)
                } catch (err: Throwable) {
                    manager.stop()
                    captureManager = null
                    CompanionRuntime.wsClient.reportCaptureError(
                        err.message ?: "Failed to start Android screen capture."
                    )
                    promoteForeground("Connected to LUDO AI LIVE", isMediaProjection = false)
                }
                return START_STICKY
            }

            else -> {
                if (captureManager == null) {
                    promoteForeground("Connected to LUDO AI LIVE", isMediaProjection = false)
                }
                return START_STICKY
            }
        }
    }

    private fun stopCaptureAndReset(notificationText: String) {
        captureManager?.stop()
        captureManager = null
        voiceCoach?.stop()
        CompanionRuntime.wsClient.notifySharingStopped()
        promoteForeground(notificationText, isMediaProjection = false)
    }

    override fun onDestroy() {
        runCatching { unregisterReceiver(screenStateReceiver) }
        captureManager?.stop()
        captureManager = null
        voiceCoach?.shutdown()
        voiceCoach = null
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun promoteForeground(contentText: String, isMediaProjection: Boolean) {
        val notification = buildNotification(contentText, showStopAction = isMediaProjection)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val type = if (isMediaProjection) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            }
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                CHANNEL_ID,
                "LUDO AI LIVE Screen Sharing",
                NotificationManager.IMPORTANCE_LOW
            )
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(contentText: String, showStopAction: Boolean): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPendingIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("LUDO AI LIVE")
            .setContentText(contentText)
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setContentIntent(openPendingIntent)
            .setOngoing(true)

        if (showStopAction) {
            val stopIntent = Intent(this, CompanionForegroundService::class.java).apply {
                action = ACTION_STOP_PROJECTION
            }
            val stopPendingIntent = PendingIntent.getService(
                this,
                1,
                stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            builder.addAction(
                android.R.drawable.ic_media_pause,
                "Stop Sharing",
                stopPendingIntent
            )
        }

        return builder.build()
    }
}
