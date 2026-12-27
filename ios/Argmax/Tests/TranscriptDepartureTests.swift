import XCTest
@testable import Argmax

final class TranscriptDepartureTests: XCTestCase {
    private func answer(_ id: String, _ text: String = "Yes") -> MobileTranscriptRow {
        .item(.assistant(TranscriptMessage(id: id, role: .assistant, text: text,
            createdAt: "", isStreaming: true, isSteering: false, originLabel: nil, attachments: [])))
    }

    private func approval(_ status: TranscriptApprovalStatus) -> MobileTranscriptRow {
        .item(.approval(TranscriptApproval(id: "decision", provider: nil, command: "test",
            workingDirectory: nil, riskLevel: nil, status: status, createdAt: "")))
    }

    private func chat(_ id: String = "one", attention: AttentionState = .normal) -> NativeSession {
        NativeSession(sessionId: id, title: "", state: .running, attention: attention)
    }

    func testStreamGrowthAndAppendedRepliesIgnorePrependingHistory() throws {
        let start = answer("a")
        let marker = try XCTUnwrap(TranscriptDeparture(sessionID: "one", last: start))
        XCTAssertNil(marker.update(in: [answer("older"), start], session: chat(), isLive: true))
        let growing = answer("a", "Yes, that worked")
        XCTAssertEqual(marker.update(in: [growing], session: chat(), isLive: true), "Reply updated")
        XCTAssertEqual(marker.update(in: [answer("older"), growing, answer("b")], session: chat(), isLive: true), "New reply")
    }

    func testResyncAndSessionChangesCannotAdvertiseANewReply() throws {
        let start = answer("a")
        let marker = try XCTUnwrap(TranscriptDeparture(sessionID: "one", last: start))
        XCTAssertNil(marker.update(in: [answer("b")], session: chat(), isLive: true))
        XCTAssertNil(marker.update(in: [start, answer("b")], session: chat("two"), isLive: true))
        XCTAssertNil(marker.update(in: [start, answer("b")], session: chat(), isLive: false))
        XCTAssertNil(marker.update(in: [], session: nil, isLive: false))
        XCTAssertNil(TranscriptDeparture(sessionID: nil, last: start))
        XCTAssertNil(TranscriptDeparture(sessionID: "one", last: nil))
    }

    func testOnlyLivePendingApprovalAtTheDestinationChangesTheLabel() throws {
        let start = answer("a")
        let pending = approval(.pending)
        let marker = try XCTUnwrap(TranscriptDeparture(sessionID: "one", last: start))
        let waiting = chat(attention: .approvalNeeded)
        XCTAssertEqual(marker.update(in: [start, pending], session: waiting, isLive: true), "Approval needed")
        XCTAssertNil(marker.update(in: [pending], session: waiting, isLive: false))
        XCTAssertNil(marker.update(in: [pending], session: chat(), isLive: true))
        XCTAssertNil(marker.update(in: [pending], session: chat("two", attention: .approvalNeeded), isLive: true))
        XCTAssertNil(marker.update(in: [pending, start], session: waiting, isLive: true))
        for status in [TranscriptApprovalStatus.cancelled, .rejected, .blocked, .approved] {
            XCTAssertNil(marker.update(in: [approval(status)], session: waiting, isLive: true))
        }
    }
}
