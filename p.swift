import SwiftUI
import AppKit

/// What the app passes to the lock screen card.
struct RideAttributes {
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
    }
}
private let ink = Color(red: 0.122, green: 0.102, blue: 0.302)
private let cream = Color(red: 1, green: 0.992, blue: 0.949)
private let lime = Color(red: 0.8, green: 0.953, blue: 0.122)
private let pink = Color(red: 0.941, green: 0.357, blue: 0.698)
private let star = Color(red: 1, green: 0.824, blue: 0.247)

private extension RideAttributes.ContentState {
    var title: String { icon == nil ? (paused ? "Paused" : "Recording") : big }
    var symbol: String {
        switch icon {
        case "left": return "arrow.turn.up.left"
        case "right": return "arrow.turn.up.right"
        case "uturn": return "arrow.uturn.down"
        case "off": return "exclamationmark.triangle.fill"
        case "done": return "flag.checkered"
        case "straight": return "arrow.up"
        default: return paused ? "pause.fill" : "bicycle"
        }
    }
}

private func clock(_ s: Int) -> String {
    s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
}

private struct Icon: View {
    let s: RideAttributes.ContentState
    let size: CGFloat
    var body: some View { Image(systemName: s.symbol).font(.system(size: size, weight: .black)) }
}

/// Counts by itself between updates.
private struct LapClock: View {
    let s: RideAttributes.ContentState
    var body: some View {
        if let from = s.lapFrom {
            Text(clock(Int(Date().timeIntervalSince(from))))
                .monospacedDigit().multilineTextAlignment(.trailing)
        } else {
            Text("Ready")
        }
    }
}

private struct LockCard: View {
    let s: RideAttributes.ContentState
    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 12) {
                Icon(s: s, size: 30).frame(width: 40)
                VStack(alignment: .leading, spacing: 0) {
                    Text(s.title).font(.system(size: 25, weight: .black, design: .rounded))
                    if !s.small.isEmpty { Text(s.small).font(.system(size: 14, weight: .bold, design: .rounded)) }
                }.lineLimit(1).minimumScaleFactor(0.6)
                Spacer(minLength: 4)
                if s.hasLine {
                    VStack(alignment: .trailing, spacing: 0) {
                        LapClock(s: s).font(.system(size: 21, weight: .black, design: .rounded)).frame(maxWidth: 92, alignment: .trailing)
                        Text(s.lastLap.map { "Last \(clock($0))" } ?? "Lap \(s.lap)").font(.system(size: 12, weight: .bold, design: .rounded))
                    }
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(star).clipShape(RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(ink, lineWidth: 2))
                }
            }
            Numbers(s: s)
        }
        .foregroundColor(ink)
        .padding(14)
    }
}

private struct Numbers: View {
    let s: RideAttributes.ContentState
    var body: some View {
        HStack {
            cell(String(format: "%.2f", s.km), "km")
            VStack(spacing: 0) {
                Group {
                    if s.paused {
                        Text(clock(s.moving))
                    } else {
                        Text(clock(Int(Date().timeIntervalSince(s.movingFrom))))
                    }
                }.font(.system(size: 20, weight: .heavy, design: .rounded)).monospacedDigit().multilineTextAlignment(.center)
                Text(s.paused ? "paused" : "moving").font(.system(size: 12, weight: .bold, design: .rounded))
            }.frame(maxWidth: .infinity)
            cell(String(format: "%.0f", s.speed), "km/h")
            cell(s.average.map { String(format: "%.1f", $0) } ?? "–", "average")
        }.lineLimit(1).minimumScaleFactor(0.7)
    }

    private func cell(_ value: String, _ label: String) -> some View {
        VStack(spacing: 0) {
            Text(value).font(.system(size: 20, weight: .heavy, design: .rounded)).monospacedDigit()
            Text(label).font(.system(size: 12, weight: .bold, design: .rounded))
        }.frame(maxWidth: .infinity)
    }
}

@main struct P { @MainActor static func main() {
 _ = NSApplication.shared
 typealias S = RideAttributes.ContentState
 let now = Date()
 var turn = S(); turn.km = 12.41; turn.speed = 27; turn.average = 25.3; turn.moving = 1766; turn.movingFrom = now.addingTimeInterval(-1766); turn.icon = "left"; turn.big = "120 m"; turn.small = "Left onto Upper Richmond Road West"
 var both = turn; both.hasLine = true; both.lap = 2; both.lapFrom = now.addingTimeInterval(-1502); both.lastLap = 1447
 var lap = S(); lap.km = 21.9; lap.speed = 29; lap.average = 26.1; lap.moving = 3905; lap.movingFrom = now.addingTimeInterval(-3905); lap.hasLine = true; lap.lap = 2; lap.lapFrom = now.addingTimeInterval(-912); lap.lastLap = 1447
 var pause = lap; pause.paused = true; pause.speed = 0; pause.lapFrom = nil; pause.lastLap = nil
 var off = turn; off.icon = "off"; off.big = "Off route"; off.small = "Head back to the purple line"; off.offRoute = true
 let v = VStack(spacing: 14) { ForEach(Array([turn, both, lap, pause, off].enumerated()), id: \.offset) { _, s in LockCard(s: s).frame(width: 365).background(s.offRoute ? pink : cream).clipShape(RoundedRectangle(cornerRadius: 24)) } }.padding(20).background(Color.gray).environment(\.colorScheme, .light)
 let host = NSHostingView(rootView: v); host.frame = NSRect(origin: .zero, size: host.fittingSize)
 let win = NSWindow(contentRect: host.frame, styleMask: .borderless, backing: .buffered, defer: false); win.contentView = host; host.layoutSubtreeIfNeeded()
 let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds)!; host.cacheDisplay(in: host.bounds, to: rep)
 try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "card.png"))
} }
