import Combine
import SwiftUI

/// The chat list: the app's root screen and the only place a chat is opened
/// from.
///
/// Pinned, Priority, then the desktop's recency buckets, grouped by
/// `ChatSections.swift`, which ports the desktop's rules rather than
/// inventing phone ones. The rows are the web list redrawn: the same
/// information, our own type and surfaces, and none of `List`'s stock cell
/// chrome. See the design brief in `docs/plan/hybrid-native-phone.md`.
struct ChatListView: View {
    /// The way out of a pairing the host has stopped honouring. Owned by
    /// `RootView`, which is what actually clears the keychain.
    let onPairAgain: () -> Void

    @Environment(\.dynamicTypeSize) private var listTypeSize
    @EnvironmentObject private var store: DashboardStore
    /// Where a tapped notification lands. The list owns the path, so it is
    /// the only screen that can act on one.
    @EnvironmentObject private var push: PushDelegate
    @EnvironmentObject private var appearance: Appearance
    /// A row is a button, not a `NavigationLink` — a link inside a list
    /// draws a disclosure chevron and there is no way to ask it not to — so
    /// the stack's path is held here and pushed by hand. Settings rides the
    /// same stack, hence `NavigationPath` rather than `[ChatRow]`.
    @State private var path = NavigationPath()
    /// Where a screen deeper in the stack asks for a chat to be started or
    /// opened. The list owns the path and the sheet, so it owns both intents.
    @StateObject private var navigator = ChatNavigator()
    @EnvironmentObject private var rowActions: ChatRowActionCenter
    @State private var showingDecisions = false
    /// Stable session ids connect each visible row to the transcript it
    /// opens. The system owns the animation and its interactive reversal.
    @Namespace private var chatTransitions
    /// The sections folded shut, by id, comma-joined. Per phone, like the
    /// appearance settings: a fold is how this reader skims this list.
    @AppStorage(collapsedChatSectionsKey) private var collapsedSectionIDs = ""

    /// The Priority section ages rows out thirty minutes after their last
    /// message, and the times on the right go stale at about the same rate.
    /// One tick moves both.
    private let clock = Timer.publish(every: 60, on: .main, in: .common).autoconnect()

    var body: some View {
        NavigationStack(path: $path) {
            ZStack(alignment: .top) {
                Theme.ground.ignoresSafeArea()
                Group {
                    if let placeholder {
                        placeholderView(placeholder)
                    } else {
                        list
                    }
                }
                .screenHeaderBar { header }
                // At accessibility sizes the floating button can cover the
                // only visible status or branch. Reserve its space below.
                .padding(.bottom, listTypeSize.isAccessibilitySize ? newChatDiameter + Spacing.snug : 0)
            }
            .overlay(alignment: .bottomTrailing) { newChatButton }
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: ChatRow.self) { row in
                TranscriptScreen(row: row)
                    .navigationTransition(.zoom(sourceID: row.session.id, in: chatTransitions))
            }
            .navigationDestination(for: NewChatRequest.self) { request in
                NewChatSheet(
                    store: store,
                    client: store.client,
                    preselectedProjectID: request.projectID,
                    branchFromWorkspaceID: request.workspaceID,
                    onLaunched: { workspace, session in
                        navigator.launchedSessionID = session.id
                        // The launch answered with the rows themselves, so
                        // the chat takes the form's place in one update:
                        // seeding them means the row exists now, and
                        // swapping the top of the path never shows the list
                        // between the two screens.
                        store.ingest(delta: DashboardDelta(workspaces: [workspace], sessions: [session]))
                        guard let row = store.row(forSessionID: session.id) else {
                            // Grouping kept it off the list. Fall back to
                            // waiting for the host's own row rather than
                            // stranding the reader on the form.
                            if !path.isEmpty { path.removeLast() }
                            navigator.awaitingSessionID = session.id
                            return
                        }
                        if !path.isEmpty { path.removeLast() }
                        path.append(row)
                    }
                )
            }
            .navigationDestination(for: SettingsRoute.self) { _ in
                SettingsScreen(
                    host: store.client.socketURL.host() ?? "your Mac",
                    onPairAgain: onPairAgain,
                    onBack: { path.removeLast() }
                )
            }
            .navigationDestination(for: InsightsRoute.self) { _ in
                InsightsScreen(onBack: { path.removeLast() })
            }
            .navigationDestination(for: ArcRoute.self) { route in
                ArcScreen(
                    route: route,
                    client: store.client,
                    onBack: { path.removeLast() },
                    onOpenSession: { sessionID in
                        if let row = store.row(forSessionID: sessionID) { path.append(row) }
                    }
                )
            }
            .reviewDestinations(store: store, onPop: { path.removeLast() })
        }
        .environmentObject(navigator)
        .onReceive(clock) { _ in store.refreshClock() }
        // Outside the stack, so a sheet asked for from a transcript covers
        // the transcript rather than opening behind it.
        // A page, not a sheet: the request is pushed like any other screen, and
        // the chat it starts replaces it at the top of the stack.
        .onChange(of: navigator.newChat) { _, request in
            guard let request else { return }
            navigator.newChat = nil
            path.append(request)
        }
        // Review owns the selected file tab and its return to the file list.
        .onChange(of: navigator.review) { _, route in
            guard let route else { return }
            navigator.review = nil
            path.append(route)
        }
        .onChange(of: store.sections) { openWhenReady() }
        .onChange(of: navigator.awaitingSessionID) { openWhenReady() }
        .onChange(of: push.tappedSessionID) { openTappedNotification() }
        // A tap on the lock screen launches the app and is delivered before
        // any of this exists, so the value is read once on the way in as
        // well as watched.
        .task { openTappedNotification() }
        .task { await openReviewFromLaunch() }
    }

    // MARK: - Header

    private var header: some View {
        ChatListHeader(
            host: MacName.from(host: store.client.socketURL.host()),
            connection: store.connection,
            saved: store.isCachedSnapshot,
            failed: store.loadFailure != nil,
            insights: { path.append(InsightsRoute.root) },
            settings: { path.append(SettingsRoute.root) }
        )
    }

    // MARK: - New chat

    private let newChatDiameter: CGFloat = 56

    /// The one primary action on this screen, where a thumb rests. Inverse of
    /// the ground — cream on dark, near-black on light — rather than the
    /// accent, so the running nests stay the only orange in the list. The
    /// glyph is the desktop's "New chat here" (`SquarePen`): a plus adds a
    /// thing to a list, and this opens a sheet you write in.
    private var newChatButton: some View {
        Button {
            navigator.newChat = NewChatRequest()
        } label: {
            Image(systemName: "square.and.pencil")
                .typeSymbol(size: 22, weight: .medium)
                .foregroundStyle(Theme.ground)
                .frame(width: newChatDiameter, height: newChatDiameter)
                .background(Theme.ink, in: Circle())
                .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("New chat")
        .padding(.trailing, Spacing.gutter)
        // Sits close to the home indicator; the safe area already keeps it clear.
        .padding(.bottom, Spacing.snug)
    }

    // MARK: - The list

    private var list: some View {
        // `List`, not a `LazyVStack`: swipe actions, row recycling over a
        // hundred chats, and the context-menu lift are the platform's and
        // are worth having. Everything it would otherwise draw — background,
        // separators, cell insets, selection — is turned off below.
        List {
            if showingDecisions || !store.sections.decisions.isEmpty {
                ChatAttentionFilter(
                    requests: store.sections.decisions,
                    focused: showingDecisions,
                    saved: store.connection != .live || store.isCachedSnapshot || store.loadFailure != nil,
                    toggle: { showingDecisions.toggle() }
                )
                .plainRow()
            }
            if showingDecisions {
                ForEach(store.sections.decisions, id: \.session.id) { row in
                    ChatDecisionRow(row: row, now: store.now) { path.append(row) }
                        .matchedTransitionSource(id: row.session.id, in: chatTransitions)
                        .plainRow()
                }
            } else {
                arcsSection
                section("Pinned", id: "pinned", rows: store.sections.pinned)
                section("Priority", id: "priority", rows: store.sections.priority)
                ForEach(store.dateGroups) { group in
                    section(group.label, id: group.id, rows: group.rows)
                }
            }
            // Let the last row clear the floating New chat button.
            if !listTypeSize.isAccessibilitySize {
                Color.clear.frame(height: newChatDiameter + 2 * Spacing.snug).plainRow()
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Theme.ground)
        .environment(\.defaultMinListRowHeight, 0)
        .scrollDismissesKeyboard(.immediately)
        .refreshable { await store.reload() }
        .chatRowActionPresentations(rowActions)
    }

    /// Live arcs, above everything else: an arc is not a chat but the work a
    /// set of chats belongs to, and the one to three in flight are what a
    /// phone checks on. Done arcs stay on the Mac. See docs/arcs.md.
    @ViewBuilder
    private var arcsSection: some View {
        let arcs = liveArcs(store.snapshot.arcs)
        if appearance.showArcs, !arcs.isEmpty {
            Group {
                heading("Arcs", id: "arcs", count: arcs.count)
                ForEach((isCollapsed("arcs") ? [] : arcs), id: \.id) { arc in
                    ArcListRow(
                        arc: arc,
                        sessions: store.snapshot.sessions.filter { $0.arcId == arc.id },
                        now: store.now
                    ) {
                        path.append(ArcRoute(arcID: arc.id))
                    }
                    .plainRow()
                }
            }
        }
    }

    /// A heading and its rows, all of them ordinary rows.
    ///
    /// Not `Section(header:)`: a plain list pins its section headers, so
    /// "Priority · 3" stayed welded under our own header while the chats it
    /// counted scrolled away beneath it — two stacked headers, and a count
    /// that no longer described what was on screen. The heading is content,
    /// so it scrolls with the content.
    @ViewBuilder
    private func section(_ label: String, id: String, rows: [ChatRow]) -> some View {
        if !rows.isEmpty {
            Group {
                heading(label, id: id, count: rows.count)
                ForEach(isCollapsed(id) ? [] : rows) { row in
                    ChatListRow(row: row, now: store.now) { path.append(row) }
                    .chatRowActions(
                        row,
                        center: rowActions,
                        onFork: { navigator.awaitingSessionID = $0 },
                        onNewChatHere: { navigator.newChat = NewChatRequest(workspaceID: $0.workspace.id) }
                    )
                    .matchedTransitionSource(id: row.session.id, in: chatTransitions)
                    .plainRow()
                }
            }
        }
    }

    private func isCollapsed(_ id: String) -> Bool {
        collapsedChatSections(from: collapsedSectionIDs).contains(id)
    }

    private func heading(_ label: String, id: String, count: Int) -> some View {
        SectionHeading(label: label, count: count, collapsed: isCollapsed(id)) {
            withAnimation(.easeOut(duration: 0.2)) {
                collapsedSectionIDs = toggleCollapsedChatSection(id, in: collapsedSectionIDs)
            }
        }
        .plainRow()
    }

    // MARK: - Opening what was just started

    /// A fork answers with a session id whose row arrives a moment later on a
    /// `dashboard:delta`. Push as soon as it does. A launch does not come
    /// through here: it carries its own rows, so it opens straight away.
    private func openWhenReady() {
        guard let wanted = navigator.awaitingSessionID else { return }
        guard let row = store.row(forSessionID: wanted) else { return }
        navigator.awaitingSessionID = nil
        // Already reading it — the deferred push below is slow enough that
        // the row can be tapped by hand while it sleeps, and a second copy
        // of the screen you are looking at is not what either intent asked
        // for. Same rule as `openTappedNotification`.
        guard push.openSessionID != wanted else { return }
        // Do not wait for an in-flight pop. Fluid navigation coordinates a
        // new push with the transition already running.
        path.append(row)
    }

    /// A tapped notification names a chat (`sessionId` in the payload). It
    /// opens the way a fork does — the id waits in the navigator until the
    /// row for it is in the snapshot — so a cold launch from the lock screen
    /// lands on the chat rather than on the list.
    /// `-argmax-open-review <workspace id>`, optionally with
    /// `-argmax-open-file <path>` or `-argmax-open-diff <path>`, opens the
    /// review surface at launch.
    ///
    /// Debug builds only, and the same family as `-argmax-unpaired` and
    /// `-argmax-pair`. A simulator cannot be tapped from a script — a custom
    /// URL raises a system alert that only a hand can answer — so without a
    /// way in, the screens that need a real checkout behind them could only
    /// ever be reviewed from fixtures. See ios/Argmax/README.md.
    private func openReviewFromLaunch() async {
        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        func value(_ flag: String) -> String? {
            guard let index = arguments.firstIndex(of: flag),
                  arguments.index(after: index) < arguments.endIndex
            else { return nil }
            return arguments[arguments.index(after: index)]
        }
        if let sessionID = value("-argmax-open-session") {
            navigator.awaitingSessionID = sessionID
            openWhenReady()
            return
        }
        guard let workspaceID = value("-argmax-open-review") else { return }
        // The snapshot is a round trip behind the first paint, and the route
        // resolves against it.
        for _ in 0..<40 where !store.snapshot.workspaces.contains(where: { $0.id == workspaceID }) {
            try? await Task.sleep(for: .milliseconds(250))
        }
        guard path.isEmpty else { return }
        path.append(ReviewRoute(workspaceID: workspaceID, filePath: value("-argmax-open-file")))
        if value("-argmax-open-file") == nil, let filePath = value("-argmax-open-diff") {
            path.append(ReviewDetail.diff(
                workspaceID: workspaceID,
                path: filePath,
                scope: ReviewScope(
                    rawValue: UserDefaults.standard.string(forKey: "argmax.review.scope") ?? ""
                ) ?? .branch
            ))
        }
        #endif
    }

    private func openTappedNotification() {
        guard let sessionID = push.tappedSessionID else { return }
        push.tappedSessionID = nil
        // Already reading it. Pushing a second copy of the screen you are
        // looking at is the one outcome a tap must not have.
        guard push.openSessionID != sessionID else { return }
        path = NavigationPath()
        navigator.awaitingSessionID = sessionID
        openWhenReady()
    }

    // MARK: - Full-screen states
    //
    // One mark, one line, one action.

    private var placeholder: ChatListPlaceholder? {
        let hasVisibleArcs = appearance.showArcs && !liveArcs(store.snapshot.arcs).isEmpty
        return chatListPlaceholder(
            connection: store.connection,
            hasRows: !store.sections.isEmpty || hasVisibleArcs,
            loadedOnce: store.loadedOnce,
            failed: store.loadFailure != nil
        )
    }

    @ViewBuilder
    private func placeholderView(_ placeholder: ChatListPlaceholder) -> some View {
        switch placeholder {
        case .connecting:
            // No copy: this state lasts about a second on a live pairing,
            // and a sentence that flashes is worse than nothing.
            WorkingNest(size: 24, tint: Theme.muted)
                .accessibilityLabel("Connecting…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .noChats:
            EmptyState(message: "No chats yet.", action: ("Start one", { navigator.newChat = NewChatRequest() }))
        case .unreachable:
            EmptyState(
                mark: .glyph("wifi.exclamationmark"),
                message: "Can’t reach your Mac.",
                action: ("Retry", { store.resume() })
            )
        case .unauthorized:
            EmptyState(
                mark: .glyph("lock.slash"),
                message: "This pairing has expired.",
                action: ("Pair again", onPairAgain)
            )
        }
    }
}

/// Two intents a pushed screen can raise that only the list can act on:
/// open a chat that does not exist yet, and start one.
///
/// A transcript can fork itself and can start a chat beside itself, but the
/// navigation path and the sheet both belong to the list. Rather than
/// threading two closures through `navigationDestination`, both sides write
/// here.
@MainActor
final class ChatNavigator: ObservableObject {
    /// A chat that has just been launched or forked, waiting for the row the
    /// host will send back so the stack has something to push.
    @Published var awaitingSessionID: String?
    @Published var launchedSessionID: String?
    @Published var newChat: NewChatRequest?
    /// The review surface a transcript asked for: its Changes button, a file
    /// reference, or an edit activity that opens a diff.
    @Published var review: ReviewRoute?
}

/// What "+" and "New chat here" open, as one value so there is one sheet.
struct NewChatRequest: Identifiable, Hashable {
    var projectID: String?
    var workspaceID: String?

    var id: String { "\(projectID ?? "-")/\(workspaceID ?? "-")" }
}

/// Settings is a screen on the same stack as a chat, not a sheet: it has a
/// back chevron and its own header like everything else here.
enum SettingsRoute: Hashable {
    case root
}

/// Insights (Usage + Activity) rides the same stack for the same reason:
/// a pushed page with a back chevron, warmed by `RootView` like plan limits.
enum InsightsRoute: Hashable {
    case root
}

extension View {
    /// A `List` row with every piece of the platform's cell chrome off.
    func plainRow() -> some View {
        listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            .listRowBackground(Theme.ground)
    }
}

/// Where the folded sections live in `UserDefaults`.
let collapsedChatSectionsKey = "argmax.chatList.collapsedSections"

/// The folded section ids in their stored form, a comma-joined string, which
/// `@AppStorage` can hold without a custom encoding.
func collapsedChatSections(from stored: String) -> Set<String> {
    Set(stored.split(separator: ",").map(String.init))
}

func toggleCollapsedChatSection(_ id: String, in stored: String) -> String {
    var ids = collapsedChatSections(from: stored)
    if ids.remove(id) == nil { ids.insert(id) }
    return ids.sorted().joined(separator: ",")
}

private struct SectionHeading: View {
    let label: String
    let count: Int
    let collapsed: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: Spacing.snug) {
                Text(label)
                    .typeStyle(.subheadline, weight: .semibold, ink: Theme.ink)
                Text(count, format: .number)
                    .typeStyle(.footnote, ink: Theme.mutedStrong)
                Spacer(minLength: 0)
                Image(systemName: collapsed ? "chevron.forward" : "chevron.down")
                    .typeSymbol(.caption, weight: .semibold)
                    .foregroundStyle(Theme.mutedStrong)
                    .accessibilityHidden(true)
            }
            .screenGutter()
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(RowPress())
        .accessibilityLabel("\(label), \(count)")
        .accessibilityValue(collapsed ? "Collapsed" : "Expanded")
        .accessibilityAddTraits(.isHeader)
        .padding(.top, Spacing.snug)
    }
}

// MARK: - Row

/// What a row says about itself in the trailing column, or nothing.
///
/// Attention comes from `ChatSections`, which has already dropped the reasons
/// that were dismissed or have aged out — so a label here means the claim is
/// live, not merely that it once was.
enum ChatRowAttention: Hashable {
    case needsYou
    case blocked
    case failed
    case done

    init?(_ attention: AttentionState?) {
        switch attention {
        case .approvalNeeded, .questionAsked: self = .needsYou
        case .blocked: self = .blocked
        case .failed: self = .failed
        case .reviewReady: self = .done
        case .normal, .unknown, .none: return nil
        }
    }

    var label: String {
        switch self {
        case .needsYou: return "Needs you"
        case .blocked: return "Blocked"
        case .failed: return "Failed"
        case .done: return "Done"
        }
    }

    /// Attention's own three, never the accent: the accent is the running
    /// mark and the primary button, and a list where everything is orange
    /// ranks nothing.
    var color: Color {
        switch self {
        case .needsYou, .blocked: return Theme.amber
        case .failed: return Theme.rose
        case .done: return Theme.sage
        }
    }
}

struct ChatListRow: View {
    let row: ChatRow
    /// The store's clock, so every row on screen ages against one instant.
    let now: Date
    let open: () -> Void

    /// Settings → Appearance controls the leading glyph, keeping running
    /// chats visible even when custom icons are hidden.
    @Environment(\.chatIcons) private var chatIcons
    @Environment(\.providerMarks) private var providerMarks
    /// The branch is drawn inside a concatenated `Text`, which takes a `Font`
    /// rather than a view modifier — so this row resolves the face itself.
    @Environment(\.typeScale) private var typeScale

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var titleLineHeight: CGFloat = 22

    var body: some View {
        Button(action: open) {
            HStack(alignment: .top, spacing: Spacing.row) {
                let glyph = ChatRowGlyph(row: row, chatIcons: chatIcons, providerMarks: providerMarks)
                if glyph != .empty {
                    ChatRowGlyphView(glyph: glyph, size: 16)
                        .frame(width: Spacing.gutter, height: titleLineHeight)
                }
                VStack(alignment: .leading, spacing: Spacing.tight) {
                    HStack(alignment: .firstTextBaseline, spacing: Spacing.snug) {
                        Text(row.workspace.taskLabel)
                            .typeRowTitle()
                            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                        if !typeSize.isAccessibilitySize {
                            Spacer(minLength: 0)
                            elapsed
                        }
                    }
                    HStack(spacing: Spacing.snug) {
                        subtitle
                        if let arcName = row.arcName {
                            Image(systemName: "point.3.connected.trianglepath.dotted")
                                .typeSymbol(.caption2, weight: .medium)
                                .foregroundStyle(Theme.mutedStrong)
                                .accessibilityLabel("Part of arc \(arcName)")
                        }
                        if !typeSize.isAccessibilitySize {
                            Spacer(minLength: 0)
                            attention
                        }
                    }
                    if typeSize.isAccessibilitySize {
                        HStack(spacing: Spacing.row) {
                            elapsed
                            attention
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, Spacing.row)
            .screenGutter()
            .contentShape(.rect)
        }
        .buttonStyle(RowPress())
    }

    private var elapsed: some View {
        Text(compactElapsed(since: lastActivity, now: now))
            .typeStyle(.caption, ink: Theme.mutedStrong)
            .monospacedDigit()
            .fixedSize()
            .accessibilityLabel(spokenElapsed)
    }

    @ViewBuilder private var attention: some View {
        if let state = ChatRowAttention(row.attention) {
            HStack(spacing: Spacing.tight) {
                Circle().fill(state.color).frame(width: 6, height: 6).accessibilityHidden(true)
                Text(state.label)
                    .typeStyle(.caption, weight: .semibold, ink: Theme.mutedStrong)
            }
            .layoutPriority(1)
        }
    }

    /// Project · branch, as one string so the tail truncates the branch
    /// first — the project is what tells you where you are.
    ///
    /// Only an isolated workspace names its branch. A shared checkout is on
    /// whatever the main checkout is on, and a side chat's is an app-owned
    /// scratch repo's `main`: a column of "· main" that means nothing and
    /// costs the title its room.
    private var subtitle: some View {
        var text = Text(row.projectName ?? "")
        if showsBranch {
            let separator = row.projectName == nil ? "" : " · "
            text = text + Text(separator) + Text(row.workspace.branch).font(typeScale.font(.caption, mono: true))
        }
        return text
            .typeSubtitle(ink: Theme.mutedStrong)
            .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
            .truncationMode(.tail)
    }

    private var showsBranch: Bool {
        row.workspace.kind == .git && !row.workspace.sharedWorkspace && !row.workspace.branch.isEmpty
    }

    private var lastActivity: Date? {
        parseWireTimestamp(row.session.lastActivityAt)
    }

    private var spokenElapsed: String {
        guard let lastActivity else { return "" }
        return Self.spoken.localizedString(for: lastActivity, relativeTo: now)
    }

    private static let spoken: RelativeDateTimeFormatter = {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        return formatter
    }()
}

/// "now", "3m", "2h", "4d", "6w" — no "ago", because the column it sits in is
/// only ever the past and the characters it saves are the title's.
func compactElapsed(since date: Date?, now: Date) -> String {
    guard let date else { return "" }
    let elapsed = now.timeIntervalSince(date)
    switch elapsed {
    // A clock that has drifted the other way still has to say something.
    case ..<60: return "now"
    case ..<3600: return "\(Int(elapsed / 60))m"
    case ..<86_400: return "\(Int(elapsed / 3600))h"
    case ..<604_800: return "\(Int(elapsed / 86_400))d"
    default: return "\(Int(elapsed / 604_800))w"
    }
}

#if DEBUG

#Preview("Rows") {
    List {
        Section {
            ChatListRow(row: .preview(label: "Wire the review screen", running: true), now: .now) {}
                .plainRow()
            // Running with an icon colour: the nest takes the colour, and the
            // icon waits until the turn ends.
            ChatListRow(
                row: .preview(
                    label: "Port the effort dial to the phone",
                    running: true,
                    icon: "Gauge",
                    iconColor: "violet"
                ),
                now: .now
            ) {}
            .plainRow()
            ChatListRow(
                row: .preview(label: "Rewrite the release notes", icon: "Newspaper", iconColor: "amber"),
                now: .now
            ) {}
            .plainRow()
            ChatListRow(
                row: .preview(
                    label: "Fix the keyboard inset on the composer",
                    provider: "codex",
                    attention: .approvalNeeded
                ),
                now: .now
            ) {}
            .plainRow()
            ChatListRow(
                row: .preview(label: "Bump the Rust toolchain", provider: "grok", attention: .failed),
                now: .now
            ) {}
            .plainRow()
        }
        Section {
            ChatListRow(
                row: .preview(label: "Port the sidebar grouping", attention: .reviewReady),
                now: .now
            ) {}
            .plainRow()
            ChatListRow(
                row: .preview(label: "Wire up open and merged PR glyphs", prState: "OPEN", prNumber: 214),
                now: .now
            ) {}
            .plainRow()
            ChatListRow(
                row: .preview(label: "Fix the keyboard inset on the composer", prState: "MERGED", prNumber: 209),
                now: .now
            ) {}
            .plainRow()
            ChatListRow(
                row: .preview(label: "A quiet finished chat with a very long task label indeed", provider: "cursor"),
                now: .now
            ) {}
            .plainRow()
            ChatListRow(
                row: .preview(label: "Side chat about ISO timestamps", project: "Chat", kind: .scratch),
                now: .now
            ) {}
            .plainRow()
        }
    }
    .listStyle(.plain)
    .scrollContentBackground(.hidden)
    .background(Theme.ground)
    .environment(\.defaultMinListRowHeight, 0)
}

extension ChatRow {
    /// Preview-only rows. The real ones come off the wire; these only have to
    /// be shaped like them.
    static func preview(
        label: String,
        project: String? = "argmax",
        provider: String = "claude",
        kind: WorkspaceKind = .git,
        attention: AttentionState = .normal,
        running: Bool = false,
        icon: String? = nil,
        iconColor: String? = nil,
        prState: String? = nil,
        prNumber: Int? = nil,
        minutesAgo: Int = 7
    ) -> ChatRow {
        let at = ISO8601DateFormatter.withMilliseconds.string(
            from: Date.now.addingTimeInterval(-Double(minutesAgo) * 60)
        )
        let workspace = WorkspaceSummary(
            id: UUID().uuidString,
            projectId: "p-1",
            taskLabel: label,
            branch: kind == .git ? "argmax/hybrid-phone-2f3a" : "main",
            baseRef: "main",
            path: "/tmp/preview",
            state: .complete,
            kind: kind,
            sharedWorkspace: false,
            dirty: false,
            changedFiles: 0,
            lastActivityAt: at,
            pinned: false,
            priorityDismissedAt: nil,
            priorityAddedAt: nil,
            prState: prState,
            prNumber: prNumber,
            prCheckState: nil,
            prActivityAt: nil,
            icon: icon,
            iconColor: iconColor
        )
        let session = SessionSummary(
            id: UUID().uuidString,
            workspaceId: workspace.id,
            provider: provider,
            modelLabel: "Opus 5",
            modelId: "claude-opus-5",
            prompt: label,
            state: running ? .running : .complete,
            attention: attention,
            attentionChangedAt: at,
            startedAt: at,
            completedAt: nil,
            lastActivityAt: at,
            imported: false,
            launchKind: "agent",
            launchedBySessionId: nil
        )
        return ChatRow(
            workspace: workspace,
            session: session,
            projectName: project,
            attention: attention == .normal ? nil : attention,
            working: running
        )
    }
}

#endif
