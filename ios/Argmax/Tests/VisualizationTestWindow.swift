import UIKit
import XCTest

/// Host WebKit on the active scene. Use the same foreground scene for bridge messages, remounts and snapshots.
@MainActor
struct VisualizationTestWindow {
    let scene: UIWindowScene
    let window: UIWindow
    private let previousKeyWindow: UIWindow?

    init(_ controller: UIViewController, height: CGFloat = 400) async throws {
        // On a cold boot XCTest can enter the first case while the scene is
        // still foregroundInactive. Yield the main actor until it is usable.
        func activeScene() -> UIWindowScene? {
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .first { $0.activationState == .foregroundActive }
        }
        let deadline = ContinuousClock.now + .seconds(30)
        while activeScene() == nil && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        let active = try XCTUnwrap(activeScene(), "WebKit needs a foreground scene")
        scene = active
        previousKeyWindow = active.keyWindow
        window = UIWindow(windowScene: active)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: height)
        window.rootViewController = controller
        controller.view.frame = window.bounds
        window.makeKeyAndVisible()
        controller.view.setNeedsLayout()
        controller.view.layoutIfNeeded()
    }

    func close() {
        window.isHidden = true
        window.rootViewController = nil
        previousKeyWindow?.makeKey()
    }

    private struct Timeout: Error, CustomStringConvertible {
        let description: String
    }

    /// A cold WebContent process can take longer than five seconds on CI.
    /// Bound the whole phase, including outstanding navigation and bridge messages.
    func wait(for phase: String, details: @autoclosure () -> String, until ready: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(30)
        while !ready() {
            window.layoutIfNeeded()
            guard ContinuousClock.now < deadline else {
                let message = "Timed out waiting for \(phase). Scene: \(scene.activationState.rawValue), key: \(window.isKeyWindow), \(details())"
                throw Timeout(description: message)
            }
            try await Task.sleep(for: .milliseconds(10))
        }
    }
}
