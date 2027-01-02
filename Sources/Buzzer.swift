import AudioToolbox
import Foundation

/// Counts out buzzes one second apart. Works with the phone locked while a ride keeps the app awake.
final class Buzzer {
    private var timer: DispatchSourceTimer?

    func buzz(_ pulses: Int) {
        timer?.cancel()
        guard pulses > 0 else { return }
        run(pulses, every: 1.0)
    }

    /// One long rumble, so it can't be mistaken for a count: your heart rate is over your easy limit.
    func rumble() {
        timer?.cancel()
        run(5, every: 0.45)
    }

    private func run(_ pulses: Int, every gap: Double) {
        var i = 0
        // A strict timer, because iOS may shift ordinary delays and make the gaps uneven.
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: .main)
        timer.schedule(deadline: .now(), repeating: gap, leeway: .milliseconds(10))
        timer.setEventHandler {
            AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
            i += 1
            if i == pulses { timer.cancel() }
        }
        self.timer = timer
        timer.resume()
    }
}
