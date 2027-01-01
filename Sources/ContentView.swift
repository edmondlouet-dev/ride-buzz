import SwiftUI

private let ink = Color(red: 31/255, green: 26/255, blue: 77/255)
private let land = Color(red: 243/255, green: 250/255, blue: 200/255)
private let lime = Color(red: 204/255, green: 243/255, blue: 31/255)
private let pink = Color(red: 240/255, green: 91/255, blue: 178/255)
private let sky = Color(red: 116/255, green: 222/255, blue: 240/255)
private let sun = Color(red: 1, green: 198/255, blue: 41/255)
private let cream = Color(red: 1, green: 253/255, blue: 242/255)

private struct Sticker: ViewModifier {
    var fill: Color
    func body(content: Content) -> some View {
        content.background(
            ZStack {
                RoundedRectangle(cornerRadius: 20).fill(ink).offset(y: 4)
                RoundedRectangle(cornerRadius: 20).fill(fill)
                RoundedRectangle(cornerRadius: 20).strokeBorder(ink, lineWidth: 3)
            })
    }
}

private struct Chunky: ButtonStyle {
    var fill: Color
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(.title3, design: .rounded).weight(.heavy))
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 58)
            .padding(.horizontal, 10)
            .modifier(Sticker(fill: fill))
            .opacity(enabled ? 1 : 0.45)
            .offset(y: configuration.isPressed ? 3 : 0)
    }
}

struct ContentView: View {
    @EnvironmentObject var recorder: Recorder
    @EnvironmentObject var tester: BuzzTester

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("RIDE BUZZ").font(.system(.largeTitle, design: .rounded).weight(.black))
                if let s = tester.status {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(s).font(.headline)
                        Button("Cancel") { tester.cancel() }.buttonStyle(Chunky(fill: .white))
                    }
                    .padding(14).modifier(Sticker(fill: sun))
                }
                buzzes
                ride
                history
            }
            .padding(18)
        }
        .foregroundColor(ink)
        .background(land.ignoresSafeArea())
        .alert("Notifications are off", isPresented: $tester.denied) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Method C needs them. Turn them on in Settings > Notifications > Ride Buzz.")
        }
    }

    private var buzzes: some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker("Method", selection: $tester.method) {
                ForEach(BuzzMethod.allCases) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.segmented)
            Text(tester.method.detail).font(.subheadline.weight(.semibold))
            Button("Right · 1 buzz") { tester.single(.right) }.buttonStyle(Chunky(fill: lime))
            Button("Left · 2 buzzes") { tester.single(.left) }.buttonStyle(Chunky(fill: pink))
            Button("Off route · 5 buzzes") { tester.single(.offRoute) }.buttonStyle(Chunky(fill: sky))
            Button("Mystery ride · 4 buzzes") { tester.mystery() }.buttonStyle(Chunky(fill: sun))
        }
        .disabled(tester.busy)
    }

    private var ride: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("GPS recording").font(.title3.weight(.heavy))
            Text(String(format: "%.2f km · %d points", recorder.metres / 1000, recorder.points))
            Text(String(format: "Longest gap: %.0f s", recorder.longestGap))
            if let p = recorder.problem { Text(p).font(.subheadline.weight(.bold)) }
            Button(recorder.recording ? "Stop and save" : "Start recording") {
                if recorder.recording { recorder.stop() } else { recorder.start() }
            }
            .buttonStyle(Chunky(fill: recorder.recording ? pink : lime))
            .disabled(tester.busy)
            if !recorder.recording, let f = recorder.file {
                ShareLink("Share the GPX file", item: f).font(.headline)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14).modifier(Sticker(fill: cream))
    }

    @ViewBuilder private var history: some View {
        if !tester.log.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text("What was sent (newest first)").font(.title3.weight(.heavy))
                ForEach(tester.log) { f in
                    let hidden = f.mystery && !tester.revealed
                    HStack {
                        Text(hidden ? "???" : f.cue.rawValue).fontWeight(.heavy)
                        Spacer()
                        Text("\(f.method.rawValue) · \(f.background ? "locked" : "app open") · \(f.time.formatted(date: .omitted, time: .standard))")
                            .font(.footnote)
                    }
                }
                if !tester.revealed && !tester.busy {
                    Button("Reveal answers") { tester.revealed = true }.buttonStyle(Chunky(fill: lime))
                }
            }
            .padding(14).modifier(Sticker(fill: cream))
        }
    }
}
