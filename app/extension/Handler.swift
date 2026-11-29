// The Safari extension's native half. It opens the app, and relays the panel's requests to the
// app's local chat server, which Safari does not let web content reach directly.
import AppKit
import SafariServices

private let appURL = Bundle.main.bundleURL
    .deletingLastPathComponent()  // PlugIns
    .deletingLastPathComponent()  // Contents
    .deletingLastPathComponent()  // Safari Sidekick.app
private let group = Bundle.main.object(forInfoDictionaryKey: "SidekickAppGroup") as? String ?? ""

@objc(SafariWebExtensionHandler)
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey] as? [String: Any] ?? [:]
        let reply: ([String: Any]) -> Void = { body in
            let out = NSExtensionItem()
            out.userInfo = [SFExtensionMessageKey: body]
            context.completeRequest(returningItems: [out], completionHandler: nil)
        }
        switch message["action"] as? String {
        case "api":
            Relay.request(message, reply: reply)
        default:
            open(activate: true) { error in reply(["ok": error == nil, "error": error?.localizedDescription ?? ""]) }
        }
    }
}

func open(activate: Bool, done: @escaping (Error?) -> Void) {
    let config = NSWorkspace.OpenConfiguration()
    config.activates = activate
    config.addsToRecentItems = false
    // Started for the panel: run without showing the app's own window.
    if !activate { config.arguments = ["--background"] }
    NSWorkspace.shared.openApplication(at: appURL, configuration: config) { _, error in done(error) }
}

enum Relay {
    struct Server { let port: Int; let token: String }

    // The app writes its server's port and token here when it starts.
    static func server() -> Server? {
        guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
              let data = try? Data(contentsOf: dir.appendingPathComponent("server.json")),
              let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let port = j["port"] as? Int, let token = j["token"] as? String else { return nil }
        return Server(port: port, token: token)
    }

    static func alive(_ s: Server, _ done: @escaping (Bool) -> Void) {
        var r = URLRequest(url: URL(string: "http://127.0.0.1:\(s.port)/ui.js")!)
        r.timeoutInterval = 2
        URLSession.shared.dataTask(with: r) { _, resp, _ in done((resp as? HTTPURLResponse)?.statusCode == 200) }.resume()
    }

    // Finds the running app, or (when launch is true) starts it in the background and waits up to
    // 20 seconds. Background polling passes launch: false, so quitting the app keeps it quit.
    static func withServer(launch: Bool, _ done: @escaping (Server?) -> Void) {
        if let s = server() {
            alive(s) { ok in ok ? done(s) : (launch ? start(done) : done(nil)) }
        } else if launch {
            start(done)
        } else {
            done(nil)
        }
    }

    static func start(_ done: @escaping (Server?) -> Void) {
        open(activate: false) { _ in
            var tries = 0
            func wait() {
                tries += 1
                if let s = server() {
                    alive(s) { ok in
                        if ok { done(s) } else if tries < 40 { DispatchQueue.global().asyncAfter(deadline: .now() + 0.5, execute: wait) } else { done(nil) }
                    }
                } else if tries < 40 {
                    DispatchQueue.global().asyncAfter(deadline: .now() + 0.5, execute: wait)
                } else {
                    done(nil)
                }
            }
            wait()
        }
    }

    static func request(_ m: [String: Any], reply: @escaping ([String: Any]) -> Void) {
        guard let path = m["path"] as? String, path.hasPrefix("/api/") else { return reply(["error": "Bad request."]) }
        let method = (m["method"] as? String) == "POST" ? "POST" : "GET"
        let launch = m["launch"] as? Bool ?? true
        withServer(launch: launch) { s in
            guard let s, let url = URL(string: "http://127.0.0.1:\(s.port)\(path)") else {
                return reply(launch
                    ? ["error": "Safari Sidekick did not start. Open it from your Applications folder.", "code": "NOT_RUNNING"]
                    : ["error": "Safari Sidekick is not running.", "code": "NOT_RUNNING"])
            }
            var r = URLRequest(url: url)
            r.httpMethod = method
            r.timeoutInterval = 60
            r.setValue(s.token, forHTTPHeaderField: "x-chat-token")
            r.setValue("application/json", forHTTPHeaderField: "content-type")
            if method == "POST" {
                let body = m["body"] ?? [String: Any]()
                r.httpBody = (try? JSONSerialization.data(withJSONObject: body)) ?? Data("{}".utf8)
            }
            URLSession.shared.dataTask(with: r) { data, resp, error in
                if let error { return reply(["error": error.localizedDescription]) }
                reply(["status": (resp as? HTTPURLResponse)?.statusCode ?? 0, "body": String(data: data ?? Data(), encoding: .utf8) ?? ""])
            }.resume()
        }
    }
}
