import CoreLocation
import Foundation
import JavaScriptCore
import UIKit

/// Location, compass, turn buzzes and recording. The turn logic is Web/nav.js, run here rather than
/// in the web page, because iOS pauses web pages when the phone is locked.
final class RideEngine: NSObject, CLLocationManagerDelegate {
    /// Sends an update to the web page.
    var send: ([String: Any]) -> Void = { _ in }

    private(set) var riding = false
    private let manager = CLLocationManager()
    private let buzzer = Buzzer()
    private let card = LiveCard()
    private var script: JSContext?
    private var file: FileHandle?
    private var startedAt = Date()
    private var lastState = ""
    private var watching = false
    private var awaitingPermission: [(String?) -> Void] = []

    private let track = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("current-ride.txt")

    override init() {
        super.init()
        card.clearOld()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.activityType = .fitness
        manager.distanceFilter = kCLDistanceFilterNone
        manager.headingFilter = 3
        manager.pausesLocationUpdatesAutomatically = false
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(slept), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(woke), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    // MARK: Showing where you are

    /// Without `ask`, only starts if location is already allowed.
    func watch(ask: Bool, _ done: @escaping (String?) -> Void) {
        if !ask, manager.authorizationStatus == .notDetermined { return done("Not asked yet") }
        permission { problem in
            if problem == nil {
                self.watching = true
                self.manager.startUpdatingLocation()
                self.manager.startUpdatingHeading()
            }
            done(problem)
        }
    }

    @objc private func slept() {
        manager.stopUpdatingHeading()
        if !riding { manager.stopUpdatingLocation() }
    }

    @objc private func woke() {
        guard watching || riding else { return }
        manager.startUpdatingLocation()
        manager.startUpdatingHeading()
        if riding { sendState() }
    }

    private func permission(_ done: @escaping (String?) -> Void) {
        switch manager.authorizationStatus {
        case .notDetermined:
            awaitingPermission.append(done)
            manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse, .authorizedAlways:
            done(nil)
        default:
            done("Location is off. Turn it on in Settings > Privacy & Security > Location Services > Ride Buzz.")
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager.authorizationStatus != .notDetermined else { return }
        let all = awaitingPermission
        awaitingPermission = []
        all.forEach { permission($0) }
    }

    // MARK: Riding

    /// `route` is the route as JSON, or nil to just record.
    func start(route: String?, _ done: @escaping (String?) -> Void) {
        guard !riding else { return done("A ride is already going.") }
        permission { problem in
            if let problem { return done(problem) }
            if self.manager.accuracyAuthorization == .reducedAccuracy {
                return done("Turn on Precise Location in Settings > Privacy & Security > Location Services > Ride Buzz.")
            }
            do { try self.openTrack() } catch { return done("Couldn't start recording: \(error.localizedDescription)") }
            guard self.loadScript(route) else {
                self.clear()
                return done("Couldn't load the turn directions.")
            }
            self.startedAt = Date()
            self.lastState = ""
            self.riding = true
            self.manager.allowsBackgroundLocationUpdates = true
            self.manager.showsBackgroundLocationIndicator = true
            self.manager.startUpdatingLocation()
            self.manager.startUpdatingHeading()
            // iOS only lets this begin while the app is on screen.
            self.card.start()
            done(nil)
        }
    }

    /// Sets the lap start line, as JSON [longitude, latitude], or clears it with nil.
    func gate(_ at: String?) -> Bool {
        guard riding, let nav = script?.objectForKeyedSubscript("Nav") else { return false }
        nav.invokeMethod("gate", withArguments: [at ?? NSNull()])
        return script?.exception == nil
    }

    /// Ends the ride and returns what was recorded. The file stays until `clear`, in case saving fails.
    func stop() -> String {
        riding = false
        manager.allowsBackgroundLocationUpdates = false
        buzzer.buzz(0)
        card.end()
        script = nil
        try? file?.close()
        file = nil
        return recorded()
    }

    /// One reading per line: longitude, latitude, height, time in seconds, accuracy, speed in m/s (-1 if unknown).
    func recorded() -> String { (try? String(contentsOf: track, encoding: .utf8)) ?? "" }

    func clear() {
        guard !riding else { return }
        try? file?.close()
        file = nil
        try? FileManager.default.removeItem(at: track)
    }

    var hasLeftover: Bool { !riding && FileManager.default.fileExists(atPath: track.path) }
    var state: String { lastState }

    private func openTrack() throws {
        let files = FileManager.default
        try files.createDirectory(at: track.deletingLastPathComponent(), withIntermediateDirectories: true)
        // Writable while the phone is locked.
        files.createFile(atPath: track.path, contents: nil,
                         attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        file = try FileHandle(forWritingTo: track)
    }

    private func loadScript(_ route: String?) -> Bool {
        guard let context = JSContext(), let web = Bundle.main.resourceURL?.appendingPathComponent("Web") else { return false }
        for name in ["logic.js", "nav.js"] {
            guard let code = try? String(contentsOf: web.appendingPathComponent(name), encoding: .utf8) else { return false }
            context.evaluateScript(code)
        }
        context.objectForKeyedSubscript("Nav")?.invokeMethod("start", withArguments: [route ?? NSNull()])
        guard context.exception == nil else { return false }
        script = context
        return true
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        if let l = locations.last, UIApplication.shared.applicationState != .background {
            send(["type": "here", "lat": l.coordinate.latitude, "lon": l.coordinate.longitude,
                  "acc": l.horizontalAccuracy, "speed": l.speed, "course": l.course])
        }
        guard riding else { return }
        for l in locations where l.horizontalAccuracy >= 0 && l.horizontalAccuracy < 50 && l.timestamp >= startedAt {
            let t = l.timestamp.timeIntervalSince1970
            let line = String(format: "%.6f,%.6f,%.1f,%.1f,%.0f,%.2f\n", locale: Locale(identifier: "en_US_POSIX"),
                              l.coordinate.longitude, l.coordinate.latitude, l.altitude, t, l.horizontalAccuracy, l.speed)
            try? file?.write(contentsOf: Data(line.utf8))
            guard let reply = script?.objectForKeyedSubscript("Nav")?.invokeMethod("fix", withArguments: [
                l.coordinate.longitude, l.coordinate.latitude, l.horizontalAccuracy, l.speed, t,
            ])?.toString(),
                let state = try? JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any]
            else { continue }
            lastState = reply
            let pulses = state["pulses"] as? Int ?? 0
            if pulses > 0 { buzzer.buzz(pulses) }
            card.update(state, now: pulses > 0)
        }
        if UIApplication.shared.applicationState != .background { sendState() }
    }

    private func sendState() {
        if !lastState.isEmpty { send(["type": "ride", "state": lastState]) }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateHeading heading: CLHeading) {
        guard heading.headingAccuracy >= 0 else { return }
        send(["type": "facing", "deg": heading.trueHeading >= 0 ? heading.trueHeading : heading.magneticHeading])
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}
