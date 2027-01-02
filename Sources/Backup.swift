import Foundation
import UIKit
import UniformTypeIdentifiers

/// Copies routes and rides to a folder you choose once, such as one in iCloud Drive.
final class Backup: NSObject, UIDocumentPickerDelegate {
    typealias Reply = (Any?, String?) -> Void

    private let app = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    private let queue = DispatchQueue(label: "backup", qos: .utility)
    private var picking: Reply?
    private let store = UserDefaults.standard

    var state: [String: Any] {
        var s: [String: Any] = [:]
        if store.data(forKey: "backupFolder") != nil { s["folder"] = store.string(forKey: "backupName") ?? "your folder" }
        if let at = store.object(forKey: "backupAt") as? Double { s["at"] = at }
        return s
    }

    func pick(from top: UIViewController, _ reply: @escaping Reply) {
        picking?(nil, "Cancelled")
        picking = reply
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        picker.delegate = self
        top.present(picker, animated: true)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(nil, "Cancelled") }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return finish(nil, "Cancelled") }
        let open = url.startAccessingSecurityScopedResource()
        defer { if open { url.stopAccessingSecurityScopedResource() } }
        do {
            store.set(try url.bookmarkData(), forKey: "backupFolder")
            store.set(url.lastPathComponent, forKey: "backupName")
            store.removeObject(forKey: "backupAt")
            finish(state, nil)
        } catch { finish(nil, "iOS wouldn't keep that folder: \(error.localizedDescription)") }
    }

    private func finish(_ value: Any?, _ problem: String?) {
        let reply = picking
        picking = nil
        reply?(value, problem)
    }

    /// What is already in the folder: the planner file, and any rides not in `have`.
    func read(have: [String], _ reply: @escaping Reply) {
        work(reply) { folder in
            guard let planner = try? self.load(folder.appendingPathComponent("Squiggle.json")) else { return "" }
            let rides = folder.appendingPathComponent("rides")
            var names: [String] = []
            try self.coordinate(rides, writing: false) { url in
                names = ((try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? [])
            }
            var tracks: [String] = []
            for raw in Set(names.map(Self.plain)) where raw.hasSuffix(".json") {
                let id = String(raw.dropLast(5))
                guard Self.ok(id), !have.contains(id), let text = try? self.load(rides.appendingPathComponent(raw)) else { continue }
                tracks.append("\"\(id)\":\(text)")
            }
            return "{\"planner\":\(planner),\"tracks\":{\(tracks.joined(separator: ","))}}"
        }
    }

    /// Each ride is copied once. The planner file is replaced every time.
    func write(planner: String, rides ids: [String], gone: [String], _ reply: @escaping Reply) {
        work(reply) { folder in
            let rides = folder.appendingPathComponent("rides")
            try self.coordinate(rides, writing: true) { url in
                let files = FileManager.default
                try files.createDirectory(at: url, withIntermediateDirectories: true)
                let there = Set((try files.contentsOfDirectory(atPath: url.path)).map(Self.plain))
                for id in ids where Self.ok(id) && !there.contains(id + ".json") {
                    let mine = self.app.appendingPathComponent("ride-\(id).json")
                    if let data = try? Data(contentsOf: mine) { try data.write(to: url.appendingPathComponent(id + ".json"), options: .atomic) }
                }
                for id in gone where Self.ok(id) { try? files.removeItem(at: url.appendingPathComponent(id + ".json")) }
            }
            try self.coordinate(folder.appendingPathComponent("Squiggle.json"), writing: true) { url in
                try Data(planner.utf8).write(to: url, options: .atomic)
            }
            self.store.set(Date().timeIntervalSince1970, forKey: "backupAt")
            return true
        }
    }

    private static func ok(_ id: String) -> Bool { id.range(of: "^[a-z0-9]{1,30}$", options: .regularExpression) != nil }

    /// A file iCloud hasn't downloaded yet is listed as ".name.icloud".
    private static func plain(_ name: String) -> String {
        name.hasPrefix(".") && name.hasSuffix(".icloud") ? String(name.dropFirst().dropLast(7)) : name
    }

    /// Opens the folder off the main thread, and keeps the app awake long enough to finish.
    private func work(_ reply: @escaping Reply, _ job: @escaping (URL) throws -> Any) {
        guard let bookmark = store.data(forKey: "backupFolder") else { return reply(nil, "Choose a folder first.") }
        var token = UIBackgroundTaskIdentifier.invalid
        token = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(token) }
        queue.async {
            var value: Any?, problem: String?
            do {
                var stale = false
                let folder = try URL(resolvingBookmarkData: bookmark, bookmarkDataIsStale: &stale)
                let open = folder.startAccessingSecurityScopedResource()
                defer { if open { folder.stopAccessingSecurityScopedResource() } }
                if stale, let fresh = try? folder.bookmarkData() { self.store.set(fresh, forKey: "backupFolder") }
                value = try job(folder)
            } catch { problem = error.localizedDescription }
            DispatchQueue.main.async {
                reply(value, problem)
                UIApplication.shared.endBackgroundTask(token)
            }
        }
    }

    private func load(_ url: URL) throws -> String {
        var text = ""
        try coordinate(url, writing: false) { text = try String(contentsOf: $0, encoding: .utf8) }
        return text
    }

    /// Takes turns with iCloud, and fetches a file that isn't on the phone yet.
    private func coordinate(_ url: URL, writing: Bool, _ use: (URL) throws -> Void) throws {
        var refused: NSError?, failed: Error?
        let run: (URL) -> Void = { do { try use($0) } catch { failed = error } }
        let coordinator = NSFileCoordinator()
        if writing { coordinator.coordinate(writingItemAt: url, options: [], error: &refused, byAccessor: run) }
        else { coordinator.coordinate(readingItemAt: url, options: [], error: &refused, byAccessor: run) }
        if let problem = refused ?? failed { throw problem }
    }
}
