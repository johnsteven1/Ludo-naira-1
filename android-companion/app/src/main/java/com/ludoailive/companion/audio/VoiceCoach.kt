package com.ludoailive.companion.audio

import android.content.Context
import android.speech.tts.TextToSpeech
import java.util.Locale

class VoiceCoach(context: Context) : TextToSpeech.OnInitListener {
    private var tts: TextToSpeech? = TextToSpeech(context.applicationContext, this)
    private var ready = false
    private var lastSpokenKey: String? = null

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            tts?.language = Locale.US
            ready = true
        }
    }

    fun speakIfNew(key: String, text: String, enabled: Boolean) {
        if (!enabled || !ready || text.isBlank()) return
        if (lastSpokenKey == key) return
        lastSpokenKey = key
        tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, key)
    }

    fun stop() {
        tts?.stop()
    }

    fun shutdown() {
        tts?.stop()
        tts?.shutdown()
        tts = null
    }
}
