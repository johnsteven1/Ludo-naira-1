package com.ludoailive.companion.ui

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.ludoailive.companion.BuildConfig
import com.ludoailive.companion.network.CompanionRuntime
import com.ludoailive.companion.network.ConnectionStatus
import com.ludoailive.companion.service.CompanionForegroundService
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import org.json.JSONObject

class MainActivity : ComponentActivity() {

    private lateinit var securePrefs: android.content.SharedPreferences
    private lateinit var projectionLauncher: ActivityResultLauncher<Intent>
    private lateinit var notificationPermLauncher: ActivityResultLauncher<String>

    private var webViewRef: WebView? = null
    private var activeServerUrl by mutableStateOf(BuildConfig.DEFAULT_SERVER_URL)
    private var activeToken by mutableStateOf<String?>(null)
    private var pageLoadError by mutableStateOf<String?>(null)
    private var pageLoading by mutableStateOf(true)
    private var pendingProjectionAfterPermission = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val masterKey = MasterKey.Builder(this)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        securePrefs = EncryptedSharedPreferences.create(
            this,
            "ludo_ai_live_secure",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )

        val savedUrl = securePrefs.getString("server_url", null)?.takeIf { it.isNotBlank() }
        activeServerUrl = savedUrl ?: BuildConfig.DEFAULT_SERVER_URL
        activeToken = securePrefs.getString("bearer_token", null)?.takeIf { it.isNotBlank() }

        handleIncomingIntent(intent)

        notificationPermLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { _ ->
            if (pendingProjectionAfterPermission) {
                pendingProjectionAfterPermission = false
                launchMediaProjectionDialog()
            }
        }

        projectionLauncher = registerForActivityResult(
            ActivityResultContracts.StartActivityForResult()
        ) { result ->
            if (result.resultCode == Activity.RESULT_OK && result.data != null) {
                val serviceIntent = Intent(this, CompanionForegroundService::class.java).apply {
                    action = CompanionForegroundService.ACTION_START_PROJECTION
                    putExtra(CompanionForegroundService.EXTRA_RESULT_CODE, result.resultCode)
                    putExtra(CompanionForegroundService.EXTRA_RESULT_DATA, result.data!!)
                }
                ContextCompat.startForegroundService(this, serviceIntent)
                pushNativeStateToWebView()
            } else {
                CompanionRuntime.wsClient.reportCaptureError("Screen-sharing permission was canceled.")
                pushNativeStateToWebView()
            }
        }

        // Observe WS / capture state changes and notify the dashboard WebView bridge immediately
        lifecycleScope.launch {
            combine(
                CompanionRuntime.wsClient.status,
                CompanionRuntime.wsClient.capturing,
                CompanionRuntime.wsClient.aiState,
                CompanionRuntime.wsClient.lastError
            ) { _, _, _, _ ->
                buildNativeStateJson()
            }.collect { stateJson ->
                evaluateBridgeCallback(stateJson)
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = webViewRef
                if (wv != null && wv.canGoBack()) {
                    wv.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        setContent {
            LudoIntegratedHostScreen(
                serverUrl = activeServerUrl,
                pageLoading = pageLoading,
                pageLoadError = pageLoadError,
                onAttachWebView = { wv ->
                    configureWebView(wv)
                    webViewRef = wv
                },
                onRetryLoad = {
                    pageLoadError = null
                    pageLoading = true
                    webViewRef?.loadUrl(activeServerUrl)
                },
                onChangeServerUrl = { newUrl ->
                    val cleaned = newUrl.trim().trimEnd('/')
                    if (cleaned.startsWith("https://") || cleaned.startsWith("http://")) {
                        activeServerUrl = cleaned
                        securePrefs.edit().putString("server_url", cleaned).apply()
                        pageLoadError = null
                        pageLoading = true
                        webViewRef?.loadUrl(cleaned)
                    }
                }
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onDestroy() {
        webViewRef?.let { wv ->
            wv.removeJavascriptInterface("LudoNativeAndroid")
            wv.destroy()
        }
        webViewRef = null
        super.onDestroy()
    }

    private fun handleIncomingIntent(intent: Intent?) {
        val uri: Uri = intent?.data ?: return
        if (uri.scheme == "ludoailive" && uri.host == "share") {
            uri.getQueryParameter("server")?.takeIf { it.isNotBlank() }?.let { server ->
                activeServerUrl = server.trim().trimEnd('/')
                securePrefs.edit().putString("server_url", activeServerUrl).apply()
            }
            uri.getQueryParameter("token")?.takeIf { it.isNotBlank() }?.let { token ->
                setNativeAuthSession(activeServerUrl, token)
            }
            if (uri.getQueryParameter("autostart") == "1" && !activeToken.isNullOrBlank()) {
                requestScreenSharingStart()
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(webView: WebView) {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
            useWideViewPort = true
            loadWithOverviewMode = true
            userAgentString = "$userAgentString LudoAILiveAndroid/${BuildConfig.VERSION_NAME}"
        }

        webView.addJavascriptInterface(NativeAndroidBridge(), "LudoNativeAndroid")
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                pageLoading = true
                pageLoadError = null
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                pageLoading = false
                pushNativeStateToWebView()
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame == true) {
                    pageLoading = false
                    pageLoadError = error?.description?.toString()
                        ?: "Unable to load LUDO AI LIVE dashboard."
                }
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                // Keep all LUDO AI LIVE navigation inside this single integrated app
                return false
            }
        }

        webView.loadUrl(activeServerUrl)
    }

    private fun setNativeAuthSession(serverUrl: String, token: String) {
        val cleanedUrl = serverUrl.trim().trimEnd('/').ifBlank { activeServerUrl }
        val cleanedToken = token.trim()
        if (cleanedToken.isBlank()) return

        activeServerUrl = cleanedUrl
        activeToken = cleanedToken
        securePrefs.edit()
            .putString("server_url", cleanedUrl)
            .putString("bearer_token", cleanedToken)
            .apply()

        val startIntent = Intent(this, CompanionForegroundService::class.java).apply {
            action = CompanionForegroundService.ACTION_START
        }
        ContextCompat.startForegroundService(this, startIntent)
        CompanionRuntime.wsClient.connect(cleanedUrl, cleanedToken)
    }

    private fun clearNativeAuthSession() {
        activeToken = null
        securePrefs.edit().remove("bearer_token").apply()

        val stopIntent = Intent(this, CompanionForegroundService::class.java).apply {
            action = CompanionForegroundService.ACTION_STOP
        }
        startService(stopIntent)
        CompanionRuntime.wsClient.disconnect()
    }

    private fun requestScreenSharingStart() {
        val url = activeServerUrl
        val token = activeToken
        if (token.isNullOrBlank()) {
            CompanionRuntime.wsClient.reportCaptureError("Please sign in before starting screen sharing.")
            pushNativeStateToWebView()
            return
        }

        CompanionRuntime.wsClient.clearError()
        val startIntent = Intent(this, CompanionForegroundService::class.java).apply {
            action = CompanionForegroundService.ACTION_START
        }
        ContextCompat.startForegroundService(this, startIntent)
        CompanionRuntime.wsClient.connect(url, token)

        // Ensure Android 13+ notification permission is requested so foreground service notification is visible
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                pendingProjectionAfterPermission = true
                notificationPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
        }

        launchMediaProjectionDialog()
    }

    private fun launchMediaProjectionDialog() {
        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projectionLauncher.launch(mgr.createScreenCaptureIntent())
    }

    private fun stopNativeScreenSharing() {
        val stopProjectionIntent = Intent(this, CompanionForegroundService::class.java).apply {
            action = CompanionForegroundService.ACTION_STOP_PROJECTION
        }
        startService(stopProjectionIntent)
        pushNativeStateToWebView()
    }

    private fun buildNativeStateJson(): String {
        val ws = CompanionRuntime.wsClient
        val ai = ws.aiState.value
        return JSONObject().apply {
            put("available", true)
            put("platform", "android")
            put("appVersion", BuildConfig.VERSION_NAME)
            put("sdkInt", Build.VERSION.SDK_INT)
            put("wsConnected", ws.status.value == ConnectionStatus.CONNECTED)
            put("wsStatus", ws.status.value.name)
            put("capturing", ws.capturing.value)
            put("screenSharingVerified", ai.screenSharingVerified)
            put("lastError", ws.lastError.value ?: JSONObject.NULL)
        }.toString()
    }

    private fun pushNativeStateToWebView() {
        evaluateBridgeCallback(buildNativeStateJson())
    }

    private fun evaluateBridgeCallback(stateJson: String) {
        val wv = webViewRef ?: return
        wv.post {
            wv.evaluateJavascript(
                "window.__onLudoNativeState && window.__onLudoNativeState($stateJson);",
                null
            )
        }
    }

    inner class NativeAndroidBridge {
        @JavascriptInterface
        fun isAvailable(): Boolean = true

        @JavascriptInterface
        fun getPlatform(): String = "android"

        @JavascriptInterface
        fun getAppVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun getAndroidSdk(): Int = Build.VERSION.SDK_INT

        @JavascriptInterface
        fun getNativeStateJson(): String = buildNativeStateJson()

        @JavascriptInterface
        fun setAuthSession(serverUrl: String, token: String) {
            runOnUiThread {
                setNativeAuthSession(serverUrl, token)
            }
        }

        @JavascriptInterface
        fun clearAuthSession() {
            runOnUiThread {
                clearNativeAuthSession()
            }
        }

        @JavascriptInterface
        fun startScreenSharing(serverUrl: String, token: String) {
            runOnUiThread {
                if (token.isNotBlank()) {
                    setNativeAuthSession(serverUrl, token)
                }
                requestScreenSharingStart()
            }
        }

        @JavascriptInterface
        fun stopScreenSharing() {
            runOnUiThread {
                stopNativeScreenSharing()
            }
        }

        @JavascriptInterface
        fun setVoiceEnabled(enabled: Boolean) {
            runOnUiThread {
                val intent = Intent(this@MainActivity, CompanionForegroundService::class.java).apply {
                    action = CompanionForegroundService.ACTION_SET_VOICE
                    putExtra(CompanionForegroundService.EXTRA_VOICE_ENABLED, enabled)
                }
                startService(intent)
            }
        }
    }
}

@Composable
private fun LudoIntegratedHostScreen(
    serverUrl: String,
    pageLoading: Boolean,
    pageLoadError: String?,
    onAttachWebView: (WebView) -> Unit,
    onRetryLoad: () -> Unit,
    onChangeServerUrl: (String) -> Unit
) {
    val bgObsidian = Color(0xFF070A0F)
    val surfaceGlass = Color(0xFF101620)
    val accentEmerald = Color(0xFF10B981)
    var editedUrl by remember(serverUrl) { mutableStateOf(serverUrl) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(bgObsidian)
            .systemBarsPadding()
    ) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                WebView(ctx).apply {
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                    setBackgroundColor(android.graphics.Color.parseColor("#070A0F"))
                    onAttachWebView(this)
                }
            }
        )

        if (pageLoading && pageLoadError == null) {
            LinearProgressIndicator(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(3.dp)
                    .align(Alignment.TopCenter),
                color = accentEmerald,
                trackColor = Color(0xFF1E293B)
            )
        }

        if (pageLoadError != null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(bgObsidian)
                    .padding(24.dp),
                contentAlignment = Alignment.Center
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(surfaceGlass, RoundedCornerShape(24.dp))
                        .border(1.dp, Color(0x14FFFFFF), RoundedCornerShape(24.dp))
                        .padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    Text(
                        text = "LUDO AI LIVE",
                        color = accentEmerald,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = "Unable to connect",
                        color = Color.White,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = pageLoadError,
                        color = Color(0xFFCBD5E1),
                        fontSize = 13.sp,
                        textAlign = TextAlign.Center
                    )
                    OutlinedTextField(
                        value = editedUrl,
                        onValueChange = { editedUrl = it },
                        label = { Text("Server URL") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Button(
                        onClick = {
                            if (editedUrl.trim() != serverUrl) {
                                onChangeServerUrl(editedUrl)
                            } else {
                                onRetryLoad()
                            }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = accentEmerald),
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                    ) {
                        Text(
                            text = "RETRY CONNECTION",
                            color = Color(0xFF03120B),
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            }
        }
    }
}
