import ActivityKit
import SwiftUI
import WidgetKit

@main
struct RideLiveBundle: WidgetBundle {
    var body: some Widget { RideLive() }
}

private let ink = Color(red: 0.122, green: 0.102, blue: 0.302)
private let cream = Color(red: 1, green: 0.992, blue: 0.949)
private let lime = Color(red: 0.8, green: 0.953, blue: 0.122)
private let pink = Color(red: 0.941, green: 0.357, blue: 0.698)
private let star = Color(red: 1, green: 0.824, blue: 0.247)

struct RideLive: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RideAttributes.self) { context in
            LockCard(s: context.state)
                .activityBackgroundTint(context.state.offRoute ? pink : cream)
                .activitySystemActionForegroundColor(ink)
        } dynamicIsland: { context in
            let s = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Icon(s: s, size: 34).foregroundColor(lime).padding(.leading, 4) }
                DynamicIslandExpandedRegion(.trailing) {
                    if s.hasLine {
                        LapClock(s: s).font(.system(size: 20, weight: .heavy, design: .rounded)).foregroundColor(star)
                    } else if let gap = s.ghost {
                        Text(signed(gap)).font(.system(size: 20, weight: .heavy, design: .rounded)).foregroundColor(star)
                    }
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(s.title).font(.system(size: 20, weight: .heavy, design: .rounded))
                        if !s.small.isEmpty { Text(s.small).font(.system(size: 13, weight: .semibold, design: .rounded)) }
                    }.lineLimit(1).minimumScaleFactor(0.7)
                }
                DynamicIslandExpandedRegion(.bottom) { Numbers(s: s) }
            } compactLeading: {
                Icon(s: s, size: 15).foregroundColor(s.offRoute ? pink : lime)
            } compactTrailing: {
                Text(s.icon == nil || s.big.count > 7 ? String(format: "%.1f km", s.km) : s.big)
                    .font(.system(size: 13, weight: .bold, design: .rounded)).foregroundColor(lime)
            } minimal: {
                Icon(s: s, size: 13).foregroundColor(s.offRoute ? pink : lime)
            }
            .keylineTint(lime)
        }
    }
}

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

/// "4 s ahead" is easier to take in at a glance than a plus or minus, but the small spots need the short form.
private func words(_ gap: Int) -> String { gap == 0 ? "Level" : "\(clock(abs(gap))) \(gap < 0 ? "ahead" : "behind")" }
private func signed(_ gap: Int) -> String { (gap > 0 ? "+" : gap < 0 ? "−" : "") + clock(abs(gap)) }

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
            Text(timerInterval: from...from.addingTimeInterval(8 * 3600), countsDown: false)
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
                Icon(s: s, size: s.symbol == "bicycle" ? 23 : 30).frame(width: 42)
                VStack(alignment: .leading, spacing: 0) {
                    Text(s.title).font(.system(size: 25, weight: .black, design: .rounded)).lineLimit(1).minimumScaleFactor(0.6)
                    if !s.small.isEmpty {
                        Text(s.small).font(.system(size: 14, weight: .bold, design: .rounded)).lineLimit(2).minimumScaleFactor(0.85)
                    }
                }
                Spacer(minLength: 4)
                if s.hasLine {
                    box {
                        LapClock(s: s).font(.system(size: 21, weight: .black, design: .rounded)).frame(maxWidth: 80, alignment: .trailing)
                        Text(s.ghost.map(words) ?? s.lastLap.map { "Last \(clock($0))" } ?? "Lap \(s.lap)").font(.system(size: 12, weight: .bold, design: .rounded))
                    }
                } else if let gap = s.ghost {
                    box {
                        Text(signed(gap)).font(.system(size: 21, weight: .black, design: .rounded)).monospacedDigit()
                        Text(s.ghostName).font(.system(size: 12, weight: .bold, design: .rounded)).lineLimit(1).frame(maxWidth: 90, alignment: .trailing)
                    }
                }
            }
            Numbers(s: s)
        }
        .foregroundColor(ink)
        .padding(14)
    }

    private func box<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .trailing, spacing: 0, content: content)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(star).clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(ink, lineWidth: 2))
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
                        Text(timerInterval: s.movingFrom...s.movingFrom.addingTimeInterval(12 * 3600), countsDown: false)
                    }
                }.font(.system(size: 20, weight: .heavy, design: .rounded)).monospacedDigit().multilineTextAlignment(.center)
                Text(s.paused ? "paused" : "moving").font(.system(size: 12, weight: .bold, design: .rounded))
            }.frame(maxWidth: .infinity)
            cell(String(format: "%.0f", s.speed), "km/h")
            cell(s.average.map { String(format: "%.1f", $0) } ?? "–", "average")
            if let heart = s.heart { cell("\(heart)", "bpm") }
        }.lineLimit(1).minimumScaleFactor(0.7)
    }

    private func cell(_ value: String, _ label: String) -> some View {
        VStack(spacing: 0) {
            Text(value).font(.system(size: 20, weight: .heavy, design: .rounded)).monospacedDigit()
            Text(label).font(.system(size: 12, weight: .bold, design: .rounded))
        }.frame(maxWidth: .infinity)
    }
}
