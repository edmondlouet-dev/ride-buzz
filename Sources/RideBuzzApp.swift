import SwiftUI

@main
struct RideBuzzApp: App {
    @StateObject private var recorder: Recorder
    @StateObject private var tester: BuzzTester

    init() {
        let r = Recorder()
        _recorder = StateObject(wrappedValue: r)
        _tester = StateObject(wrappedValue: BuzzTester(recorder: r))
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(recorder)
                .environmentObject(tester)
        }
    }
}
