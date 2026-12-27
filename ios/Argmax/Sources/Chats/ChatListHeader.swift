import SwiftUI

/// The connection belongs to the host name. Giving it a line in the safe
/// area keeps status legible at larger sizes and off the first chat.
struct ChatListHeader: View {
    let host: String
    let connection: BridgeConnection
    let saved: Bool
    let failed: Bool
    let insights: () -> Void
    let settings: () -> Void

    private var status: (text: String, tint: Color) {
        switch connection {
        case .unauthorized: return ("Pair again", Theme.rose)
        case .connecting: return ("Connecting", Theme.amber)
        case .reconnecting: return ("Reconnecting", Theme.amber)
        case .live where failed: return ("Refresh failed", Theme.rose)
        case .live where saved: return ("Updating", Theme.amber)
        case .live: return ("Connected", Theme.sage)
        }
    }

    var body: some View {
        HStack(spacing: Spacing.snug) {
            VStack(alignment: .leading, spacing: Spacing.hair) {
                Text("Chats")
                    .typeScreenTitle()
                    .accessibilityAddTraits(.isHeader)
                HStack(spacing: Spacing.snug) {
                    Circle()
                        .fill(status.tint)
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                    Text("\(host) · \(status.text)")
                        .typeStyle(.footnote, ink: Theme.mutedStrong)
                        .lineLimit(2)
                        .truncationMode(.middle)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
            Spacer(minLength: 0)
            HStack(spacing: 0) {
                control("chart.bar", label: "Insights", action: insights)
                control("gearshape", label: "Settings", action: settings)
            }
        }
        .frame(minHeight: Spacing.headerHeight)
        .padding(.leading, Spacing.gutter)
        .padding(.trailing, Spacing.snug)
        .padding(.bottom, Spacing.snug)
        .background(Theme.ground.ignoresSafeArea(edges: .top))
    }

    private func control(_ icon: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .typeSymbol(.body, weight: .medium)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .foregroundStyle(Theme.ink)
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(PressDim())
        .accessibilityLabel(label)
    }
}
