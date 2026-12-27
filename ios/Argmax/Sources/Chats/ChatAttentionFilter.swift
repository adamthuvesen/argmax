import SwiftUI

/// The filter stays available on the way back, even when the last chat
/// stopped waiting while the reader was in its transcript.
struct ChatAttentionFilter: View {
    let requests: [ChatRow]
    let focused: Bool
    let saved: Bool
    let toggle: () -> Void

    private var summary: String {
        if requests.isEmpty { return saved ? "No saved requests" : "No requests waiting" }
        let approvals = requests.filter { $0.attention == .approvalNeeded }.count
        let questions = requests.count - approvals
        var parts: [String] = []
        if saved { parts.append("Last known") }
        if approvals > 0 { parts.append(approvals == 1 ? "1 approval" : "\(approvals) approvals") }
        if questions > 0 { parts.append(questions == 1 ? "1 question" : "\(questions) questions") }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: Spacing.row) {
                Image(systemName: focused ? "list.bullet" : "tray.full")
                    .typeSymbol(.body, weight: .semibold)
                    .foregroundStyle(Theme.ink)
                    .frame(width: Spacing.glyphColumn, height: Spacing.glyphColumn)
                    .background(Theme.raised, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Spacing.tight) {
                    Text(focused ? "All chats" : "Needs you")
                        .typeStyle(.headline, ink: Theme.ink)
                    Text(summary)
                        .typeStyle(.subheadline, ink: Theme.mutedStrong)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Image(systemName: focused ? "xmark" : "chevron.forward")
                    .typeSymbol(.caption, weight: .semibold)
                    .foregroundStyle(Theme.mutedStrong)
                    .accessibilityHidden(true)
            }
            .padding(Spacing.row)
            .background(Theme.inset, in: RoundedRectangle(cornerRadius: Radius.card))
            .contentShape(.rect)
        }
        .buttonStyle(RowPress())
        .accessibilityIdentifier("needs-you")
        .accessibilityHint(focused ? "Show all chats" : "Show only chats waiting for your response")
        .screenGutter()
        .padding(.vertical, Spacing.snug)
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

    private var source: String {
        let provider = ProviderMark.displayName(row.session.provider)
        guard let date = parseWireTimestamp(row.session.attentionChangedAt ?? row.session.lastActivityAt) else {
            return provider
        }
        return "\(provider) · \(Self.elapsed.localizedString(for: date, relativeTo: now))"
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
                    .foregroundStyle(approval ? Theme.amber : Theme.sage)
                    .frame(width: Spacing.glyphColumn, height: Spacing.glyphColumn)
                    .background((approval ? Theme.amber : Theme.sage).opacity(0.12), in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Spacing.tight) {
                    Text(approval ? "Approval needed" : "Question")
                        .typeStyle(.caption, weight: .semibold, ink: Theme.mutedStrong)
                    Text(row.workspace.taskLabel)
                        .typeRowTitle()
                        .lineLimit(3)
                    Text(context)
                        .typeStyle(.subheadline, ink: Theme.mutedStrong)
                        .lineLimit(2)
                        .truncationMode(.middle)
                    Text(source)
                        .typeStyle(.caption, ink: Theme.mutedStrong)
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Image(systemName: "chevron.forward")
                    .typeSymbol(.caption, weight: .semibold)
                    .foregroundStyle(Theme.muted)
                    .accessibilityHidden(true)
            }
            .padding(.vertical, Spacing.row)
            .screenGutter()
            .contentShape(.rect)
        }
        .buttonStyle(RowPress())
        .accessibilityIdentifier("decision-\(row.session.id)")
        .accessibilityHint("Open chat to review the request")
    }
}
