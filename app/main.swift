// Safari Sidekick: a small Mac app that hosts the safari-mcp chat page in its own window.
// It starts the bundled engine (Node) and shows the page it serves. Setup happens in the page.
import AppKit
import SafariServices
import Security
import WebKit

let bundleID = Bundle.main.bundleIdentifier ?? "com.philipglenn.safarisidekick"
let environment = ProcessInfo.processInfo.environment
// Used by the build's own checks: the window stays behind other apps and never takes focus.
let testMode = environment["SIDEKICK_TEST"] == "1"
// Started by the Safari panel: run the chat server without showing this window.
let startHidden = CommandLine.arguments.contains("--background")
let appGroup = Bundle.main.object(forInfoDictionaryKey: "SidekickAppGroup") as? String ?? ""

// Where the Safari extension finds this app's chat server (shared with it through the app group).
enum ServerFile {
    static var url: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?.appendingPathComponent("server.json")
    }
    static func write(_ chat: URL) {
        guard let file = url, let port = chat.port,
              let token = URLComponents(url: chat, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "t" })?.value,
              let data = try? JSONSerialization.data(withJSONObject: ["port": port, "token": token]) else { return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: file.path, contents: data, attributes: [.posixPermissions: 0o600])
    }
    static func remove() { if let file = url { try? FileManager.default.removeItem(at: file) } }
}

enum Keychain {
    static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: bundleID, kSecAttrAccount as String: account]
    }
    static func get(_ account: String) -> String? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    @discardableResult static func set(_ account: String, _ value: String) -> Bool {
        SecItemDelete(query(account) as CFDictionary)
        var q = query(account)
        q[kSecValueData as String] = Data(value.utf8)
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }
    @discardableResult static func delete(_ account: String) -> Bool {
        let s = SecItemDelete(query(account) as CFDictionary)
        return s == errSecSuccess || s == errSecItemNotFound
    }
}

let keyAccount = "anthropic-api-key"

final class Engine {
    private var process: Process?
    private var stdinPipe: Pipe?
    private var buffer = Data()
    private var stopping = false
    private var restarts = 0
    var onURL: ((URL) -> Void)?
    var onFailure: ((String) -> Void)?

    func start() {
        stopping = false
        guard let res = Bundle.main.resourceURL else { return }
        let node = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/node")
        let script = res.appendingPathComponent("engine/bin/safari-mcp.js")
        let p = Process()
        p.executableURL = node
        p.arguments = [script.path, "chat", "--no-open", "--app"]
        p.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        var env = environment
        // Show the Safari window when it opens, then hand focus back to this app.
        if !testMode { env["SAFARI_MCP_SHOW_FOR"] = bundleID }
        env["SAFARI_MCP_HOST_APP"] = "Safari Sidekick"
        if let key = Keychain.get(keyAccount), !key.isEmpty { env["ANTHROPIC_API_KEY"] = key }
        p.environment = env
        let out = Pipe(), input = Pipe()
        p.standardOutput = out
        p.standardInput = input
        stdinPipe = input
        buffer = Data()
        out.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            guard !d.isEmpty else { h.readabilityHandler = nil; return }
            DispatchQueue.main.async { self?.read(d) }
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async { self?.ended(proc) }
        }
        do {
            try p.run()
            process = p
        } catch {
            onFailure?("The app could not start its helper: \(error.localizedDescription)")
        }
    }

    private func read(_ d: Data) {
        buffer.append(d)
        while let nl = buffer.firstIndex(of: 10) {
            let line = String(data: buffer.subdata(in: buffer.startIndex..<nl), encoding: .utf8) ?? ""
            buffer.removeSubrange(buffer.startIndex...nl)
            let mark = "Chat is running at "
            if line.hasPrefix(mark), let url = URL(string: String(line.dropFirst(mark.count))) {
                restarts = 0
                onURL?(url)
            }
        }
    }

    private func ended(_ proc: Process) {
        guard proc === process else { return }
        process = nil
        if stopping { return }
        restarts += 1
        if restarts > 3 { onFailure?("The app's helper keeps stopping. Quit and open the app again."); return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.start() }
    }

    func stop() {
        stopping = true
        // Closing stdin tells the engine to shut down; terminate() covers a stuck one.
        try? stdinPipe?.fileHandleForWriting.close()
        process?.terminate()
        process = nil
    }

    func restart() {
        stop()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.start() }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, NSMenuItemValidation {
    var window: NSWindow!
    var web: WKWebView!
    let engine = Engine()
    var chatURL: URL?

    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 860)
        // The engine places the Safari window to the right of this width, so keep the two in step.
        let width = min(440, (screen.width * 0.34).rounded())
        let frame = NSRect(x: screen.minX, y: screen.minY, width: width, height: screen.height)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "Safari Sidekick"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.minSize = NSSize(width: 320, height: 420)
        window.isReleasedWhenClosed = false
        window.backgroundColor = NSColor(name: nil) { a in
            a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                ? NSColor(srgbRed: 0x26 / 255, green: 0x26 / 255, blue: 0x24 / 255, alpha: 1)
                : NSColor(srgbRed: 0xfa / 255, green: 0xf9 / 255, blue: 0xf5 / 255, alpha: 1)
        }

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "app")
        config.websiteDataStore = .nonPersistent()
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.translatesAutoresizingMaskIntoConstraints = false
        let content = NSView()
        content.addSubview(web)
        window.contentView = content
        // Leave the title bar strip free so the window buttons do not sit on the page's header.
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: content.topAnchor, constant: 28),
            web.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: content.trailingAnchor)
        ])
        window.setFrame(frame, display: true)

        engine.onURL = { [weak self] url in
            self?.chatURL = url
            self?.web.load(URLRequest(url: url))
            if !testMode { ServerFile.write(url) }
            if testMode, let path = environment["SIDEKICK_URL_FILE"] { try? url.absoluteString.write(toFile: path, atomically: true, encoding: .utf8) }
        }
        engine.onFailure = { [weak self] text in self?.fail(text) }
        engine.start()

        if testMode || startHidden {
            if testMode { window.orderBack(nil) }
        } else {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // The toolbar button opens the app again while it runs. Bring the window back if it was minimized.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        return true
    }

    // Opens Safari's settings at this app's extension, where the toolbar button is switched on.
    @objc func showExtension(_ sender: Any?) {
        SFSafariApplication.showPreferencesForExtension(withIdentifier: bundleID + ".extension") { [weak self] error in
            guard let error else { return }
            DispatchQueue.main.async { self?.fail("Safari could not show the extension: \(error.localizedDescription)") }
        }
    }
    func applicationWillTerminate(_ note: Notification) {
        if !testMode { ServerFile.remove() }
        engine.stop()
    }

    func fail(_ text: String) {
        if testMode { FileHandle.standardError.write(Data((text + "\n").utf8)); return }
        let a = NSAlert()
        a.messageText = "Safari Sidekick ran into a problem"
        a.informativeText = text
        a.runModal()
    }

    // The page asks the app to keep an API key. It goes to the keychain, and the engine restarts with it.
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let url = message.frameInfo.request.url, url.host == "127.0.0.1", url.port == chatURL?.port,
              let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        if type == "setKey", let key = body["key"] as? String {
            let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, trimmed.count < 500 else { return }
            if Keychain.set(keyAccount, trimmed) { engine.restart() } else { fail("The key could not be saved in your keychain.") }
        }
    }

    // Only the local chat page loads here. Every other link opens in the default browser.
    // Test runs only (SIDEKICK_TEST=1): run a script in the page after it loads, to drive the UI.
    func webView(_ w: WKWebView, didFinish navigation: WKNavigation!) {
        guard testMode, let js = environment["SIDEKICK_TEST_JS"], !js.isEmpty else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { w.evaluateJavaScript(js, completionHandler: nil) }
    }

    func webView(_ w: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if url.host == "127.0.0.1" && url.port == chatURL?.port { return decisionHandler(.allow) }
        if url.scheme == "http" || url.scheme == "https" { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, url.scheme == "http" || url.scheme == "https" { NSWorkspace.shared.open(url) }
        return nil
    }

    // Screenshots need Screen Recording permission. Asking adds the app to the list in System Settings.
    @objc func allowScreenshots(_ sender: Any?) {
        if CGPreflightScreenCaptureAccess() {
            let a = NSAlert()
            a.messageText = "Screenshots are already allowed"
            a.informativeText = "Safari Sidekick has Screen Recording permission."
            a.runModal()
            return
        }
        CGRequestScreenCaptureAccess()
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!)
    }

    @objc func reportProblem(_ sender: Any?) {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let os = ProcessInfo.processInfo.operatingSystemVersionString
        var c = URLComponents(string: "https://github.com/philipvox/safari-mcp/issues/new")!
        c.queryItems = [
            URLQueryItem(name: "template", value: "bug_report.md"),
            URLQueryItem(name: "body", value: "**What happened**\n\n\n**What you expected**\n\n\n**Steps**\n1. \n\n---\nSafari Sidekick \(version), macOS \(os)\n")
        ]
        if let url = c.url { NSWorkspace.shared.open(url) }
    }

    @objc func removeKey(_ sender: Any?) {
        let a = NSAlert()
        a.messageText = "Remove the saved API key?"
        a.informativeText = "The chat goes back to your Claude sign-in. The key itself stays valid until you delete it in the Anthropic Console."
        a.addButton(withTitle: "Remove")
        a.addButton(withTitle: "Cancel")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        Keychain.delete(keyAccount)
        engine.restart()
    }
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(removeKey(_:)) { return Keychain.get(keyAccount) != nil }
        return true
    }

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(), app = NSMenu()
        app.addItem(withTitle: "About Safari Sidekick", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        let ext = NSMenuItem(title: "Add Toolbar Button to Safari…", action: #selector(showExtension(_:)), keyEquivalent: "")
        ext.target = self
        app.addItem(ext)
        let shots = NSMenuItem(title: "Allow Screenshots…", action: #selector(allowScreenshots(_:)), keyEquivalent: "")
        shots.target = self
        app.addItem(shots)
        let report = NSMenuItem(title: "Report a Problem…", action: #selector(reportProblem(_:)), keyEquivalent: "")
        report.target = self
        app.addItem(report)
        let remove = NSMenuItem(title: "Remove API Key…", action: #selector(removeKey(_:)), keyEquivalent: "")
        remove.target = self
        app.addItem(remove)
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Safari Sidekick", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Safari Sidekick", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = app
        main.addItem(appItem)

        let editItem = NSMenuItem(), edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        main.addItem(editItem)

        let winItem = NSMenuItem(), win = NSMenu(title: "Window")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        winItem.submenu = win
        main.addItem(winItem)
        NSApp.mainMenu = main
        NSApp.windowsMenu = win
    }
}

if CommandLine.arguments.contains("--selftest") {
    // Checks keychain storage with a throwaway value, without opening a window.
    let ok = Keychain.set("selftest", "value-123") && Keychain.get("selftest") == "value-123" && Keychain.delete("selftest") && Keychain.get("selftest") == nil
    print(ok ? "keychain ok" : "keychain FAILED")
    exit(ok ? 0 : 1)
}

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
