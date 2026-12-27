import SwiftUI

/// The filter stays available on the way back, even when the last chat
/// stopped waiting while the reader was in its transcript.
struct ChatAttentionFilter: View {
    let requests: [ChatRow]
    let focused: Bool
    let saved: Bool
    let toggle: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    private var summary: String {
        if requests.isEmpty { return saved ? "No saved requests" : "No requests waiting" }
        let approvals = requests.filter { $0.attention == .approvalNeeded }.count
        let questions = requests.count - approvals
        var parts: [String] = []
        if saved { parts.append("Last known") }
        if approvals > 0 { parts.append(approvals == 1 ? "1 approval" : "\(approvals) approvals") }
        if questions > 0 { parts.append(questions == 1 ? "1 question" : "\(questions) questions") }
        return parts.joined(separator: typeSize.isAccessibilitySize ? "\n" : " · ")
    }

    private var allChats: some View {
        Text("All chats")
            .typeStyle(.subheadline, weight: .semibold, ink: Theme.sage)
            .fixedSize(horizontal: false, vertical: true)
    }

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: Spacing.row) {
                if !focused && !typeSize.isAccessibilitySize {
                    Image(systemName: "tray.full")
                        .typeSymbol(.body, weight: .medium)
                        .foregroundStyle(Theme.ink)
                        .frame(minWidth: Spacing.gutter)
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: Spacing.tight) {
                    Text("Needs you")
                        .typeStyle(.headline, ink: Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(summary)
                        .typeStyle(.subheadline, ink: Theme.mutedStrong)
                        .fixedSize(horizontal: false, vertical: true)
                    if focused && typeSize.isAccessibilitySize {
                        allChats
                    }
                }
                Spacer(minLength: 0)
                if !focused {
                    Image(systemName: "chevron.forward")
                        .typeSymbol(.caption, weight: .semibold)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .foregroundStyle(Theme.mutedStrong)
                        .accessibilityHidden(true)
                } else if !typeSize.isAccessibilitySize {
                    allChats.layoutPriority(1)
                }
            }
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(RowPress())
        .multilineTextAlignment(.leading)
        .accessibilityIdentifier("needs-you")
        .accessibilityHint(focused ? "Show all chats" : "Show only chats waiting for your response")
        .screenGutter()
        .padding(.top, Spacing.row)
        .padding(.bottom, focused ? Spacing.row : Spacing.tight)
    }
}

struct ChatDecisionRow: View {
    let row: ChatRow
    let now: Date
    let open: () -> Void

    private var approval: Bool { row.attention == .approvalNeeded }

    private static let elapsed: RelativeDateTimeFormatter = {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .abbreviated
        return formatter
    }()

    private var status: String {
        let kind = approval ? "Approval" : "Question"
        let provider = ProviderMark.displayName(row.session.provider)
        guard let date = parseWireTimestamp(row.session.attentionChangedAt ?? row.session.lastActivityAt) else {
            return "\(kind) · \(provider)"
        }
        return "\(kind) · \(provider) · \(Self.elapsed.localizedString(for: date, relativeTo: now))"
    }

    private var context: String {
        let project = row.projectName ?? "Project"
        guard row.workspace.kind == .git else { return row.projectName ?? "Chat" }
        if row.workspace.sharedWorkspace { return "\(project) · Shared checkout" }
        return row.workspace.branch.isEmpty ? project : "\(project) · \(row.workspace.branch)"
    }

    var body: some View {
        Button(action: open) {
            HStack(alignment: .top, spacing: Spacing.row) {
                Image(systemName: approval ? "checkmark.shield" : "questionmark.bubble")
                    .typeSymbol(.body, weight: .medium)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .foregroundStyle(approval ? Theme.amber : Theme.sage)
                    .frame(minWidth: Spacing.gutter)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Spacing.tight) {
                    Text(status)
                        .typeStyle(.caption, weight: .semibold, ink: Theme.mutedStrong)
                    Text(row.workspace.taskLabel)
                        .typeRowTitle()
                        .lineLimit(3)
                    Text(context)
                        .typeStyle(.subheadline, ink: Theme.mutedStrong)
                        .lineLimit(2)
                        .truncationMode(.middle)
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .padding(.vertical, Spacing.row)
            .screenGutter()
            .contentShape(.rect)
        }
        .buttonStyle(RowPress())
        .multilineTextAlignment(.leading)
        .accessibilityIdentifier("decision-\(row.session.id)")
        .accessibilityHint("Open chat to review the request")
    }
}
