import XCTest
@testable import Argmax

/// The Pinned / Priority / Chats rules, ported from
/// `src/renderer/mobile/MobileApp.tsx` and `src/renderer/lib/priority.ts`.
/// A row lives in exactly one section, and these pin which one.
final class ChatSectionsTests: XCTestCase {
    func testDecisionsOpenTheirOwnSessionsWithoutMovingPinsOrClearingOnRead() {
        let snapshot = DashboardSnapshot(
            workspaces: [
                makeWorkspace(id: "pin", pinned: true, priorityDismissedAt: "2026-09-11T00:00:00.000Z"),
                makeWorkspace(id: "question"),
                makeWorkspace(id: "finished")
            ],
            sessions: [
                makeSession(id: "recent-peer", workspaceId: "pin", lastActivityAt: "2026-09-11T00:00:00.000Z"),
                makeSession(id: "ask", workspaceId: "question", attention: .questionAsked),
                makeSession(id: "done", workspaceId: "finished", attention: .reviewReady),
                makeSession(id: "older", workspaceId: "pin", attention: .approvalNeeded),
                makeSession(id: "first", workspaceId: "pin", attention: .approvalNeeded,
                            attentionChangedAt: "2026-09-09T01:00:00.000Z")
            ]
        )
        let before = groupChatRows(snapshot: snapshot, now: testNow)
        XCTAssertEqual(before.pinned.map(\.session.id), ["recent-peer"])
        XCTAssertEqual(before.decisions.map(\.session.id), ["first", "older", "ask"])
        let read = groupChatRows(snapshot: snapshot, now: testNow.addingTimeInterval(3600), unreadWorkspaceIDs: [])
        XCTAssertEqual(read.decisions, before.decisions)
        let updated = mergeDashboardDelta(snapshot, DashboardDelta(
            sessions: [makeSession(id: "first", workspaceId: "pin", attention: .normal)],
            removedSessionIds: ["ask"]
        ))
        XCTAssertEqual(groupChatRows(snapshot: updated, now: testNow).decisions.map(\.session.id), ["older"])
    }

    func testDelegatedRequestsAreReachableButClosedAndMissingWorkspacesStayOut() {
        let snapshot = DashboardSnapshot(
            workspaces: [
                makeWorkspace(id: "parent"), makeWorkspace(id: "child"),
                makeWorkspace(id: "gone", state: .archived), makeWorkspace(id: "kept", state: .kept),
                makeWorkspace(id: "closing", state: .archiving), makeWorkspace(id: "popup", kind: .popup)
            ],
            sessions: [
                makeSession(id: "parent", workspaceId: "parent"),
                makeSession(id: "child", workspaceId: "child", attention: .questionAsked,
                            launchKind: "multitask", launchedBySessionId: "parent")
            ] + ["gone", "kept", "closing", "popup", "missing"].map {
                makeSession(id: $0, workspaceId: $0, attention: .approvalNeeded)
            }
        )
        let rows = groupChatRows(snapshot: snapshot, now: testNow)
        XCTAssertEqual(rows.decisions.map(\.session.id), ["child"])
        XCTAssertFalse((rows.chats + rows.priority + rows.pinned).contains { $0.session.id == "child" })
    }

    func testNoDecisionForOrdinaryActivityOrAPendingCheck() {
        let workspace = makeWorkspace(id: "current", prState: "OPEN", prActivityAt: "2026-09-10T12:00:00.000Z")
        let sessions = [AttentionState.normal, .reviewReady, .blocked, .failed].enumerated().map {
            makeSession(id: String($0.offset), workspaceId: "current", attention: $0.element)
        }
        let snapshot = DashboardSnapshot(workspaces: [workspace], sessions: sessions)
        XCTAssertTrue(groupChatRows(snapshot: snapshot, now: testNow).decisions.isEmpty)
    }

    func testAWorkspaceWithNoChatIsNotARow() {
        // Tapping it would resolve nothing; the launcher's connection-lost
        // path can strand exactly such a workspace.
        let sections = groupChatRows(
            snapshot: DashboardSnapshot(workspaces: [makeWorkspace(id: "w-1")]),
            now: testNow
        )
        XCTAssertTrue(sections.isEmpty)
    }

    /// Two top-level sessions land in one checkout more often than the
    /// domain model admits (a repeated prompt, an import beside a live chat).
    /// The row has to name the same one the page opens — the most recently
    /// active — or it describes one chat and opens another.
    func testAWorkspaceWithTwoChatsShowsTheMostRecentlyActive() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-1")],
            // Newest first, the order the host sends and `mergeDashboardDelta`
            // keeps — which is exactly the order last-writer-wins got wrong.
            sessions: [
                makeSession(id: "s-new", workspaceId: "w-1", lastActivityAt: "2026-09-11T16:58:58.256Z"),
                makeSession(id: "s-old", workspaceId: "w-1", lastActivityAt: "2026-09-11T16:42:39.181Z")
            ]
        )
        XCTAssertEqual(groupChatRows(snapshot: snapshot, now: testNow).chats.first?.session.id, "s-new")
    }

    /// Order in the array is not the rule: a delta can hand the rows back in
    /// any order, and the newest is still the chat.
    func testTheNewestChatWinsWhateverOrderTheRowsArriveIn() {
        let sessions = [
            makeSession(id: "s-new", workspaceId: "w-1", lastActivityAt: "2026-09-11T16:58:58.256Z"),
            makeSession(id: "s-old", workspaceId: "w-1", lastActivityAt: "2026-09-11T16:42:39.181Z")
        ]
        XCTAssertEqual(chatSessionByWorkspace(sessions)["w-1"]?.id, "s-new")
        XCTAssertEqual(chatSessionByWorkspace(sessions.reversed())["w-1"]?.id, "s-new")
    }

    /// Two rows minted in the same millisecond still resolve the same way
    /// every time — the dashboard query's `last_activity_at DESC, id DESC`.
    func testATieIsBrokenById() {
        let sessions = [
            makeSession(id: "s-a", workspaceId: "w-1"),
            makeSession(id: "s-b", workspaceId: "w-1")
        ]
        XCTAssertEqual(chatSessionByWorkspace(sessions)["w-1"]?.id, "s-b")
        XCTAssertEqual(chatSessionByWorkspace(sessions.reversed())["w-1"]?.id, "s-b")
    }

    func testArchivedAndPopupWorkspacesStayOut() {
        let snapshot = DashboardSnapshot(
            workspaces: [
                makeWorkspace(id: "w-archived", state: .archived),
                makeWorkspace(id: "w-popup", kind: .popup),
                makeWorkspace(id: "w-live")
            ],
            sessions: [
                makeSession(id: "s-1", workspaceId: "w-archived"),
                makeSession(id: "s-2", workspaceId: "w-popup"),
                makeSession(id: "s-3", workspaceId: "w-live")
            ]
        )
        XCTAssertEqual(groupChatRows(snapshot: snapshot, now: testNow).chats.map(\.id), ["w-live"])
    }

    /// A multitask belongs to the chat that dispatched it, so it has no row
    /// of its own — but its parent's row stays lit while it runs.
    func testReusedReasonsOnlyPromoteVisibleUnpinnedCheckouts() {
        let snapshot = DashboardSnapshot(
            workspaces: [
                makeWorkspace(id: "pin", pinned: true), makeWorkspace(id: "side", kind: .scratch),
                makeWorkspace(id: "active"), makeWorkspace(id: "folded", kind: .popup)
            ],
            sessions: [
                makeSession(id: "a", workspaceId: "pin", attention: .approvalNeeded),
                makeSession(id: "b", workspaceId: "side", attention: .questionAsked),
                makeSession(id: "c", workspaceId: "active", attention: .reviewReady),
                makeSession(id: "d", workspaceId: "folded", attention: .approvalNeeded)
            ]
        )
        let sections = groupChatRows(snapshot: snapshot, now: testNow)
        XCTAssertEqual(sections.priority.map(\.id), ["active"])
        XCTAssertEqual(sections.pinned.first?.attention, .approvalNeeded)
        XCTAssertEqual(sections.chats.first?.attention, .questionAsked)
        XCTAssertEqual(sections.decisions.map(\.session.id), ["a", "b"])
    }

    func testARunningMultitaskHasNoRowAndLightsItsParent() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-parent"), makeWorkspace(id: "w-child")],
            sessions: [
                makeSession(id: "s-parent", workspaceId: "w-parent"),
                makeSession(
                    id: "s-child",
                    workspaceId: "w-child",
                    state: .running,
                    launchKind: "multitask",
                    launchedBySessionId: "s-parent"
                )
            ]
        )
        let sections = groupChatRows(snapshot: snapshot, now: testNow)
        XCTAssertEqual(sections.priority.map(\.id), ["w-parent"])
        XCTAssertTrue(try XCTUnwrap(sections.priority.first).working)
        XCTAssertTrue(sections.chats.isEmpty)
    }

    /// An orphan is the exception: with its launcher gone there is nowhere
    /// left to reach it from.
    func testAnOrphanedMultitaskGetsItsRowBack() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-child")],
            sessions: [
                makeSession(
                    id: "s-child",
                    workspaceId: "w-child",
                    launchKind: "multitask",
                    launchedBySessionId: "s-vanished"
                )
            ]
        )
        XCTAssertEqual(groupChatRows(snapshot: snapshot, now: testNow).chats.map(\.id), ["w-child"])
    }

    /// A pin is a standing placement, so it wins over a live reason.
    func testPinnedWinsOverPriority() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-1", pinned: true)],
            sessions: [
                makeSession(id: "s-1", workspaceId: "w-1", attention: .approvalNeeded)
            ]
        )
        let sections = groupChatRows(snapshot: snapshot, now: testNow)
        XCTAssertEqual(sections.pinned.map(\.id), ["w-1"])
        XCTAssertTrue(sections.priority.isEmpty)
        XCTAssertTrue(sections.chats.isEmpty)
        // It still wears what it needs, it just does not move for it.
        XCTAssertEqual(sections.pinned.first?.attention, .approvalNeeded)
    }

    /// Side chats are conversational by nature and never escalate into
    /// triage, and their row carries the hidden singleton project's label.
    func testASideChatStaysOutOfPriorityAndWearsItsProjectName() {
        let snapshot = DashboardSnapshot(
            projects: [makeProject(id: scratchProjectID, name: "Side chats")],
            workspaces: [makeWorkspace(id: "w-1", projectId: scratchProjectID, kind: .scratch)],
            sessions: [makeSession(id: "s-1", workspaceId: "w-1", attention: .approvalNeeded)]
        )
        let sections = groupChatRows(snapshot: snapshot, now: testNow)
        XCTAssertTrue(sections.priority.isEmpty)
        XCTAssertEqual(sections.chats.first?.projectName, "Side chats")
    }

    /// An unread reply is history after thirty minutes; it stays in Chats
    /// but no longer floats.
    func testReviewReadyAgesOutOfPriority() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-1")],
            sessions: [makeSession(id: "s-1", workspaceId: "w-1", attention: .reviewReady)]
        )
        XCTAssertEqual(groupChatRows(snapshot: snapshot, now: testNow).priority.map(\.id), ["w-1"])

        let later = testNow.addingTimeInterval(priorityIdleInterval)
        let aged = groupChatRows(snapshot: snapshot, now: later)
        XCTAssertTrue(aged.priority.isEmpty)
        XCTAssertEqual(aged.chats.map(\.id), ["w-1"])
    }

    /// An unanswered question waits for an answer, not for a clock.
    func testAnApprovalNeverAgesOut() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-1")],
            sessions: [makeSession(id: "s-1", workspaceId: "w-1", attention: .approvalNeeded)]
        )
        let muchLater = testNow.addingTimeInterval(priorityIdleInterval * 10)
        XCTAssertEqual(groupChatRows(snapshot: snapshot, now: muchLater).priority.map(\.id), ["w-1"])
    }

    /// Reading clears `review-ready` on sight and nothing else.
    func testReadingClearsOnlyReviewReady() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-read"), makeWorkspace(id: "w-asking")],
            sessions: [
                makeSession(id: "s-1", workspaceId: "w-read", attention: .reviewReady),
                makeSession(id: "s-2", workspaceId: "w-asking", attention: .questionAsked)
            ]
        )
        let sections = groupChatRows(snapshot: snapshot, now: testNow, unreadWorkspaceIDs: [])
        XCTAssertEqual(sections.priority.map(\.id), ["w-asking"])
        XCTAssertEqual(sections.chats.map(\.id), ["w-read"])
    }

    /// Desktop and phone must feed the same read state into the shared
    /// Priority rules. Recent completed chats belong in Chats after they have
    /// been opened, while work in flight and open pull requests still float.
    func testReadStateKeepsRecentCompletedChatsOutOfPriorityOnBothClients() {
        let snapshot = DashboardSnapshot(
            workspaces: [
                makeWorkspace(id: "w-running-a", state: .running),
                makeWorkspace(id: "w-running-b", state: .running),
                makeWorkspace(id: "w-read-a"),
                makeWorkspace(id: "w-read-b"),
                makeWorkspace(id: "w-read-c"),
                makeWorkspace(id: "w-pr-a", prState: "OPEN", prActivityAt: "2026-09-10T12:00:00.000Z"),
                makeWorkspace(id: "w-pr-b", prState: "OPEN", prActivityAt: "2026-09-10T12:00:00.000Z")
            ],
            sessions: [
                makeSession(id: "s-running-a", workspaceId: "w-running-a", state: .running),
                makeSession(id: "s-running-b", workspaceId: "w-running-b", state: .running),
                makeSession(id: "s-read-a", workspaceId: "w-read-a", attention: .reviewReady),
                makeSession(id: "s-read-b", workspaceId: "w-read-b", attention: .reviewReady),
                makeSession(id: "s-read-c", workspaceId: "w-read-c", attention: .reviewReady),
                makeSession(id: "s-pr-a", workspaceId: "w-pr-a"),
                makeSession(id: "s-pr-b", workspaceId: "w-pr-b")
            ]
        )

        let read = groupChatRows(snapshot: snapshot, now: testNow, unreadWorkspaceIDs: [])
        XCTAssertEqual(read.priority.count, 4)
        XCTAssertEqual(Set(read.priority.map(\.id)), ["w-running-a", "w-running-b", "w-pr-a", "w-pr-b"])
        XCTAssertEqual(Set(read.chats.map(\.id)), ["w-read-a", "w-read-b", "w-read-c"])

        let oneNewReply = groupChatRows(
            snapshot: snapshot,
            now: testNow,
            unreadWorkspaceIDs: ["w-read-b"]
        )
        XCTAssertEqual(oneNewReply.priority.count, 5)
        XCTAssertTrue(oneNewReply.priority.contains { $0.id == "w-read-b" })
    }

    /// A row from before the attention-changed column existed stays out,
    /// rather than flooding the section with every chat that ever failed.
    func testAReasonWithNoTimestampIsNotYetAReason() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-1")],
            sessions: [
                makeSession(id: "s-1", workspaceId: "w-1", attention: .failed, attentionChangedAt: nil)
            ]
        )
        XCTAssertTrue(groupChatRows(snapshot: snapshot, now: testNow).priority.isEmpty)
    }

    /// A dismissal covers every reason that was already true when it was
    /// made, and nothing since.
    func testADismissalSpendsItselfOnTheReasonsItSaw() {
        let dismissed = makeWorkspace(id: "w-1", priorityDismissedAt: "2026-09-10T12:00:00.000Z")
        let stale = DashboardSnapshot(
            workspaces: [dismissed],
            sessions: [
                makeSession(
                    id: "s-1",
                    workspaceId: "w-1",
                    attention: .failed,
                    attentionChangedAt: "2026-09-10T11:00:00.000Z"
                )
            ]
        )
        XCTAssertTrue(groupChatRows(snapshot: stale, now: testNow).priority.isEmpty)

        let fresh = DashboardSnapshot(
            workspaces: [dismissed],
            sessions: [
                makeSession(
                    id: "s-1",
                    workspaceId: "w-1",
                    attention: .failed,
                    attentionChangedAt: "2026-09-10T12:00:30.000Z"
                )
            ]
        )
        XCTAssertEqual(groupChatRows(snapshot: fresh, now: testNow).priority.map(\.id), ["w-1"])
    }

    /// An open pull request is the weakest claim there is, and a red check
    /// on it is stronger than a reply nobody has read.
    func testPullRequestReasonsRankBelowTheChatsOwn() {
        let snapshot = DashboardSnapshot(
            workspaces: [
                makeWorkspace(
                    id: "w-pr",
                    prState: "OPEN",
                    prActivityAt: "2026-09-10T12:00:00.000Z"
                ),
                makeWorkspace(
                    id: "w-red",
                    prState: "OPEN",
                    prCheckState: "failure",
                    prActivityAt: "2026-09-10T12:00:00.000Z"
                ),
                makeWorkspace(id: "w-blocked")
            ],
            sessions: [
                makeSession(id: "s-1", workspaceId: "w-pr"),
                makeSession(id: "s-2", workspaceId: "w-red"),
                makeSession(id: "s-3", workspaceId: "w-blocked", attention: .blocked)
            ]
        )
        XCTAssertEqual(
            groupChatRows(snapshot: snapshot, now: testNow).priority.map(\.id),
            ["w-blocked", "w-red", "w-pr"]
        )
    }

    /// Working rows are always at the top, whatever anyone else needs.
    func testWorkingRowsLeadPriority() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-asking"), makeWorkspace(id: "w-running")],
            sessions: [
                makeSession(id: "s-1", workspaceId: "w-asking", attention: .approvalNeeded),
                makeSession(id: "s-2", workspaceId: "w-running", state: .running)
            ]
        )
        XCTAssertEqual(
            groupChatRows(snapshot: snapshot, now: testNow).priority.map(\.id),
            ["w-running", "w-asking"]
        )
    }

    /// Chats is newest-first on the chat's last message.
    func testChatsAreNewestFirst() {
        let snapshot = DashboardSnapshot(
            workspaces: [makeWorkspace(id: "w-old"), makeWorkspace(id: "w-new")],
            sessions: [
                makeSession(
                    id: "s-1",
                    workspaceId: "w-old",
                    attention: .reviewReady,
                    lastActivityAt: "2026-09-09T12:00:00.000Z"
                ),
                makeSession(
                    id: "s-2",
                    workspaceId: "w-new",
                    attention: .reviewReady,
                    lastActivityAt: "2026-09-10T12:00:00.000Z"
                )
            ]
        )
        // Far enough past both last messages that neither still floats.
        let later = testNow.addingTimeInterval(priorityIdleInterval)
        XCTAssertEqual(groupChatRows(snapshot: snapshot, now: later).chats.map(\.id), ["w-new", "w-old"])
    }

    /// The captured payload groups without throwing anything away.
    func testTheCapturedSnapshotGroupsIntoSections() throws {
        let url = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "dashboard-list", withExtension: "json")
        )
        let snapshot = try JSONDecoder().decode(DashboardSnapshot.self, from: Data(contentsOf: url))
        let sections = groupChatRows(snapshot: snapshot, now: testNow)
        let rows = sections.pinned + sections.priority + sections.chats
        // Two of the nine workspaces are archived and one chat is a
        // multitask whose launcher is in the payload, so six rows remain.
        XCTAssertEqual(rows.count, 6)
        XCTAssertEqual(Set(rows.map(\.id)).count, rows.count, "a row must live in exactly one section")
        XCTAssertEqual(sections.pinned.count, 1)
    }
}

final class CollapsedChatSectionsTests: XCTestCase {
    func testTogglingFoldsAndUnfoldsOneSectionWithoutTouchingOthers() {
        var stored = ""
        stored = toggleCollapsedChatSection("priority", in: stored)
        stored = toggleCollapsedChatSection("today", in: stored)
        XCTAssertEqual(collapsedChatSections(from: stored), ["priority", "today"])
        stored = toggleCollapsedChatSection("priority", in: stored)
        XCTAssertEqual(collapsedChatSections(from: stored), ["today"])
        XCTAssertEqual(collapsedChatSections(from: ""), [])
    }
}

final class WireTimestampTests: XCTestCase {
    /// The formatter-free path must read exactly what the formatters read,
    /// and leave every other spelling to them.
    func testMatchesTheFormattersOnEveryShape() {
        let stamps = [
            "2026-09-23T16:19:11.287Z", "2026-09-23T16:19:11Z", "2024-02-29T23:59:59.999Z",
            "2000-01-01T00:00:00.000Z", "1970-01-01T00:00:00Z", "2026-12-31T23:59:59.001Z",
            "2023-02-29T00:00:00Z", "2026-13-01T00:00:00Z", "2026-09-24T24:00:00Z",
            "2026-09-24T10:00:00+02:00", "2026-09-24T10:00:00.5Z", "0001-01-01T00:00:00Z", "yesterday",
        ]
        for stamp in stamps {
            let formatter = ISO8601DateFormatter.withMilliseconds.date(from: stamp)
                ?? ISO8601DateFormatter.wholeSeconds.date(from: stamp)
            XCTAssertEqual(parseWireTimestamp(stamp), formatter, stamp)
        }
    }
}
