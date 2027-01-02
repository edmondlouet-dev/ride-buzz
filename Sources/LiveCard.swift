import ActivityKit
import Foundation

/// The live card on the lock screen and in the Dynamic Island. A ride works the same without it.
final class LiveCard {
    private var activity: Activity<RideAttributes>?
    private var sentAt = Date.distantPast
    private var sent = RideAttributes.ContentState()
    private var queue: Task<Void, Never>?

    /// Removes a card left behind if the app was closed mid-ride.
    func clearOld() {
        for old in Activity<RideAttributes>.activities {
            Task { await old.end(nil, dismissalPolicy: .immediate) }
        }
    }

    func start() {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        sent = RideAttributes.ContentState()
        sentAt = .distantPast
        activity = try? Activity.request(attributes: RideAttributes(), content: .init(state: sent, staleDate: nil), pushType: nil)
    }

    /// `state` is what nav.js returns. Sends every two seconds, or at once when something important changes.
    func update(_ state: [String: Any], now: Bool) {
        guard let activity else { return }
        var c = RideAttributes.ContentState()
        let ridden = state["ridden"] as? Double ?? 0
        c.moving = state["moving"] as? Int ?? 0
        c.movingFrom = Date().addingTimeInterval(-Double(c.moving))
        c.km = ridden / 1000
        c.speed = max(0, state["speed"] as? Double ?? 0) * 3.6
        c.average = c.moving > 20 ? ridden / Double(c.moving) * 3.6 : nil
        c.paused = state["paused"] as? Bool ?? false
        c.offRoute = state["off"] as? Bool ?? false
        if let say = state["say"] as? [String: Any] {
            c.icon = say["icon"] as? String
            c.big = say["big"] as? String ?? ""
            c.small = say["small"] as? String ?? ""
        }
        if let lap = state["lap"] as? [String: Any] {
            c.hasLine = true
            c.lap = lap["number"] as? Int ?? 1
            c.lapFrom = (lap["since"] as? Double).map { Date(timeIntervalSince1970: $0) }
            c.lastLap = (lap["last"] as? Double).map { Int($0.rounded()) }
        }
        c.heart = state["hr"] as? Int
        if let ghost = state["ghost"] as? [String: Any], let gap = ghost["delta"] as? Double {
            c.ghost = Int(gap.rounded())
            c.ghostName = ghost["name"] as? String ?? ""
        }
        let changed = c.paused != sent.paused || c.offRoute != sent.offRoute || c.small != sent.small
            || c.hasLine != sent.hasLine || c.lapFrom != sent.lapFrom || (c.ghost == nil) != (sent.ghost == nil)
        guard now || changed || Date().timeIntervalSince(sentAt) >= 2 else { return }
        sent = c
        sentAt = Date()
        send { await activity.update(.init(state: c, staleDate: Date().addingTimeInterval(120))) }
    }

    func end() {
        guard let activity else { return }
        self.activity = nil
        send { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    /// One at a time, so an older update can't land after a newer one.
    private func send(_ work: @escaping () async -> Void) {
        let before = queue
        queue = Task {
            await before?.value
            await work()
        }
    }
}
