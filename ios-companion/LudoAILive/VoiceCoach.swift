import AVFoundation
import Foundation

final class VoiceCoach {
    private let synthesizer = AVSpeechSynthesizer()
    private var lastSpokenKey: String?

    init() {
        try? AVAudioSession.sharedInstance().setCategory(
            .playback,
            mode: .spokenAudio,
            options: [.mixWithOthers, .duckOthers]
        )
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    func speakIfNew(key: String, text: String, enabled: Bool) {
        guard enabled, !text.isEmpty, lastSpokenKey != key else { return }
        lastSpokenKey = key
        if synthesizer.isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
        }
        let utterance = AVSpeechUtterance(string: text)
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate
        utterance.voice = AVSpeechSynthesisVoice(language: "en-US")
        synthesizer.speak(utterance)
    }

    func stop() {
        synthesizer.stopSpeaking(at: .immediate)
    }
}
