package com.ludoailive.companion

import com.ludoailive.companion.capture.CaptureMath
import com.ludoailive.companion.network.WebSocketHelpers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CaptureAndSocketTest {

    @Test
    fun computeCaptureSize_scalesDownPreservingEvenDimensions() {
        val (w, h) = CaptureMath.computeCaptureSize(1080, 2400, maxDim = 960)
        assertEquals(0, w % 2)
        assertEquals(0, h % 2)
        assertEquals(960, h)
        assertEquals(432, w)
    }

    @Test
    fun computeCaptureSize_handlesLandscapeLudoNaira() {
        val (w, h) = CaptureMath.computeCaptureSize(2400, 1080, maxDim = 960)
        assertEquals(0, w % 2)
        assertEquals(0, h % 2)
        assertEquals(960, w)
        assertEquals(432, h)
    }

    @Test
    fun computeFrameIntervalMs_clampsValidFpsRange() {
        assertEquals(2000L, CaptureMath.computeFrameIntervalMs(0.5))
        assertEquals(500L, CaptureMath.computeFrameIntervalMs(2.0))
        assertEquals(200L, CaptureMath.computeFrameIntervalMs(10.0))
    }

    @Test
    fun buildWsUrl_convertsHttpAndHttpsCleanly() {
        assertEquals(
            "wss://example.run.app/ws",
            WebSocketHelpers.buildWsUrl("https://example.run.app/")
        )
        assertEquals(
            "ws://10.0.2.2:3000/ws",
            WebSocketHelpers.buildWsUrl("http://10.0.2.2:3000")
        )
    }

    @Test
    fun classifyLatency_bucketsMatchBackendExpectations() {
        assertEquals("excellent", WebSocketHelpers.classifyLatency(45L))
        assertEquals("good", WebSocketHelpers.classifyLatency(120L))
        assertEquals("fair", WebSocketHelpers.classifyLatency(260L))
        assertEquals("poor", WebSocketHelpers.classifyLatency(600L))
        assertTrue(WebSocketHelpers.classifyLatency(80L) == "excellent")
    }
}
