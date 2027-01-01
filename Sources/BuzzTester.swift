import AudioToolbox
import AVFoundation
import SwiftUI
import UserNotifications

enum Cue: String, CaseIterable {
    case right = "Right", left = "Left", offRoute = "Off route"
    var pulses: Int { self == .right ? 1 : self == .left ? 2 : 5 }
    var gap: Double { 1.0 }
}

/// Three ways to buzz a locked phone. The test shows which one works.
enum BuzzMethod: String, CaseIterable, Identifiable {
    case plain = "A", audio = "B", notify = "C"
    var id: String { rawValue }
    var detail: String {
        switch self {
        case .plain: return "A: direct buzz"
        case .audio: return "B: direct buzz, kept awake by silent audio"
        case .notify: return "C: notifications. Turn off Focus first"
        }
    }
}

struct Fired: Identifiable {
    let id = UUID()
    let cue: Cue
    let method: BuzzMethod
    let time: Date
    let background: Bool
    let mystery: Bool
}

final class BuzzTester: ObservableObject {
    @Published var method: BuzzMethod = .plain
    @Published private(set) var status: String?
    @Published private(set) var log: [Fired] = []
    @Published var revealed = true

    private let recorder: Recorder
    private var jobs: [DispatchWorkItem] = []
    private var player: AVAudioPlayer?
    private var pulseTimer: DispatchSourceTimer?

    init(recorder: Recorder) { self.recorder = recorder }

    var busy: Bool { status != nil }

    func single(_ cue: Cue) {
        prepare { [weak self] in
            guard let self else { return }
            self.status = "\(cue.rawValue) in 30 seconds. Lock your phone now."
            self.schedule(after: 30) { self.fire(cue, mystery: false); self.finish() }
        }
    }

    func mystery() {
        prepare { [weak self] in
            guard let self else { return }
            self.revealed = false
            self.status = "4 mystery buzzes over about 3 minutes. Lock your phone and remember them in order."
            var t = 30.0
            for i in 0..<4 {
                let cue = Cue.allCases.randomElement()!
                self.schedule(after: t) {
                    self.fire(cue, mystery: true)
                    if i == 3 { self.finish() }
                }
                t += Double.random(in: 30...60)
            }
        }
    }

    func cancel() {
        jobs.forEach { $0.cancel() }
        pulseTimer?.cancel()
        finish()
        revealed = true
    }

    private func prepare(_ go: @escaping () -> Void) {
        recorder.start()
        if method == .notify {
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { ok, _ in
                DispatchQueue.main.async {
                    if ok { go() } else { self.status = nil; self.denied = true }
                }
            }
        } else {
            if method == .audio { startSilence() }
            go()
        }
    }

    @Published var denied = false

    private func schedule(after s: Double, _ work: @escaping () -> Void) {
        let item = DispatchWorkItem(block: work)
        jobs.append(item)
        DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: item)
    }

    private func finish() {
        jobs = []
        status = nil
        // Let the last buzz end before the audio session closes.
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self, !self.busy, self.player != nil else { return }
            self.player?.stop()
            self.player = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func fire(_ cue: Cue, mystery: Bool) {
        let m = method
        log.insert(Fired(cue: cue, method: m, time: Date(),
                         background: UIApplication.shared.applicationState != .active, mystery: mystery), at: 0)
        // A strict timer, because iOS may shift ordinary delays and make the gaps uneven.
        pulseTimer?.cancel()
        var i = 0
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: .main)
        timer.schedule(deadline: .now(), repeating: cue.gap, leeway: .milliseconds(10))
        timer.setEventHandler { [weak self] in
            if m == .notify { self?.notify(cue, i) } else { AudioServicesPlaySystemSound(kSystemSoundID_Vibrate) }
            i += 1
            if i == cue.pulses { timer.cancel() }
        }
        pulseTimer = timer
        timer.resume()
    }

    private func notify(_ cue: Cue, _ i: Int) {
        let c = UNMutableNotificationContent()
        c.title = "Buzz"
        c.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil))
    }

    /// One second of silence on a loop, mixed with any music that is playing.
    private func startSilence() {
        let rate: UInt32 = 8000
        var wav = Data()
        func put<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.littleEndian) { wav.append(contentsOf: $0) } }
        let bytes = rate * 2
        wav.append(contentsOf: Array("RIFF".utf8)); put(UInt32(36) + bytes)
        wav.append(contentsOf: Array("WAVEfmt ".utf8)); put(UInt32(16)); put(UInt16(1)); put(UInt16(1))
        put(rate); put(rate * 2); put(UInt16(2)); put(UInt16(16))
        wav.append(contentsOf: Array("data".utf8)); put(bytes)
        wav.append(Data(count: Int(bytes)))
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, options: .mixWithOthers)
        try? session.setActive(true)
        player = try? AVAudioPlayer(data: wav)
        player?.numberOfLoops = -1
        player?.play()
    }
}
