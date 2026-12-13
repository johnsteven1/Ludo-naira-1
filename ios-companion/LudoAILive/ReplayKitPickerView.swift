import Foundation
import ReplayKit
import SwiftUI
import UIKit

struct ReplayKitPickerView: UIViewRepresentable {
    var onPickerCreated: ((RPSystemBroadcastPickerView) -> Void)?

    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 320, height: 56))
        picker.preferredExtension = SharedConfig.broadcastExtensionBundleId
        picker.showsMicrophoneButton = false
        for subview in picker.subviews {
            if let button = subview as? UIButton {
                button.setImage(nil, for: .normal)
                button.setTitle("", for: .normal)
            }
        }
        DispatchQueue.main.async {
            onPickerCreated?(picker)
        }
        return picker
    }

    func updateUIView(_ uiView: RPSystemBroadcastPickerView, context: Context) {
        uiView.preferredExtension = SharedConfig.broadcastExtensionBundleId
    }

    static func triggerSystemPicker(_ picker: RPSystemBroadcastPickerView?) -> Bool {
        guard let picker else { return false }
        for subview in picker.subviews {
            if let button = subview as? UIButton {
                button.sendActions(for: .touchUpInside)
                return true
            }
        }
        return false
    }
}
