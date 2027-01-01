import CoreLocation
import Foundation

/// Records GPS. While it runs, iOS also keeps the app awake with the phone locked.
final class Recorder: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var recording = false
    @Published private(set) var points = 0
    @Published private(set) var metres = 0.0
    @Published private(set) var longestGap = 0.0
    @Published private(set) var file: URL?
    @Published private(set) var problem: String?

    private let manager = CLLocationManager()
    private var track: [CLLocation] = []
    private var startedAt = Date()
    private var wantsToRecord = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.activityType = .fitness
        manager.distanceFilter = kCLDistanceFilterNone
        manager.pausesLocationUpdatesAutomatically = false
    }

    func start() {
        guard !recording else { return }
        problem = nil
        wantsToRecord = true
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse, .authorizedAlways: begin()
        default: denied()
        }
    }

    func stop() {
        guard recording else { return }
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        recording = false
        wantsToRecord = false
        // Count a gap that was still open when the ride ended.
        longestGap = max(longestGap, Date().timeIntervalSince(track.last?.timestamp ?? startedAt))
        save()
    }

    private func begin() {
        track = []
        points = 0
        metres = 0
        longestGap = 0
        file = nil
        startedAt = Date()
        recording = true
        manager.allowsBackgroundLocationUpdates = true
        manager.showsBackgroundLocationIndicator = true
        manager.startUpdatingLocation()
    }

    private func denied() {
        wantsToRecord = false
        problem = "Location is off for Ride Buzz. Turn it on in Settings > Privacy & Security > Location Services."
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard wantsToRecord, !recording else { return }
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways: begin()
        case .denied, .restricted: denied()
        default: break
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if (error as? CLError)?.code == .denied { stop(); denied() }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard recording else { return }
        for l in locations where l.horizontalAccuracy >= 0 && l.horizontalAccuracy < 50 && l.timestamp >= startedAt {
            longestGap = max(longestGap, l.timestamp.timeIntervalSince(track.last?.timestamp ?? startedAt))
            if let last = track.last { metres += l.distance(from: last) }
            track.append(l)
            points = track.count
            // Autosave, so a crash loses a minute at most.
            if points % 60 == 0 { save() }
        }
    }

    private func save() {
        guard !track.isEmpty else { return }
        let iso = ISO8601DateFormatter()
        var xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"Ride Buzz\" xmlns=\"http://www.topografix.com/GPX/1/1\"><trk><name>Ride Buzz test</name><trkseg>\n"
        for l in track {
            xml += "<trkpt lat=\"\(l.coordinate.latitude)\" lon=\"\(l.coordinate.longitude)\"><ele>\(l.altitude)</ele><time>\(iso.string(from: l.timestamp))</time></trkpt>\n"
        }
        xml += "</trkseg></trk></gpx>\n"
        let name = "ride-" + iso.string(from: startedAt).replacingOccurrences(of: ":", with: "-") + ".gpx"
        let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent(name)
        do {
            // Writable while the phone is locked.
            try Data(xml.utf8).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            file = url
        } catch {
            problem = "Couldn't save the ride: \(error.localizedDescription)"
        }
    }
}
