import SwiftUI

enum TranscriptApprovalResolution: String, Encodable, Sendable {
    case approved
    case rejected
}

struct TranscriptApprovalRequest: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var sessionId: String
    var command: String
    var cwd: String
    var provider: String
    var providerInvocationId: String?
    var providerRequestId: String?
    var riskLevel: String
    var status: String
    var createdAt: String
    var resolvedAt: String?
}

struct ResolveTranscriptApprovalInput: Encodable, Sendable {
    var approvalId: String
    var status: TranscriptApprovalResolution
}

extension BridgeClient {
    func resolveTranscriptApproval(
        approvalID: String,
        resolution: TranscriptApprovalResolution
    ) async throws -> TranscriptApprovalRequest {
        try await request(
            "approvals:resolve",
            input: ResolveTranscriptApprovalInput(approvalId: approvalID, status: resolution),
            as: TranscriptApprovalRequest.self
        )
    }
}

struct TranscriptApprovalAction: Equatable, Sendable {
    struct Argument: Equatable, Sendable, Identifiable {
        var key: String
        var value: String

        var id: String { key }
    }

    var title: String
    var arguments: [Argument]
}

/// Shell commands stay intact. Provider tool requests are encoded as
/// `ToolName\n{json}`. Only scalar values describe the permission decision.
func transcriptApprovalAction(_ command: String) -> TranscriptApprovalAction {
    guard let newline = command.firstIndex(of: "\n") else {
        return TranscriptApprovalAction(title: command, arguments: [])
    }
    let title = command[..<newline].trimmingCharacters(in: .whitespacesAndNewlines)
    let rawJSON = String(command[command.index(after: newline)...])
    guard let data = rawJSON.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
        return TranscriptApprovalAction(title: command, arguments: [])
    }
    let arguments = object.keys.sorted().compactMap { key -> TranscriptApprovalAction.Argument? in
        let value = object[key]
        switch value {
        case let string as String:
            return .init(key: key, value: string)
        case let bool as Bool:
            return .init(key: key, value: bool ? "true" : "false")
        case let number as NSNumber:
            return .init(key: key, value: number.stringValue)
        case _ as NSNull:
            return .init(key: key, value: "null")
        default:
            return nil
        }
    }
    return TranscriptApprovalAction(title: title, arguments: arguments)
}

struct ApprovalLocation: Equatable, Sendable {
    let sessionID: String
    let title: String
    let checkout: String

    @MainActor
    func canRespond(in transcript: TranscriptStore) -> Bool {
        transcript.sessionID == sessionID && transcript.isLive
    }
}

extension EnvironmentValues {
    @Entry var approvalLocation: ApprovalLocation? = nil
}

struct TranscriptApprovalCard: View {
    let approval: TranscriptApproval
    var location: ApprovalLocation?
    var canReviewLive = false
    let onResolve: (TranscriptApprovalResolution) async -> Bool

    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var submitting: TranscriptApprovalResolution?
    @State private var submitted: TranscriptApprovalResolution?
    @State private var reviewing = false
    @State private var failure: String?

    private var action: TranscriptApprovalAction {
        transcriptApprovalAction(approval.command)
    }

    private var isPending: Bool { approval.status == .pending && submitted == nil }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.row) {
            let header = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Spacing.tight))
                : AnyLayout(HStackLayout(alignment: .firstTextBaseline))
            header {
                Text("Approval needed").typeSubtitle(weight: .semibold)
                    .foregroundStyle(Theme.ink)
                if !typeSize.isAccessibilitySize { Spacer(minLength: Spacing.snug) }
                if approval.riskLevel != nil { risk }
            }

            Text(action.title)
                .typeStyle(.footnote, mono: true)
                .foregroundStyle(Theme.ink)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)

            if !action.arguments.isEmpty {
                VStack(alignment: .leading, spacing: Spacing.tight) {
                    ForEach(action.arguments) { argument in
                        HStack(alignment: .firstTextBaseline, spacing: Spacing.snug) {
                            Text(argument.key)
                                .typeChip()
                                .foregroundStyle(Theme.muted)
                            Text(argument.value)
                                .typeStyle(.footnote, mono: true)
                                .foregroundStyle(Theme.ink)
                                .textSelection(.enabled)
                                .lineLimit(3)
                        }
                    }
                }
            }

            if let workingDirectory = approval.workingDirectory, !workingDirectory.isEmpty,
               !(typeSize.isAccessibilitySize && location != nil && isPending) {
                Label {
                    Text(workingDirectory).typeStyle(.caption, mono: true)
                } icon: {
                    Image(systemName: "folder").typeSymbol(.caption)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                }
                    .foregroundStyle(Theme.muted)
                    .lineLimit(typeSize.isAccessibilitySize ? 3 : 2)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
            }

            if let failure {
                Text(failure)
                    .typeStyle(.footnote)
                    .foregroundStyle(Theme.rose)
                    .accessibilityLabel("Could not send response. \(failure)")
            }

            if isPending {
                if typeSize.isAccessibilitySize, let location {
                    PrimaryButton(title: "Review") { reviewing = true }
                        .accessibilityHint("Read the full request before approving or rejecting it")
                        .sheet(isPresented: $reviewing) {
                            review(location)
                        }
                } else {
                    decisionButtons
                }
            } else {
                Label {
                    Text(statusLabel).typeStyle(.footnote, weight: .medium)
                } icon: {
                    Image(systemName: statusImage).typeSymbol(.footnote, weight: .medium)
                }
                    .foregroundStyle(statusColor)
                    .accessibilityLabel(statusLabel)
            }
        }
        .padding(Spacing.row)
        .background(Theme.raised, in: .rect(cornerRadius: Radius.card, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Command approval")
        .onChange(of: approval) { reviewing = false }
        .onChange(of: location) { reviewing = false }
    }

    private var risk: some View {
        Text(approval.riskLevel.map { "\($0.capitalized) risk" } ?? "Risk unknown")
            .typeStyle(.footnote, weight: .semibold)
            .foregroundStyle(approval.riskLevel == "high" ? Theme.rose : Theme.mutedStrong)
    }

    private var decisionButtons: some View {
        let actions = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Spacing.snug))
            : AnyLayout(HStackLayout(spacing: Spacing.snug))
        return actions {
            QuietButton(title: submitting == .rejected ? "Rejecting…" : "Reject") {
                resolve(.rejected)
            }
            .disabled(submitting != nil)

            PrimaryButton(
                title: submitting == .approved ? "Approving…" : "Approve",
                busy: submitting == .approved
            ) {
                resolve(.approved)
            }
            .disabled(submitting != nil)
        }
    }

    // The full-size request can exceed the transcript viewport on its own.
    // Keep the risk and choices together while the reader inspects the details.
    private func review(_ location: ApprovalLocation) -> some View {
        VStack(spacing: 0) {
            ScreenHeader(title: "Review") {
                Button { reviewing = false } label: {
                    Image(systemName: "xmark")
                        .typeSymbol(.body, weight: .medium)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .foregroundStyle(Theme.ink)
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                }
                .accessibilityLabel("Close")
                .disabled(submitting != nil)
            }
            .padding(.top, Spacing.row)
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.gutter) {
                    detail("Command", approval.command, mono: true)
                    if let directory = approval.workingDirectory, !directory.isEmpty {
                        detail("Directory", directory, mono: true)
                    }
                    detail("Chat", location.title)
                    detail("Workspace", location.checkout)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .screenGutter()
                .padding(.vertical, Spacing.row)
            }
            Divider()
            VStack(spacing: Spacing.snug) {
                if canReviewLive {
                    risk
                    decisionButtons
                } else {
                    Text("Reconnect to your Mac to respond.")
                        .typeStyle(.footnote)
                }
            }
            .screenGutter()
            .padding(.vertical, Spacing.row)
        }
        .background(Theme.ground)
        .interactiveDismissDisabled(submitting != nil)
        .alert("Could not send response", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK") {}
        } message: {
            Text(failure ?? "")
        }
    }

    private func detail(_ name: String, _ value: String, mono: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: Spacing.tight) {
            Text(name).typeStyle(.footnote, ink: Theme.mutedStrong)
            Text(value).typeStyle(.footnote, mono: mono)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .accessibilityElement(children: .combine)
    }

    private var statusLabel: String {
        if let submitted { return submitted == .approved ? "Approved" : "Rejected" }
        switch approval.status {
        case .approved: return "Approved"
        case .rejected: return "Rejected"
        case .cancelled: return "No longer active"
        case .blocked: return "Blocked"
        case .pending: return "Pending"
        }
    }

    private var statusImage: String {
        statusLabel == "Approved" ? "checkmark.circle.fill" : "xmark.circle.fill"
    }

    private var statusColor: Color {
        statusLabel == "Approved" ? Theme.sage : Theme.muted
    }

    private func resolve(_ resolution: TranscriptApprovalResolution) {
        guard isPending, submitting == nil, !reviewing || canReviewLive else { return }
        submitting = resolution
        failure = nil
        Task {
            let ok = await onResolve(resolution)
            if ok {
                reviewing = false
                submitted = resolution
                Haptics.success()
            } else {
                failure = "The provider did not accept the response. Try again."
                Haptics.error()
            }
            submitting = nil
        }
    }
}
