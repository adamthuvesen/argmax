import SwiftUI

struct NativeTranscriptView: View {
    let client: BridgeClient
    let onOpenFile: (String) -> Void
    let onOpenDiff: (String) -> Void
    @EnvironmentObject private var transcript: TranscriptStore
    @EnvironmentObject private var appearance: Appearance
    @EnvironmentObject private var navigator: ChatNavigator
    @Environment(\.transcriptWorkspacePath) private var workspacePath
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var following = true
    @State private var scrollRequest = 0
    @State private var departure: TranscriptDeparture?
    @State private var rowWindow = TranscriptRowWindow()
    /// Which line holds the turn's beat between calls. The cue reports it,
    /// since its own wait is what ends it, and the rows read it back out of
    /// the environment rather than taking it as a prop through every row.
    @State private var beatHolder: String?

    private var allRows: [MobileTranscriptRow] {
        MobileTranscriptRow.rows(transcript.items.filter { item in
            switch item {
            case .question, .multitask: return false
            default: return true
            }
        }, detail: appearance.chatDetail, latestTurnIsLive: sessionIsWorking)
    }

    /// The newest turn is still going, so Minimal keeps its narration on
    /// screen. The same reading `TranscriptTodoRow` takes for a live plan.
    private var sessionIsWorking: Bool {
        transcript.session?.state == .running && transcript.connection == .live
    }

    /// A steering message belongs to the active turn. Only a regular user
    /// message starts a turn and earns the transcript's top anchor.
    private var turnAnchorID: String? {
        for item in transcript.items.reversed() {
            if case .user(let message) = item, !message.isSteering { return message.id }
        }
        return nil
    }

    private var thinking: TranscriptThinking? {
        guard transcript.phase == .ready, transcript.connection == .live else { return nil }
        return transcript.thinkingStart
            ?? TranscriptThinking.current(items: transcript.items, session: transcript.session)
    }

    var body: some View {
        let isLive = transcript.phase == .ready && transcript.connection == .live && !transcript.showingCachedContent
        let allRows = allRows
        let rowIDs = allRows.map(\.id)
        let openingCount = rowWindow.isOpening ? TranscriptRowWindow.openingCount(allRows) : nil
        let bounds = rowWindow.bounds(in: rowIDs, following: following, openingCount: openingCount)
        let rows = Array(allRows[bounds])
        let latestTurnRowIDs = Set(rowIDs[(turnAnchorID.flatMap(rowIDs.lastIndex(of:)) ?? rowIDs.startIndex)...])
        return VStack(spacing: 0) {
            if case .failed(let message) = transcript.phase {
                HStack(alignment: .top, spacing: Spacing.snug) {
                    Text(message).typeStyle(.footnote).foregroundStyle(Theme.rose)
                    Spacer(minLength: 0)
                    Button("Retry") { Task { await transcript.reload() } }
                        .typeStyle(.footnote, weight: .semibold)
                        .frame(minHeight: 44)
                }
                .screenGutter()
                .accessibilityElement(children: .contain)
            }
            NativeTranscriptList(
                items: rows,
                sessionID: transcript.session?.sessionId ?? "",
                scrollRequest: scrollRequest,
                turnAnchorID: turnAnchorID,
                anchorInitialTurn: navigator.launchedSessionID != nil
                    && navigator.launchedSessionID == transcript.session?.sessionId,
                isReady: isLive,
                presentationID: appearance.tint.rawValue + appearance.bubbleTint + (workspacePath ?? "") + String(appearance.chatDetail.rawValue),
                following: $following,
                hasEarlier: bounds.lowerBound > allRows.startIndex,
                hasLater: bounds.upperBound < allRows.endIndex,
                onLoadEarlier: { rowWindow.revealEarlier(in: rowIDs) },
                onLoadLater: { rowWindow.revealLater(in: rowIDs) }
            ) { row in
                TranscriptListRow(
                    row: row,
                    inLatestTurn: latestTurnRowIDs.contains(row.id),
                    client: client,
                    onOpenFile: onOpenFile,
                    onOpenDiff: onOpenDiff,
                    onOpenSession: { navigator.awaitingSessionID = $0 }
                )
                .equatable()
            } footer: {
                TranscriptThinkingLabel(thinking: thinking, beatHolder: $beatHolder)
                    .id(thinking)
                    .padding(.vertical, Spacing.snug)
            }
            .environment(\.activityBeat, beatHolder)
            .environment(\.transcriptSessionWorking, sessionIsWorking)
            .overlay(alignment: .bottom) {
                if !typeSize.isAccessibilitySize { returnControl(rows: allRows, isLive: isLive) }
            }
            .overlay {
                if transcript.phase == .ready && rows.isEmpty {
                    Text("Send a message to start the conversation.")
                        .typeStyle(.body)
                        .foregroundStyle(Theme.muted)
                        .multilineTextAlignment(.center)
                        .screenGutter()
                        .allowsHitTesting(false)
                }
            }
            if typeSize.isAccessibilitySize {
                returnControl(rows: allRows, isLive: isLive)
            }
        }
        .onChange(of: following) { _, isFollowing in
            if isFollowing {
                departure = nil
                rowWindow.reset()
            } else {
                departure = TranscriptDeparture(sessionID: transcript.sessionID, last: allRows.last)
                rowWindow.freeze(in: rowIDs, openingCount: openingCount)
            }
        }
        .onChange(of: transcript.sessionID) { _, _ in
            departure = nil
            rowWindow.reset()
            rowWindow.beginOpening()
        }
        // The rest of the window mounts once the push has finished: laid out
        // with the first frame, it was most of the time between the tap and
        // the chat moving. Rows land above the tail while following, where
        // the bottom size-change anchor keeps what is on screen still.
        .task(id: TranscriptOpeningKey(sessionID: transcript.sessionID, hasRows: !allRows.isEmpty,
                                       opening: rowWindow.isOpening)) {
            guard rowWindow.isOpening, !allRows.isEmpty else { return }
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            rowWindow.finishOpening()
        }
        .onChange(of: appearance.chatDetail) { _, _ in
            rowWindow.reset()
            following = true
        }
        .opacity(transcript.phase == .loading ? 0 : 1)
        .allowsHitTesting(transcript.phase != .loading)
        .accessibilityHidden(transcript.phase == .loading)
        .overlay {
            if transcript.phase == .loading {
                WorkingNest(size: 24, tint: Theme.muted)
                    .accessibilityRepresentation {
                        ProgressView()
                            .accessibilityLabel("Loading chat…")
                            .accessibilityIdentifier("transcript-loading")
                    }
            }
        }
        .onChange(of: transcript.session?.sessionId) { following = true }
    }

    @ViewBuilder
    private func returnControl(rows: [MobileTranscriptRow], isLive: Bool) -> some View {
        if !following && !rows.isEmpty {
            let update = departure?.update(in: rows, session: transcript.session, isLive: isLive)
            Button {
                scrollRequest += 1
            } label: {
                Label {
                    Text(update ?? "Jump to latest")
                        .typeStyle(.footnote, weight: .medium, ink: Theme.ink)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "arrow.down").typeSymbol(.footnote, weight: .medium)
                }
                    .padding(.horizontal, Spacing.row)
                    .frame(minHeight: 44)
                    .background(Theme.raised, in: .capsule)
                    .overlay(Capsule().stroke(Theme.line, lineWidth: 1))
            }
            .buttonStyle(PressDim())
            .accessibilityLabel("Jump to latest")
            .accessibilityValue(update ?? "")
            .accessibilityHint("Scroll to the end of this chat")
            .screenGutter()
            .padding(.bottom, Spacing.snug)
        }
    }
}

private struct TranscriptOpeningKey: Equatable {
    let sessionID: String?
    let hasRows: Bool
    let opening: Bool
}

/// Equal because every input a render reads is a value, and the
/// store changes it on its own schedule. The callbacks are left out of the
/// comparison: they open screens and never shape the row. Parent state
/// changes — a scroll measurement, a keystroke in the composer — would
/// otherwise re-render every mounted row, since a closure is never equal
/// to the last one.
extension NativeTranscriptView: Equatable {
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.client === rhs.client }
}

/// One mounted transcript row. Equatable for the same reason as the view
/// above: a row is re-rendered when its content or its turn changes, not
/// whenever the list around it does.
struct TranscriptListRow: View, Equatable {
    let row: MobileTranscriptRow
    let inLatestTurn: Bool
    let client: BridgeClient
    let onOpenFile: (String) -> Void
    let onOpenDiff: (String) -> Void
    let onOpenSession: (String) -> Void

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.row == rhs.row && lhs.inLatestTurn == rhs.inLatestTurn && lhs.client === rhs.client
    }

    var body: some View {
        MobileTranscriptRowView(row: row) { item in
            TranscriptContentRow(item: item, client: client,
                                 onOpenFile: onOpenFile, onOpenDiff: onOpenDiff,
                                 onOpenSession: onOpenSession)
        }
        .padding(.vertical, row.verticalPadding)
        .environment(\.transcriptRowInLatestTurn, inLatestTurn)
    }
}

/// Remember the end of the chat when the reader scrolled away. Row counts
/// also grow when older history loads, so use identity and the streamed
/// reply's length. This keeps no message text and never changes the scroll.
struct TranscriptDeparture {
    private let sessionID: String
    private let lastID: String
    private let replyBytes: Int?

    init?(sessionID: String?, last: MobileTranscriptRow?) {
        guard let sessionID, let last else { return nil }
        self.sessionID = sessionID
        // Grouping can move a thought or tool into a differently named
        // activity row. The underlying item survives that change.
        switch last {
        case .item(let item): lastID = item.id
        case .activity(let items):
            guard let id = items.last?.id else { return nil }
            lastID = id
        }
        if case .item(.assistant(let reply)) = last {
            replyBytes = reply.text.utf8.count
        } else {
            replyBytes = nil
        }
    }

    func update(in rows: [MobileTranscriptRow], session: NativeSession?, isLive: Bool) -> String? {
        guard isLive, let session, session.sessionId == sessionID, let last = rows.last else { return nil }
        switch last {
        case .item(.approval(let approval)) where session.attention == .approvalNeeded && approval.status == .pending:
            return "Approval needed"
        case .item(.assistant(let reply)):
            if last.id == lastID {
                guard let replyBytes, reply.text.utf8.count > replyBytes else { return nil }
                return "Reply updated"
            }
            // A reloaded or cleared history can have an entirely new tail.
            guard rows.dropLast().reversed().contains(where: { row in
                switch row {
                case .item(let item): return item.id == lastID
                case .activity(let items): return items.contains { $0.id == lastID }
                }
            }) else { return nil }
            return "New reply"
        default:
            return nil
        }
    }
}

/// The exact-height transcript stack stays eager, but only for the rows near
/// the reader. Stable boundary ids keep live output from moving a detached
/// history window, while fixed-size steps let either edge page through rows
/// already projected by `TranscriptStore`.
///
/// Every mounted row is laid out, shaped, and drawn whether it is on screen
/// or not, so the window is the cost of opening a chat: 120 rows held the
/// main thread for 1.2 s opening a 94-row chat on the simulator, 32 rows
/// for 0.4 s. A reader heading into history is paged in well before the
/// window's edge (`NativeTranscriptList.requestWindowPage`).
struct TranscriptRowWindow: Equatable {
    static let capacity = 32
    static let step = 16

    private var firstID: String?
    private var lastID: String?
    /// A chat just opened mounts only the rows its first screens need.
    private(set) var isOpening = true

    /// About three screens of the newest rows, from their text: enough that
    /// the opening frame fills the viewport and the rest can land above it.
    static func openingCount(_ rows: [MobileTranscriptRow], height target: CGFloat = 2_600) -> Int {
        var height: CGFloat = 0
        var count = 0
        for row in rows.reversed() where height < target && count < capacity {
            count += 1
            height += estimatedHeight(row)
        }
        return max(count, min(rows.count, 8))
    }

    private static func estimatedHeight(_ row: MobileTranscriptRow) -> CGFloat {
        guard case .item(let item) = row else { return 44 }
        switch item {
        case .user(let message), .assistant(let message):
            let lines = message.text.split(separator: "\n", omittingEmptySubsequences: false)
                .reduce(0) { $0 + max(1, ($1.count + 37) / 38) }
            return CGFloat(lines) * 22 + 24
        default:
            return 44
        }
    }

    mutating func beginOpening() { isOpening = true }
    mutating func finishOpening() { isOpening = false }

    func bounds(in ids: [String], following: Bool, openingCount: Int? = nil) -> Range<Int> {
        guard !ids.isEmpty else { return 0..<0 }
        if following { return tailBounds(in: ids, count: isOpening ? openingCount : nil) }

        let first = firstID.flatMap { ids.firstIndex(of: $0) }
        let last = lastID.flatMap { ids.firstIndex(of: $0) }.map { $0 + 1 }
        switch (first, last) {
        case let (.some(lower), .some(upper)) where lower < upper:
            return lower..<upper
        case let (_, .some(upper)):
            return max(ids.startIndex, upper - Self.capacity)..<upper
        case let (.some(lower), _):
            return lower..<min(ids.endIndex, lower + Self.capacity)
        default:
            return tailBounds(in: ids)
        }
    }

    /// A reader leaving the tail keeps what is mounted, the opening rows
    /// included, and pages from there.
    mutating func freeze(in ids: [String], openingCount: Int? = nil) {
        set(bounds: tailBounds(in: ids, count: isOpening ? openingCount : nil), ids: ids)
        isOpening = false
    }

    mutating func revealEarlier(in ids: [String]) {
        let current = bounds(in: ids, following: false)
        let lower = max(ids.startIndex, current.lowerBound - Self.step)
        set(bounds: lower..<min(ids.endIndex, lower + Self.capacity), ids: ids)
    }

    mutating func revealLater(in ids: [String]) {
        let current = bounds(in: ids, following: false)
        let upper = min(ids.endIndex, current.upperBound + Self.step)
        set(bounds: max(ids.startIndex, upper - Self.capacity)..<upper, ids: ids)
    }

    mutating func reset() {
        firstID = nil
        lastID = nil
    }

    private func tailBounds(in ids: [String], count: Int? = nil) -> Range<Int> {
        max(ids.startIndex, ids.endIndex - min(count ?? Self.capacity, Self.capacity))..<ids.endIndex
    }

    private mutating func set(bounds: Range<Int>, ids: [String]) {
        firstID = bounds.isEmpty ? nil : ids[bounds.lowerBound]
        lastID = bounds.isEmpty ? nil : ids[bounds.upperBound - 1]
    }
}

struct TranscriptContentRow: View {
    let item: TranscriptItem
    let client: BridgeClient
    let onOpenFile: (String) -> Void
    var onOpenDiff: ((String) -> Void)? = nil
    var onOpenSession: ((String) -> Void)?
    @Environment(\.transcriptSessionWorking) private var sessionWorking
    @Environment(\.transcriptRowInLatestTurn) private var inLatestTurn

    var body: some View {
        switch item {
        case .visualization(let visualization):
            TranscriptVisualizationCard(sessionID: visualization.sessionID,
                                        reference: .artifact(visualization.artifactID),
                                        title: visualization.title, summary: visualization.summary, format: visualization.format, client: client)
        case .user(let message), .assistant(let message):
            TranscriptMessageRow(message: message, client: client, onOpenFile: onOpenFile)
        case .thought(let thought):
            TranscriptThoughtRow(thought: thought, client: client, onOpenFile: onOpenFile)
        case .tools(let group):
            TranscriptToolsRow(group: group, onOpenFile: onOpenFile, onOpenDiff: onOpenDiff)
        case .todo(let list):
            // A plan is live while its turn is the latest one, which is
            // what the row's latest-turn flag already says: no regular
            // prompt follows it.
            TranscriptTodoRow(list: list, running: sessionWorking && inLatestTurn)
        case .notice(let notice):
            Text(notice.text)
                .typeStyle(.footnote)
                .foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity, alignment: .center)
        case .error(let error):
            TranscriptErrorRow(error: error)
        case .question:
            EmptyView()
        case .approval, .agents, .multitask:
            TranscriptInteractiveRow(item: item, client: client,
                                     onOpenFile: onOpenFile,
                                     onOpenSession: onOpenSession)
        }
    }
}

private struct TranscriptErrorRow: View {
    let error: TranscriptError
    @State private var expanded = false

    var body: some View {
        if let summary = error.compactSummary {
            DisclosureGroup(isExpanded: $expanded) {
                Text(error.message)
                    .textSelection(.enabled)
                    .typeStyle(.footnote)
                    .foregroundStyle(Theme.rose)
                    .padding(.bottom, Spacing.snug)
            } label: {
                Label {
                    Text(summary).typeStyle(.footnote)
                } icon: {
                    Image(systemName: "info.circle").typeSymbol(.footnote)
                }
                .foregroundStyle(Theme.muted)
            }
            .disclosureGroupStyle(TranscriptDisclosureStyle(minHeight: 44))
        } else {
            Label {
                Text(error.message).textSelection(.enabled).typeStyle(.footnote)
            } icon: {
                Image(systemName: "exclamationmark.circle").typeSymbol(.footnote)
            }
            .foregroundStyle(Theme.rose)
            .padding(Spacing.row)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.rose.opacity(0.08), in: .rect(cornerRadius: Radius.control))
        }
    }
}

struct TranscriptComposerFloor: View {
    let workspaceID: String
    /// Full height of the screen the floor sits in, measured outside the safe
    /// area insets so it does not move when the dock grows.
    let screenHeight: CGFloat
    @Binding var draft: String
    @Binding var focusRequest: Int
    @EnvironmentObject private var transcript: TranscriptStore
    @StateObject private var interactions: TranscriptInteractionCoordinator
    @State private var dismissed: Set<String> = []
    @State private var dockHeight: CGFloat = 0

    init(workspaceID: String, client: BridgeClient, screenHeight: CGFloat,
         draft: Binding<String>, focusRequest: Binding<Int>) {
        self.workspaceID = workspaceID
        self.screenHeight = screenHeight
        _draft = draft
        _focusRequest = focusRequest
        _interactions = StateObject(wrappedValue: TranscriptInteractionCoordinator(client: client))
    }

    /// The dock keeps its slot at the bottom but may grow up over most of the
    /// screen, so a question with long options is read in place instead of
    /// scrolled inside a short window. A peek of the transcript stays above it.
    private var dockCeiling: CGFloat {
        screenHeight > 0 ? screenHeight * 0.72 : 380
    }

    private var question: TranscriptQuestionCard? {
        transcript.items.reversed().compactMap { item in
            guard case .question(let card) = item, card.isOutstanding,
                  !dismissed.contains(card.id) else { return nil }
            return card
        }.first
    }

    var body: some View {
        VStack(spacing: 0) {
            if let question {
                ScrollViewReader { scroll in
                    ScrollView {
                        TranscriptQuestionDock(card: question, onAnswer: { response in
                            guard let context = sendContext else { return false }
                            let sent = await interactions.answerQuestion(
                                response,
                                card: question,
                                context: context
                            )
                            if sent {
                                dismissed.insert(question.id)
                                await transcript.reload()
                            }
                            return sent
                        }, onDismiss: {
                            guard let context = sendContext else { return false }
                            let resolved = await interactions.dismissQuestion(card: question, context: context)
                            if resolved {
                                dismissed.insert(question.id)
                                await transcript.reload()
                                focusRequest += 1
                            }
                            return resolved
                        }, onOtherFocus: {
                            withAnimation(.easeOut(duration: 0.2)) {
                                scroll.scrollTo(question.id, anchor: .bottom)
                            }
                        })
                        .id(question.id)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { dockHeight = $0 }
                    }
                    // maxHeight, not height: the scroll view is greedy, so it takes
                    // the question's own height, and gives the space back when the
                    // keyboard leaves it less room than that.
                    .frame(maxHeight: min(dockHeight > 0 ? dockHeight : dockCeiling, dockCeiling))
                    .scrollBounceBehavior(.basedOnSize)
                }
                if let failure = interactions.failure {
                    Text(failure).typeStyle(.footnote).foregroundStyle(Theme.rose).screenGutter()
                }
            }
            // Keep the composer mounted while a question occupies its slot.
            // A draft, image selection, or model choice must survive dismissal.
            TranscriptComposer(workspaceID: workspaceID, input: $draft,
                               focusRequest: focusRequest, isObscured: question != nil)
                .frame(height: question == nil ? nil : 0)
                .clipped()
                .opacity(question == nil ? 1 : 0)
                .allowsHitTesting(question == nil)
                .accessibilityHidden(question != nil)
        }
    }

    private var sendContext: TranscriptSendContext? {
        guard let composer = transcript.composer else { return nil }
        return TranscriptSendContext(
            sessionID: composer.sessionId,
            provider: composer.provider,
            modelLabel: composer.modelLabel,
            modelID: composer.modelId,
            reasoningEffort: composer.effort,
            isRunning: composer.running
        )
    }
}
