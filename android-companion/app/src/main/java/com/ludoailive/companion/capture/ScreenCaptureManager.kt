package com.ludoailive.companion.capture

import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.DisplayMetrics
import android.view.Display
import android.view.WindowManager
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.roundToInt

object CaptureMath {
    fun computeCaptureSize(rawWidth: Int, rawHeight: Int, maxDim: Int = 960): Pair<Int, Int> {
        val safeW = rawWidth.coerceAtLeast(320)
        val safeH = rawHeight.coerceAtLeast(320)
        val longest = max(safeW, safeH).toDouble()
        val scale = minOf(1.0, maxDim.toDouble() / longest)
        val targetW = ((safeW * scale).roundToInt()).coerceAtLeast(320)
        val targetH = ((safeH * scale).roundToInt()).coerceAtLeast(320)
        // Ensure even dimensions for hardware encoders / VirtualDisplay surfaces
        return Pair(targetW and 1.inv(), targetH and 1.inv())
    }

    fun computeFrameIntervalMs(targetFps: Double): Long {
        val clamped = targetFps.coerceIn(0.5, 5.0)
        return (1000.0 / clamped).roundToInt().toLong().coerceAtLeast(200L)
    }
}

class ScreenCaptureManager(
    private val context: Context,
    private val mediaProjection: MediaProjection,
    private val getTargetFps: () -> Double,
    private val getJpegQuality: () -> Int,
    private val onJpegFrame: (jpegBytes: ByteArray, width: Int, height: Int, capturedAt: Long) -> Unit,
    private val onStopped: (reason: String?) -> Unit
) {
    private val running = AtomicBoolean(false)
    private val paused = AtomicBoolean(false)
    private val displayLock = Any()

    private var handlerThread: HandlerThread? = null
    private var handler: Handler? = null
    private var imageReader: ImageReader? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var displayManager: DisplayManager? = null
    private var displayListener: DisplayManager.DisplayListener? = null

    private var captureWidth = 720
    private var captureHeight = 1280
    private var densityDpi = DisplayMetrics.DENSITY_HIGH
    private var lastFrameSentAt = 0L
    private var lastFrameHash: String? = null

    fun setPaused(isPaused: Boolean) {
        paused.set(isPaused)
    }

    fun start(): Pair<Int, Int> {
        if (!running.compareAndSet(false, true)) return Pair(captureWidth, captureHeight)

        val (rawW, rawH, dpi) = readCurrentDisplayMetrics()
        val (targetW, targetH) = CaptureMath.computeCaptureSize(rawW, rawH)
        captureWidth = targetW
        captureHeight = targetH
        densityDpi = dpi

        val thread = HandlerThread("LudoScreenCapture").apply { start() }
        handlerThread = thread
        val threadHandler = Handler(thread.looper)
        handler = threadHandler

        mediaProjection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                if (running.get()) {
                    stopInternal(invokeStopProjection = false)
                    onStopped("Android ended screen sharing permission or system capture stopped.")
                }
            }

            override fun onCapturedContentResize(width: Int, height: Int) {
                if (!running.get() || width <= 0 || height <= 0) return
                val (nextW, nextH) = CaptureMath.computeCaptureSize(width, height)
                reconfigureVirtualDisplay(nextW, nextH, densityDpi)
            }

            override fun onCapturedContentVisibilityChanged(isVisible: Boolean) {
                paused.set(!isVisible)
            }
        }, threadHandler)

        val dm = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
        displayManager = dm
        val listener = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) {}
            override fun onDisplayRemoved(displayId: Int) {}
            override fun onDisplayChanged(displayId: Int) {
                if (!running.get() || displayId != Display.DEFAULT_DISPLAY) return
                val (newRawW, newRawH, newDpi) = readCurrentDisplayMetrics()
                val (nextW, nextH) = CaptureMath.computeCaptureSize(newRawW, newRawH)
                reconfigureVirtualDisplay(nextW, nextH, newDpi)
            }
        }
        displayListener = listener
        dm.registerDisplayListener(listener, threadHandler)

        synchronized(displayLock) {
            val reader = createImageReader(captureWidth, captureHeight, threadHandler)
            imageReader = reader
            virtualDisplay = mediaProjection.createVirtualDisplay(
                "LUDO_AI_LIVE_CAPTURE",
                captureWidth,
                captureHeight,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.surface,
                null,
                threadHandler
            )
        }

        return Pair(captureWidth, captureHeight)
    }

    fun stop() {
        stopInternal(invokeStopProjection = true)
    }

    private fun stopInternal(invokeStopProjection: Boolean) {
        if (!running.compareAndSet(true, false)) return

        displayListener?.let { listener ->
            runCatching { displayManager?.unregisterDisplayListener(listener) }
        }
        displayListener = null
        displayManager = null

        synchronized(displayLock) {
            runCatching { virtualDisplay?.release() }
            virtualDisplay = null
            runCatching { imageReader?.setOnImageAvailableListener(null, null) }
            runCatching { imageReader?.close() }
            imageReader = null
        }

        if (invokeStopProjection) {
            runCatching { mediaProjection.stop() }
        }

        runCatching { handlerThread?.quitSafely() }
        handlerThread = null
        handler = null
        lastFrameHash = null
        lastFrameSentAt = 0L
    }

    private fun reconfigureVirtualDisplay(nextW: Int, nextH: Int, nextDpi: Int) {
        val threadHandler = handler ?: return
        synchronized(displayLock) {
            if (!running.get()) return
            if (nextW == captureWidth && nextH == captureHeight && nextDpi == densityDpi) return
            captureWidth = nextW
            captureHeight = nextH
            densityDpi = nextDpi

            val oldReader = imageReader
            val newReader = createImageReader(nextW, nextH, threadHandler)
            imageReader = newReader
            virtualDisplay?.resize(nextW, nextH, nextDpi)
            virtualDisplay?.surface = newReader.surface
            runCatching {
                oldReader?.setOnImageAvailableListener(null, null)
                oldReader?.close()
            }
            lastFrameHash = null
        }
    }

    private fun createImageReader(width: Int, height: Int, threadHandler: Handler): ImageReader {
        val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        reader.setOnImageAvailableListener({ r ->
            if (!running.get() || paused.get()) return@setOnImageAvailableListener
            var image: Image? = null
            try {
                image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                val now = System.currentTimeMillis()
                val minIntervalMs = CaptureMath.computeFrameIntervalMs(getTargetFps())
                if (now - lastFrameSentAt < minIntervalMs) {
                    return@setOnImageAvailableListener
                }

                val bitmap = extractBitmapSafely(image, width, height) ?: return@setOnImageAvailableListener
                val baos = ByteArrayOutputStream(64 * 1024)
                val quality = getJpegQuality().coerceIn(30, 95)
                bitmap.compress(Bitmap.CompressFormat.JPEG, quality, baos)
                bitmap.recycle()

                val jpegBytes = baos.toByteArray()
                val hash = sha256Hex(jpegBytes)
                val keepaliveDue = now - lastFrameSentAt >= 4000L
                if (hash == lastFrameHash && !keepaliveDue) {
                    return@setOnImageAvailableListener
                }

                lastFrameHash = hash
                lastFrameSentAt = now
                onJpegFrame(jpegBytes, width, height, now)
            } catch (_: Throwable) {
                // Ignore transient surface reallocation errors during rotation or app switch
            } finally {
                image?.close()
            }
        }, threadHandler)
        return reader
    }

    private fun extractBitmapSafely(image: Image, width: Int, height: Int): Bitmap? {
        val plane = image.planes.firstOrNull() ?: return null
        val buffer = plane.buffer ?: return null
        val pixelStride = plane.pixelStride
        val rowStride = plane.rowStride
        if (pixelStride <= 0 || rowStride <= 0) return null

        val rowBytes = width * pixelStride
        val rowPadding = rowStride - rowBytes

        // Fast path when buffer has zero row stride padding
        if (rowPadding == 0 && buffer.remaining() >= rowBytes * height) {
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            buffer.rewind()
            bitmap.copyPixelsFromBuffer(buffer)
            return bitmap
        }

        // Safe row-by-row copy avoids BufferUnderflowException on devices whose final row excludes trailing padding
        val packed = ByteArray(rowBytes * height)
        val src = buffer.duplicate()
        src.rewind()
        for (y in 0 until height) {
            val rowOffset = y * rowStride
            if (rowOffset + rowBytes > src.limit()) break
            src.position(rowOffset)
            src.get(packed, y * rowBytes, rowBytes)
        }
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(packed))
        return bitmap
    }

    private fun readCurrentDisplayMetrics(): Triple<Int, Int, Int> {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.currentWindowMetrics.bounds
            val dpi = context.resources.displayMetrics.densityDpi
            return Triple(bounds.width().coerceAtLeast(320), bounds.height().coerceAtLeast(320), dpi)
        }
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(metrics)
        return Triple(metrics.widthPixels.coerceAtLeast(320), metrics.heightPixels.coerceAtLeast(320), metrics.densityDpi)
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }
}
