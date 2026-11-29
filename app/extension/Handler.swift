// The Safari extension's native half. Safari hands it messages from background.js; it opens the
// app that contains it (Safari Sidekick), or brings it forward if it is already running.
import AppKit
import SafariServices

@objc(SafariWebExtensionHandler)
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        // This extension lives at Safari Sidekick.app/Contents/PlugIns/<name>.appex.
        let app = Bundle.main.bundleURL
            .deletingLastPathComponent()  // PlugIns
            .deletingLastPathComponent()  // Contents
            .deletingLastPathComponent()  // Safari Sidekick.app
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        NSWorkspace.shared.openApplication(at: app, configuration: config) { _, error in
            let reply = NSExtensionItem()
            reply.userInfo = [SFExtensionMessageKey: ["ok": error == nil, "error": error?.localizedDescription ?? ""]]
            context.completeRequest(returningItems: [reply], completionHandler: nil)
        }
    }
}
