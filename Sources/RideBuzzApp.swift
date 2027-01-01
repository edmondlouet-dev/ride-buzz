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
            TabView {
                PlannerView()
                    .ignoresSafeArea(.container, edges: .top)
                    .ignoresSafeArea(.keyboard)
                    .tabItem { Label("Plan", systemImage: "map") }
                ContentView()
                    .tabItem { Label("Test", systemImage: "iphone.radiowaves.left.and.right") }
            }
                .environmentObject(recorder)
                .environmentObject(tester)
        }
    }
}
