import ActivityKit
import Foundation

/// What the app passes to the lock screen card.
struct RideAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var km = 0.0
        var speed = 0.0
        var average: Double?
        var paused = false
        /// Moving time as of this update. The card counts on from `movingFrom` by itself.
        var moving = 0
        var movingFrom = Date()
        /// The turn card: nil when just recording.
        var icon: String?
        var big = ""
        var small = ""
        var offRoute = false
        /// Timed laps: `lapFrom` is nil until the line is crossed.
        var hasLine = false
        var lap = 1
        var lapFrom: Date?
        var lastLap: Int?
        /// Racing your best: seconds behind, or ahead if negative.
        var ghost: Int?
        var ghostName = ""
        var heart: Int?
    }
}
