import SwiftUI
import UIKit
import WebKit

/// The whole interface is a web page bundled with the app. Bridge gives it what a page can't do alone.
struct WebScreen: UIViewRepresentable {
    func makeCoordinator() -> Bridge { Bridge() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(BundleFiles(), forURLScheme: "app")
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "app")
        let view = EdgeAwareWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = UIColor(red: 0.953, green: 0.980, blue: 0.784, alpha: 1)
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.navigationDelegate = context.coordinator
        context.coordinator.attach(view)
        view.load(URLRequest(url: URL(string: "app://web/index.html")!))
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

/// Tells the page how much room the notch and home bar need, so nothing sits under them.
final class EdgeAwareWebView: WKWebView {
    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        sendEdges()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        sendEdges()
    }

    func sendEdges() {
        guard let edges = window?.safeAreaInsets else { return }
        evaluateJavaScript("document.documentElement.style.setProperty('--top','\(edges.top)px');"
            + "document.documentElement.style.setProperty('--bottom','\(edges.bottom)px')")
    }
}

/// Serves the files in the app's Web folder.
final class BundleFiles: NSObject, WKURLSchemeHandler {
    private let types = ["html": "text/html", "js": "text/javascript", "css": "text/css",
                         "json": "application/json", "woff2": "font/woff2"]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url,
              let root = Bundle.main.resourceURL?.appendingPathComponent("Web", isDirectory: true).standardizedFileURL
        else { return task.didFailWithError(URLError(.badURL)) }
        let file = root.appendingPathComponent(url.path).standardizedFileURL
        guard file.path.hasPrefix(root.path), let data = try? Data(contentsOf: file) else {
            return task.didFailWithError(URLError(.fileDoesNotExist))
        }
        let type = types[file.pathExtension] ?? "application/octet-stream"
        let headers = ["Content-Type": type + "; charset=utf-8", "Content-Length": String(data.count)]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class Bridge: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    private let ride = RideEngine()
    private let backup = Backup()
    private let tap = UIImpactFeedbackGenerator(style: .soft)
    private weak var page: EdgeAwareWebView?
    private let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]

    func attach(_ view: EdgeAwareWebView) {
        page = view
        let send: ([String: Any]) -> Void = { [weak view] message in
            guard let data = try? JSONSerialization.data(withJSONObject: message),
                  let json = String(data: data, encoding: .utf8) else { return }
            view?.evaluateJavaScript("window.fromApp && fromApp(\(json))")
        }
        ride.send = send
        ride.sensors.changed = send
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { page?.sendEdges() }

    /// iOS can drop the page while the phone is locked. The ride carries on, and the page picks it up again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    /// The web view only ever shows the bundled page. Map credits open in Safari.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        decisionHandler(url?.scheme == "app" ? .allow : .cancel)
        if let url, url.scheme == "https", action.navigationType == .linkActivated { UIApplication.shared.open(url) }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.securityOrigin.protocol == "app",
              let body = message.body as? [String: Any], let type = body["type"] as? String
        else { return replyHandler(nil, "Bad message") }
        let finish: (String?) -> Void = { problem in replyHandler(problem == nil ? true : nil, problem) }

        switch type {
        case "load":
            guard let file = file(body) else { return replyHandler(nil, "Bad name") }
            replyHandler((try? String(contentsOf: file, encoding: .utf8)) ?? "", nil)
        case "save":
            guard let file = file(body) else { return replyHandler(nil, "Bad name") }
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try Data((body["data"] as? String ?? "").utf8)
                    .write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                finish(nil)
            } catch {
                finish(error.localizedDescription)
            }
        case "seed":
            // Starting routes and landmarks, added to the app file on its way to the phone. Never in the public code.
            let file = Bundle.main.resourceURL?.appendingPathComponent("Web/private.json")
            replyHandler(file.flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? "", nil)
        case "delete":
            guard let file = file(body) else { return replyHandler(nil, "Bad name") }
            try? FileManager.default.removeItem(at: file)
            finish(nil)
        case "api": api(body, replyHandler)
        case "share": share(body, replyHandler)
        case "watch": ride.watch(ask: body["ask"] as? Bool ?? false, finish)
        case "rideStart": ride.start(route: body["route"] as? String, extra: body["extra"] as? String, finish)
        case "rideChange": finish(ride.change(body["data"] as? String ?? "") ? nil : "Start a ride first.")
        case "tap":
            tap.impactOccurred(intensity: 0.7)
            finish(nil)
        case "copy":
            UIPasteboard.general.string = body["text"] as? String ?? ""
            finish(nil)
        case "sensors":
            let id = body["id"] as? String ?? ""
            switch body["do"] as? String {
            case "scan": ride.sensors.scan(true)
            case "stop": ride.sensors.scan(false)
            case "add": ride.sensors.add(id)
            case "forget": ride.sensors.forget(id)
            default: break
            }
            replyHandler(ride.sensors.summary, nil)
        case "backupState": replyHandler(backup.state, nil)
        case "backupPick":
            guard let top = topScreen else { return replyHandler(nil, "No window") }
            backup.pick(from: top, replyHandler)
        case "backupRead": backup.read(have: body["have"] as? [String] ?? [], replyHandler)
        case "backupWrite":
            backup.write(planner: body["data"] as? String ?? "", rides: body["rides"] as? [String] ?? [], gone: body["gone"] as? [String] ?? [], replyHandler)
        case "rideStop": replyHandler(ride.stop(), nil)
        case "rideRecorded": replyHandler(ride.recorded(), nil)
        case "rideClear":
            ride.clear()
            finish(nil)
        case "rideState":
            replyHandler(["riding": ride.riding, "leftover": ride.hasLeftover, "state": ride.state], nil)
        default: replyHandler(nil, "Unknown request")
        }
    }

    /// "planner" holds settings and routes. Each ride has a file of its own.
    private func file(_ body: [String: Any]) -> URL? {
        let name = body["name"] as? String ?? "planner"
        guard name.range(of: "^[a-z0-9-]{1,40}$", options: .regularExpression) != nil else { return nil }
        return folder.appendingPathComponent(name + ".json")
    }

    /// Calls openrouteservice, and nowhere else.
    private func api(_ body: [String: Any], _ reply: @escaping (Any?, String?) -> Void) {
        guard let text = body["url"] as? String, let url = URL(string: text),
              url.scheme == "https", url.host == "api.heigit.org",
              let key = body["key"] as? String
        else { return reply(nil, "Bad address") }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.setValue(key, forHTTPHeaderField: "Authorization")
        if let json = body["body"] as? String {
            request.httpMethod = "POST"
            request.httpBody = Data(json.utf8)
            request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        }
        URLSession.shared.dataTask(with: request) { data, response, error in
            DispatchQueue.main.async {
                if let http = response as? HTTPURLResponse, let data {
                    reply(["status": http.statusCode, "text": String(decoding: data, as: UTF8.self)], nil)
                } else {
                    reply(nil, error?.localizedDescription ?? "No connection")
                }
            }
        }.resume()
    }

    private var topScreen: UIViewController? {
        var top = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }

    private func share(_ body: [String: Any], _ reply: @escaping (Any?, String?) -> Void) {
        guard let text = body["text"] as? String else { return reply(nil, "Nothing to share") }
        var item: Any = text
        // With a name it goes as a file, without one as a message.
        if let name = body["name"] as? String {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent((name as NSString).lastPathComponent)
            do { try Data(text.utf8).write(to: file, options: .atomic) } catch { return reply(nil, error.localizedDescription) }
            item = file
        }
        guard let top = topScreen else { return reply(nil, "No window") }
        top.present(UIActivityViewController(activityItems: [item], applicationActivities: nil), animated: true)
        reply(true, nil)
    }
}
