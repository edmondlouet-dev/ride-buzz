import CoreLocation
import SwiftUI
import UIKit
import WebKit

/// The planner is a web page bundled with the app. This gives it the few things a page can't do alone.
struct PlannerView: UIViewRepresentable {
    func makeCoordinator() -> Bridge { Bridge() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(BundleFiles(), forURLScheme: "app")
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "app")
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: URL(string: "app://web/index.html")!))
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

/// Serves the files in the app's Web folder.
final class BundleFiles: NSObject, WKURLSchemeHandler {
    private let types = ["html": "text/html", "js": "text/javascript", "css": "text/css"]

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

final class Bridge: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, CLLocationManagerDelegate {
    private let location = CLLocationManager()
    private var waiting: [(Any?, String?) -> Void] = []
    private let store = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("planner.json")

    override init() {
        super.init()
        location.delegate = self
        location.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
    }

    /// The web view only ever shows the bundled page.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.scheme == "app" ? .allow : .cancel)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.securityOrigin.protocol == "app",
              let body = message.body as? [String: Any], let type = body["type"] as? String
        else { return replyHandler(nil, "Bad message") }

        switch type {
        case "load":
            replyHandler((try? String(contentsOf: store, encoding: .utf8)) ?? "", nil)
        case "save":
            do {
                try FileManager.default.createDirectory(at: store.deletingLastPathComponent(), withIntermediateDirectories: true)
                try Data((body["data"] as? String ?? "").utf8).write(to: store, options: .atomic)
                replyHandler(true, nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        case "api":
            api(body, replyHandler)
        case "share":
            share(body, replyHandler)
        case "locate":
            waiting.append(replyHandler)
            locate()
        default:
            replyHandler(nil, "Unknown request")
        }
    }

    /// Calls openrouteservice, and nowhere else.
    private func api(_ body: [String: Any], _ reply: @escaping (Any?, String?) -> Void) {
        guard let text = body["url"] as? String, let url = URL(string: text),
              url.scheme == "https", url.host == "api.openrouteservice.org",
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

    private func share(_ body: [String: Any], _ reply: @escaping (Any?, String?) -> Void) {
        guard let name = body["name"] as? String, let text = body["text"] as? String else { return reply(nil, "Nothing to share") }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent((name as NSString).lastPathComponent)
        do { try Data(text.utf8).write(to: file, options: .atomic) } catch { return reply(nil, error.localizedDescription) }
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        guard var top = window?.rootViewController else { return reply(nil, "No window") }
        while let next = top.presentedViewController { top = next }
        top.present(UIActivityViewController(activityItems: [file], applicationActivities: nil), animated: true)
        reply(true, nil)
    }

    private func locate() {
        switch location.authorizationStatus {
        case .notDetermined: location.requestWhenInUseAuthorization()
        case .authorizedWhenInUse, .authorizedAlways: location.requestLocation()
        default: answer(nil, "Location is off")
        }
    }

    private func answer(_ value: Any?, _ error: String?) {
        let all = waiting
        waiting = []
        all.forEach { $0(value, error) }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if !waiting.isEmpty, manager.authorizationStatus != .notDetermined { locate() }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let c = locations.last?.coordinate else { return }
        answer(["lat": c.latitude, "lon": c.longitude], nil)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        answer(nil, error.localizedDescription)
    }
}
