import type * as Bindings from "./bindings.js";
// Backend-derived IPC and diagnostics types come from generated Rust bindings.
// `ArgmaxApi` and renderer-only domain shapes remain hand-written below.
export type AgentMode = Bindings.AgentMode;
export type AttachmentMimeType = Bindings.AttachmentMimeType;
export type VisualizationArtifact = Bindings.VisualizationArtifact;
export type VisualizationRead = Bindings.VisualizationRead;
export type VisualizationWidgetState = Bindings.VisualizationWidgetState;
export type WindowSnapshotAttach = Bindings.WindowSnapshotAttach;
export type WindowSnapshotFailure = Bindings.SnapshotFailure;
export type WindowSnapshotStatus = Bindings.WindowSnapshotStatus;
export type DatabaseStats = Bindings.DatabaseStats;
export type AgentToolsSettings = Bindings.AgentToolsSettings;
export type RoutingSettings = Bindings.RoutingSettings;
export type OpencodeGateway = Bindings.OpencodeGateway;
export type OpencodeGatewaySettings = Bindings.OpencodeGatewaySettings;
export type ProjectCheckMode = Bindings.ProjectCheckMode;
export type ProjectCheck = Bindings.ProjectCheck;
export type ProjectCheckOutcome = Bindings.ProjectCheckOutcome;
export type ProjectsCheckPromptInput = Bindings.ProjectsCheckPromptInput;
export type ProjectsResolveCheckInput = Bindings.ProjectsResolveCheckInput;
export type AutoTier = Bindings.AutoTier;
export type ChatCleanupPreview = Bindings.ChatCleanupPreview;
export type DeleteOldChatsInput = Bindings.DeleteOldChatsInput;
export type DeleteOldChatsResult = Bindings.DeleteOldChatsResult;
export type DetectedIde = Bindings.DetectedIde;
export type DiagnosticsReport = Bindings.DiagnosticsReport;
export type IdeId = Bindings.IdeId;
export type OpenFileApp = Bindings.OpenFileApp;
export type DebugSnapshot = Bindings.DebugSnapshot;
export type PerformanceCapture = Bindings.PerformanceCapture;
export type PerformanceSample = Bindings.PerformanceSample;
export type PerformanceStatus = Bindings.PerformanceStatus;
/** A line from the Rust tracing ring buffer. */
export type BackendLogEntry = Bindings.LogEntry;
export type PermissionMode = Bindings.PermissionMode;
export type ProviderId = Bindings.ProviderId;
export type Goal = Bindings.Goal;
export type GoalState = Bindings.GoalState;
export type GoalSetInput = Bindings.GoalSetInput;
export type GoalSessionInput = Bindings.GoalSessionInput;
export type GoalListInput = Bindings.GoalListInput;
export type ArcRecord = Bindings.ArcRecord;
export type ArcSummary = Bindings.ArcSummary;
export type ArcDetail = Bindings.ArcDetail;
export type ArcMemberSummary = Bindings.ArcMemberSummary;
export type ArcLimits = Bindings.ArcLimits;
export type ArcState = Bindings.ArcState;
export type ArcCreateInput = Bindings.ArcCreateInput;
export type ArcListInput = Bindings.ArcListInput;
export type ArcGetInput = Bindings.ArcGetInput;
export type ArcUpdateFieldsInput = Bindings.ArcUpdateFieldsInput;
export type ArcSetStateInput = Bindings.ArcSetStateInput;
export type ArcSetArchivedInput = Bindings.ArcSetArchivedInput;
export type ArcLaunchCoordinatorInput = Bindings.ArcLaunchCoordinatorInput;
export type ArcEventKind = Bindings.ArcEventKind;
export type ArcTimelineEvent = Bindings.ArcTimelineEvent;
export type ArcTimelineCursor = Bindings.ArcTimelineCursor;
export type ArcTimelineInput = Bindings.ArcTimelineInput;
export type ArcTimelinePage = Bindings.ArcTimelinePage;
export type ArcDraft = Bindings.ArcDraft;
export type ArcDraftFromSessionInput = Bindings.ArcDraftFromSessionInput;
export type ArcPromoteInput = Bindings.ArcPromoteInput;
export type ReasoningEffort = Bindings.ReasoningEffort;
export type ActivitySummary = Bindings.ActivitySummary;
export type ActivitySummaryInput = Bindings.ActivitySummaryInput;
export type UsageWindow = Bindings.UsageWindow;
export type UsageResolution = Bindings.UsageResolution;
export type UsageTokenTotals = Bindings.UsageTokenTotals;
export type UsageCostSource = Bindings.UsageCostSource;
export type UsageScanPhase = Bindings.UsageScanPhase;
export type UsageScanState = Bindings.UsageScanState;
export type UsageProviderSummary = Bindings.UsageProviderSummary;
export type UsageSeriesValue = Bindings.UsageSeriesValue;
export type UsageSeriesPoint = Bindings.UsageSeriesPoint;
export type UsageModelRow = Bindings.UsageModelRow;
export type UsageDayRow = Bindings.UsageDayRow;
export type UsageSummary = Bindings.UsageSummary;
/** Input for usage summaries, including the IANA timezone used for day buckets. */
export type UsageSummaryInput = Bindings.UsageSummaryInput;
export type UsageRemaining = Bindings.UsageRemaining;
export type UsageRemainingInput = Bindings.UsageRemainingInput;
export type UsageRouterCostInput = Bindings.UsageRouterCostInput;
export type RouterCostSummary = Bindings.RouterCostSummary;
export type RouterTierCost = Bindings.RouterTierCost;
export type RouterModelCost = Bindings.RouterModelCost;
export type UsageProviderRemaining = Bindings.UsageProviderRemaining;
export type UsageLimitWindow = Bindings.UsageLimitWindow;
export type UsagePlanKind = Bindings.UsagePlanKind;
export type RemoteStatus = Bindings.RemoteStatus;
export type RemoteApnsStatus = Bindings.RemoteApnsStatus;
export type RemotePushDevice = Bindings.RemotePushDevice;
export type RemotePushTestResult = Bindings.RemotePushTestResult;
export type RemotePushCapability = Bindings.RemotePushCapability;
export type StartupPhaseRecord = Bindings.StartupPhaseRecord;
export type CloudPrepareInput = Bindings.CloudPrepareInput;
export type CloudPreparation = Bindings.CloudPreparation;
export type CloudHandoffPreview = Bindings.CloudHandoffPreview;
export type CloudHostedInput = Bindings.CloudHostedInput;
export type CloudHostedResult = Bindings.CloudHostedResult;
export type CloudLaunchInput = Bindings.CloudLaunchInput;
export type CloudHandoffResult = Bindings.CloudHandoffResult;

export interface DiscoveredProvider {
  provider: ProviderId;
  displayName: string;
  binaryName: string;
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  /**
   * Tri-state auth signal: `null` = not installed or inconclusive probe,
   * `true` = logged in, `false` = installed but not authenticated. Advisory
   * only; launches are never blocked by this value.
   */
  authenticated: boolean | null;
  setupGuidance: string | null;
  approvalSupport: "unsupported" | "observable-only" | "respondable";
}

export type WorkspaceState =
  | "created"
  | "running"
  | "waiting"
  | "blocked"
  | "complete"
  | "failed"
  | "cancelled"
  | "archiving"
  | "archive-failed"
  | "kept"
  | "archived";

export type SessionState = Bindings.SessionState;

export type AttentionState = Bindings.AttentionState;

export type CheckStatus = "queued" | "running" | "passed" | "failed" | "cancelled";

/** Event type is an open wire string. The canonical decoder narrows known values. */
export type EventType = Bindings.TimelineEvent["type"];

export type ProjectSettings = Bindings.ProjectSettings;
export type MergeCleanup = Bindings.MergeCleanup;

export type RegisterProjectInput = Bindings.ProjectsRegisterInput;
export type CreateProjectInput = Bindings.ProjectsCreateInput;
export type ConfigureProjectInput = Bindings.ProjectsConfigureInput;
export type ProjectFolder = Bindings.ProjectFolderSummary;
export type RemoveProjectInput = Bindings.ProjectsRemoveInput;
export type UpdateProjectSettingsInput = Bindings.ProjectsUpdateSettingsInput;
export type CreateWorkspaceInput = Bindings.WorkspacesCreateIsolatedInput;
export type CreateCurrentWorkspaceInput = Bindings.WorkspacesCreateCurrentInput;
export type CreateAlongsideWorkspaceInput = Bindings.WorkspacesCreateInCheckoutInput;
export type ProjectCheckout = Bindings.ProjectCheckout;
export type CreateScratchWorkspaceInput = Bindings.WorkspacesCreateScratchInput;
export type AutotitleWorkspaceInput = Bindings.WorkspacesAutotitleInput;
export type WorkspacesMarkViewedInput = Bindings.WorkspacesMarkViewedInput;
type OptionalNullable<T, K extends keyof T> = Omit<T, K> & {
  [P in K]?: T[P];
};

/**
 * Re-type some fields of a generated binding. The rest of the shape comes
 * from Rust, so a renamed or removed column is a compile error here rather
 * than a silent undefined at runtime — the failure mode that once lost file
 * saves when a serde string tag was read as a boolean. Keys in `R` must exist
 * on `T`; the replacement is deliberately unchecked, because this is for
 * fields the wire carries loosely (a `String` column, a serde-untagged enum)
 * that the renderer knows more precisely.
 */
type Retype<T, R extends { [K in keyof R]: K extends keyof T ? unknown : never }> = Omit<
  T,
  keyof R
> &
  R;

/**
 * A hand-written union that must stay a subtype of what the wire carries.
 * Rust serializes a few enums untagged, which leaves the binding unable to
 * narrow on a discriminant the renderer relies on; the constraint makes
 * drifting past the wire shape a compile error.
 */
type WireSubtype<Wire, Narrowed extends Wire> = Narrowed;

export type LaunchProviderSessionInput = OptionalNullable<
  Bindings.ProvidersLaunchInput,
  | "reasoningEffort"
  | "agentMode"
  | "permissionMode"
  | "attachments"
  | "goalCondition"
  | "goalMaxTurns"
>;
export type ProviderSessionInput = OptionalNullable<
  Bindings.ProvidersSendInput,
  "modelLabel" | "modelId" | "reasoningEffort" | "agentMode" | "attachments" | "agentReferences"
>;
export type AgentReference = Bindings.AgentReference;
export type NativeAgentIdentity = Pick<
  AgentReference,
  "providerParentConversationId" | "providerChildSessionId"
>;
export type ProvidersCancelQueuedMessageInput = Bindings.ProvidersCancelQueuedMessageInput;
export type ProvidersSendQueuedMessageNowInput = Bindings.ProvidersSendQueuedMessageNowInput;
/** How a pending message reaches an active provider turn. */
export type QueuedMessageDelivery = NonNullable<ProvidersSendQueuedMessageNowInput["delivery"]>;
export type ProviderSessionResizeInput = Bindings.ProvidersResizeInput;
export type ComposerAttachment = Bindings.ComposerAttachmentInput;
export type AttachmentSaveImageInput = Bindings.AttachmentsSaveImageInput;
export type AttachmentSaveImageResult = Bindings.SaveImageResult;
export type ResolveApprovalInput = Bindings.ApprovalsResolveInput;
export type QuestionsResolveInput = Bindings.QuestionsResolveInput;
export type QuestionResolveResult = Bindings.QuestionResolveResult;
export type SessionEventsSinceInput = OptionalNullable<
  Bindings.SessionEventsSinceInput,
  "eventCursor" | "rawOutputCursor" | "changeCursor"
>;
export type SessionAgentEventsInput = OptionalNullable<
  Bindings.SessionAgentEventsInput,
  "providerParentConversationId" | "providerChildSessionId"
>;
export type SessionForkInput = OptionalNullable<
  Bindings.SessionForkInput,
  "boundaryEventId" | "workspace"
>;
export type SessionForkLineageInput = Bindings.SessionForkLineageInput;
export type SessionForkMergePreviewInput = Bindings.SessionForkMergePreviewInput;
export type SessionForkMergeInput = Bindings.SessionForkMergeInput;
export type ForkInfo = Bindings.ForkInfo;
export type ForkLineage = Bindings.ForkLineage;
export type ForkMergePreview = Bindings.ForkMergePreview;
export type ForkMergeResult = Bindings.ForkMergeResult;
export type ForkWorkspaceMode = Bindings.ForkWorkspaceMode;
/** What a turn's Fork action asks for: the finished turn to fork at (the user
 *  message that started it) and where the fork works. */
export interface ForkSessionOptions {
  boundaryEventId?: string;
  workspace?: ForkWorkspaceMode;
}
export type SessionClearInput = Bindings.SessionClearInput;
export type SessionSuggestFollowUpInput = Bindings.SessionSuggestFollowUpInput;
export type FollowUpSuggestion = Bindings.FollowUpSuggestion;
/** A fork arrives with its rows, in the narrowed shapes the dashboard holds. */
export type SessionForkResult = Retype<
  Bindings.SessionForkResult,
  { workspace: WorkspaceSummary; session: SessionSummary }
>;
export type MultitaskLaunched = Bindings.MultitaskLaunched;
export type SessionCostSummaryInput = Bindings.SessionCostSummaryInput;
export type TurnWaterfall = Bindings.TurnWaterfall;
export type WorkspaceStatusInput = OptionalNullable<Bindings.WorkspaceStatusInput, "workspaceIds">;
export type TerminalSpawnInput = Bindings.TerminalSpawnInput;
export type TerminalWriteInput = Bindings.TerminalWriteInput;
export type TerminalResizeInput = Bindings.TerminalResizeInput;

export type TerminalDataEvent = Bindings.TerminalChunk;

export type TerminalAgentOpenEvent = OptionalNullable<Bindings.TerminalAgentOpenEvent, "command">;

export type TerminalExitEvent = Bindings.TerminalExitInfo;

export type EventSubscription = (() => void) & {
  ready?: Promise<void>;
};

export type SessionCostSummary = Bindings.SessionCostSummary;
export type ChangedFileSummary = Bindings.ChangedFileSummary;
export type WorkspaceDiff = Bindings.WorkspaceDiff;
export type ReviewIndexFileInput = Bindings.ReviewIndexFileInput;
export type ReviewIndexHunkInput = Bindings.ReviewIndexHunkInput;
export type Checkpoint = Bindings.Checkpoint;
export type CheckpointsListInput = Bindings.CheckpointsListInput;
export type CheckpointsPreviewRewindInput = Bindings.CheckpointsPreviewRewindInput;
export type CheckpointsRewindFilesInput = Bindings.CheckpointsRewindFilesInput;
export type RewindPreview = Bindings.RewindPreview;
export type RewindFilesResult = Bindings.RewindFilesResult;

/**
 * Review diff baseline. `workingTree` (default) diffs the working tree against
 * `HEAD` (uncommitted changes); `branch` diffs against the merge-base with the
 * base branch — the whole delta from main, committed + uncommitted + untracked.
 */
export type ReviewComparison = Bindings.ReviewComparison;
export type WorkspaceTarget = Pick<Bindings.WorkspaceListFilesInput, "kind" | "id">;

export type WorkspaceFileEntry = Bindings.WorkspaceFileEntry;
export type WorkspaceFilePreview = Bindings.WorkspaceFilePreview;
export type WorkspaceFileStat = Bindings.WorkspaceFileStat;

/**
 * Result of `workspace:grep-content`. `truncated` is true when the backend
 * stopped enumerating matches because the result cap was reached — informs
 * the renderer to surface "showing first N of many" copy.
 */
export type WorkspaceContentSearchMatch = Bindings.WorkspaceContentSearchMatch;
export type WorkspaceContentSearchFile = Bindings.WorkspaceContentSearchFile;
export type WorkspaceContentSearchResult = Bindings.WorkspaceContentSearchResult;

/**
 * Result of `workspace:writeFile`. `ok: "false"` means the file on disk was
 * mutated since the editor last observed it and nothing was written; the
 * renderer surfaces the "changed on disk, reload?" banner with
 * `currentMtimeMs` as the new baseline. The tag is a *string* — Rust serializes
 * the enum with `#[serde(tag = "ok", rename = "true"/"false")]` — so compare it
 * explicitly; a truthiness test passes for both variants.
 */
export type WorkspaceFileWriteResult = Bindings.WorkspaceFileWriteResult;

export type RunCheckInput = Bindings.ChecksRunInput;

export type WorkspaceArchiveResult = Retype<
  Bindings.WorkspaceArchiveResult,
  { workspace: WorkspaceSummary }
>;
export type SkillsListInput = OptionalNullable<Bindings.SkillsListInput, "workspaceId">;
export type ConnectionsListInput = OptionalNullable<Bindings.ConnectionsListInput, "workspaceId">;
export type OpenInIdeInput = Bindings.WorkspacesOpenInIdeInput;

export type SkillSource = Bindings.SkillSource;
export type SkillSummary = Bindings.SkillSummary;
export type ConnectionSummary = Bindings.ConnectionSummary;
export type ProjectSummary = Bindings.ProjectSummary;
export type ProjectOverview = NonNullable<ProjectSummary["overview"]>;
export type ProjectOverviewDocument = NonNullable<ProjectOverview["saved"]>;
export type LinkedRepo = Bindings.LinkedRepo;

/** Untagged on the wire, so the binding has `cancelled: boolean` on both arms. */
export type ProjectFolderPickResult = WireSubtype<
  Bindings.ProjectFolderPickResult,
  | {
      cancelled: true;
    }
  | {
      cancelled: false;
      project: ProjectSummary;
    }
>;

/**
 * 'git' is a workspace on a real project checkout (worktree or shared);
 * 'scratch' is a repo-less side chat backed by an app-owned directory;
 * 'popup' is the ephemeral scratch behind the "More details" popup, excluded
 * from the sidebar. Repo-coupled UI (review, gh, branch chips, grouping)
 * gates on this field.
 */
export type WorkspaceKind = "git" | "scratch" | "popup" | "folder";

/** Stable id of the hidden singleton project owning every scratch workspace.
 *  Mirrors `SCRATCH_PROJECT_ID` in src-tauri/src/workspaces/orchestration.rs.
 *  Filter it out of repo pickers and per-project sidebar grouping. */
export const SCRATCH_PROJECT_ID = "scratch-side-chats";

/**
 * Shape comes from Rust; only the columns it stores as plain strings are
 * narrowed here. Every field is required, matching the wire: an optional
 * marker would let a locally-built summary omit it and erase the real value
 * on whole-object delta merge — that is how a priority dismissal once vanished.
 */
export type WorkspaceSummary = Retype<
  Bindings.WorkspaceSummary,
  {
    state: WorkspaceState;
    kind: WorkspaceKind;
    /** State of the displayed session's primary PR. Null when none. */
    prState: GhPrState | null;
    /** Aggregate lifecycle across verified session PRs. Older snapshots omit it. */
    prSummaryState?: GhPrState | null;
    /** Check rollup across the displayed session's open worked PRs. */
    prCheckState: GhCheckState | null;
    /** Absent on snapshots from hosts predating shared read state. */
    lastViewedAt?: string | null;
    /** The snooze shelf holds the row until this instant. Past or absent means not snoozed. */
    snoozedUntil?: string | null;
    /** Set when Argmax removed this archived chat's checkout after its PR merged. Absent otherwise. */
    checkoutRemovedAt?: string | null;
  }
>;

/**
 * Shape comes from Rust; the four enum-shaped columns it stores as strings
 * are narrowed here. `state` and `attention` already arrive typed.
 */
export type SessionSummary = Retype<
  Bindings.SessionSummary,
  {
    provider: ProviderId;
    reasoningEffort?: ReasoningEffort | null;
    permissionMode: PermissionMode;
    agentMode?: AgentMode | null;
  }
>;

/**
 * A user-composed follow-up that arrived while the agent was mid-turn. Held in
 * the durable pending-message queue until the session reaches `complete`, at
 * which point ordinary items drain one-at-a-time as fresh follow-up turns.
 * Recovered items wait for an explicit send after restart.
 */
export interface PendingMessage {
  id: string;
  sessionId: string;
  content: string;
  agentMode: AgentMode;
  modelLabel?: string;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  /** The provider this follow-up runs on once it drains. Absent or null is the
   *  chat's own provider at drain time, which is what every row queued before
   *  a provider could be chosen means. */
  provider?: ProviderId | null;
  fastMode?: boolean;
  attachments?: ComposerAttachment[];
  recoveryStatus?: "unsent" | "delivery-unknown";
  queuedAt: string;
}

/**
 * `payload` and `rowCursor` are kept as the renderer has always read them
 * (an open record, and absent on events it builds itself); the typed event
 * contract that replaces the JSON payload with per-type variants is a
 * separate change and will retire both loosenings.
 */
export type TimelineEvent = Retype<
  Bindings.TimelineEvent,
  {
    type: EventType;
    /** Older hosts omit semantics. Current hosts always provide it. */
    semantic?: Bindings.TimelineSemantics;
    payload: Record<string, unknown>;
    rowCursor?: number;
  }
>;

/** Untrusted wire row. Historical payload corruption may be any JSON value. */
export type RawTimelineEvent = Retype<TimelineEvent, { payload: unknown }>;

export type RawProviderOutput = Retype<
  Bindings.RawProviderOutput,
  {
    stream: "stdout" | "stderr" | "pty" | "system";
    rowCursor?: number;
  }
>;

export type ApprovalRequest = Retype<
  Bindings.ApprovalRequest,
  {
    provider: ProviderId;
    riskLevel: "low" | "medium" | "high";
    status: "pending" | "approved" | "rejected" | "cancelled";
  }
>;

export type CheckRun = Retype<Bindings.CheckRun, { status: CheckStatus }>;

export interface DashboardSnapshot {
  projects: ProjectSummary[];
  workspaces: WorkspaceSummary[];
  sessions: SessionSummary[];
  events: TimelineEvent[];
  rawOutputs: RawProviderOutput[];
  approvals: ApprovalRequest[];
  checks: CheckRun[];
  /**
   * Per-session queue of follow-ups composed while the agent was running.
   * Full replacement per session id (an empty array clears that session's queue).
   * Omitted on snapshots that pre-date the feature; absent keys mean "no change."
   */
  pendingMessages?: Record<string, PendingMessage[]>;
  /** Arc summaries for the sidebar. Omitted on snapshots that pre-date the feature. */
  arcs?: ArcSummary[];
}

export type DashboardListSnapshot = Pick<
  DashboardSnapshot,
  "projects" | "workspaces" | "sessions" | "checks" | "pendingMessages" | "arcs"
>;

export type WorkspaceStatusSnapshot = Pick<DashboardSnapshot, "workspaces" | "sessions" | "checks">;

/**
 * The recovery fields are optional here: the renderer treats a missing one
 * as "nothing to do", which is what a partial page from an older bridge or
 * a test double looks like.
 */
export type SessionEventsSinceResult = Retype<
  Bindings.SessionEventsSinceResult,
  {
    events: TimelineEvent[];
    rawOutputs: RawProviderOutput[];
    changeCursor?: number | null;
    deletedEventIds?: string[];
    deletedRawOutputIds?: string[];
    resetRequired?: boolean;
    hasMore?: boolean;
  }
>;

/** Settings → Agents → Session sync. `windowHours` is 24 or 168; the backend clamps anything else. */
export type SyncConfigInput = Bindings.SyncSetConfigInput;

/** The status read echoes the config back fully populated, not the optional-everything `SyncConfig`. */
export type SyncStatus = Retype<Bindings.SyncStatus, { config: SyncConfigInput }>;

/** A stored scheduled task: a prompt plus schedule, fired by the Rust
 *  scheduler as a normal top-level session. Wire shape mirrors the Rust
 *  `Routine` record (see src-tauri/crates/argmax-store/src/routines.rs).
 *
 *  Permission mode is not stored per task. New scheduled chats use the
 *  app-wide Tool permissions setting; follow-ups retain the existing
 *  session's saved policy. */
export type Routine = Retype<Bindings.Routine, { provider: ProviderId }>;

export type RoutineUpsertInput = OptionalNullable<Bindings.RoutinesUpsertInput, "enabled">;

export type DashboardDelta = {
  [K in keyof DashboardSnapshot]?: DashboardSnapshot[K];
} & {
  /**
   * Rows to drop rather than merge. The rest of the delta is whole-object
   * replacement, which cannot express "gone"; the session-sync pruner deletes
   * in the background, so it needs an explicit removal signal.
   */
  removedSessionIds?: string[];
  removedWorkspaceIds?: string[];
  changedSessionIds?: string[];
  goalChangedIds?: string[];
  dashboardChanged?: boolean;
  resyncRequired?: boolean;
};

export interface ArgmaxApi {
  markWorkspacesViewed?: (input: WorkspacesMarkViewedInput) => Promise<WorkspaceSummary[]>;
  dashboard: {
    list: () => Promise<DashboardListSnapshot>;
    onDelta: (listener: (delta: DashboardDelta) => void) => () => void;
  };
  projects: {
    list: () => Promise<ProjectSummary[]>;
    create: (input: CreateProjectInput) => Promise<ProjectSummary>;
    configure: (input: ConfigureProjectInput) => Promise<ProjectSummary>;
    generateOverview: (input: { projectId: string }) => Promise<ProjectSummary>;
    updateOverview: (input: {
      projectId: string;
      text: string;
      expectedRevision: number;
    }) => Promise<ProjectSummary>;
    applyOverviewDraft: (input: {
      projectId: string;
      expectedRevision: number;
    }) => Promise<ProjectSummary>;
    discardOverviewDraft: (input: {
      projectId: string;
      expectedRevision: number;
    }) => Promise<ProjectSummary>;
    getFolders: (input: { projectId: string }) => Promise<ProjectFolder[]>;
    getFolderContext: (input: {
      projectId: string;
      projectFolderId?: string;
    }) => Promise<{ project: ProjectSummary; isGit: boolean; folderId: string }>;
    pickDirectory: () => Promise<{ cancelled: boolean; path: string | null }>;
    pickFolder: () => Promise<ProjectFolderPickResult>;
    register: (input: RegisterProjectInput) => Promise<ProjectSummary>;
    remove: (input: RemoveProjectInput) => Promise<void>;
    updateSettings: (input: UpdateProjectSettingsInput) => Promise<ProjectSummary>;
    listBranches: (projectId: string, projectFolderId?: string) => Promise<string[]>;
    /** The project's usable checkouts and the branch checked out in each. */
    listCheckouts: (projectId: string, projectFolderId?: string) => Promise<ProjectCheckout[]>;
    refreshBranch: (projectId: string, projectFolderId?: string) => Promise<ProjectSummary>;
    switchBranch: (
      projectId: string,
      branch: string,
      projectFolderId?: string,
    ) => Promise<ProjectSummary>;
    /** Project check: whether the prompt reads like work for another project. */
    checkPrompt: (input: ProjectsCheckPromptInput) => Promise<ProjectCheck>;
    /** Sets or clears (`null`) this project's branch template. */
    setBranchTemplate: (input: Bindings.ProjectsSetBranchTemplateInput) => Promise<ProjectSummary>;
    resolveCheck: (input: ProjectsResolveCheckInput) => Promise<void>;
  };
  workspaces: {
    createIsolated: (input: CreateWorkspaceInput) => Promise<WorkspaceSummary>;
    createCurrent: (input: CreateCurrentWorkspaceInput) => Promise<WorkspaceSummary>;
    /** A workspace in an existing checkout of the project, on a branch already checked out there. */
    createAlongside: (input: CreateAlongsideWorkspaceInput) => Promise<WorkspaceSummary>;
    createScratch: (input: CreateScratchWorkspaceInput) => Promise<WorkspaceSummary>;
    refreshStatus: (workspaceId: string) => Promise<WorkspaceSummary>;
    status: (input?: WorkspaceStatusInput) => Promise<WorkspaceStatusSnapshot>;
    keep: (workspaceId: string) => Promise<WorkspaceSummary>;
    archive: (input: { workspaceId: string; force?: boolean }) => Promise<WorkspaceArchiveResult>;
    openInIde: (input: OpenInIdeInput) => Promise<Bindings.SystemOk>;
    autoTitle: (input: AutotitleWorkspaceInput) => Promise<Bindings.SystemOk>;
    setPinned: (input: { workspaceId: string; pinned: boolean }) => Promise<WorkspaceSummary>;
    setPriorityDismissed: (input: {
      workspaceId: string;
      dismissed: boolean;
    }) => Promise<WorkspaceSummary>;
    setPriorityAdded: (input: { workspaceId: string; added: boolean }) => Promise<WorkspaceSummary>;
    /** Hides the row in the snooze shelf until `until` (RFC 3339), or unsnoozes with `null`. */
    setSnoozedUntil: (input: Bindings.WorkspacesSetSnoozedUntilInput) => Promise<WorkspaceSummary>;
    setLabel: (input: { workspaceId: string; taskLabel: string }) => Promise<WorkspaceSummary>;
    setIcon: (input: {
      workspaceId: string;
      icon: string | null;
      iconColor: string | null;
    }) => Promise<WorkspaceSummary>;
  };
  providers: {
    discover: (refresh?: boolean) => Promise<DiscoveredProvider[]>;
    launch: (input: LaunchProviderSessionInput) => Promise<SessionSummary>;
    sendInput: (input: ProviderSessionInput) => Promise<Bindings.SendInputResult>;
    steerInput: (input: ProviderSessionInput) => Promise<Bindings.SendInputResult>;
    resize: (input: ProviderSessionResizeInput) => Promise<Bindings.SystemOk>;
    terminate: (sessionId: string) => Promise<Bindings.SystemOk>;
    cancelQueuedMessage: (input: ProvidersCancelQueuedMessageInput) => Promise<Bindings.SystemOk>;
    sendQueuedMessageNow: (
      input: ProvidersSendQueuedMessageNowInput,
    ) => Promise<Bindings.SendInputResult>;
  };
  cloud: {
    prepare: (input: CloudPrepareInput) => Promise<CloudPreparation>;
    hosted: (input: CloudHostedInput) => Promise<CloudHostedResult>;
    launch: (input: CloudLaunchInput) => Promise<CloudHandoffResult>;
  };
  attachments: {
    saveImage: (input: AttachmentSaveImageInput) => Promise<AttachmentSaveImageResult>;
  };
  visualization: {
    import: (input: Bindings.VisualizationImportInput) => Promise<VisualizationArtifact>;
    read: (input: Bindings.VisualizationReadInput) => Promise<VisualizationRead>;
    setState: (input: Bindings.VisualizationSetStateInput) => Promise<VisualizationWidgetState>;
    setControls: (
      input: Bindings.VisualizationSetControlsInput,
    ) => Promise<Partial<Record<string, Bindings.JsonValue>>>;
    preview: (
      input: Bindings.VisualizationPreviewInput,
    ) => Promise<Bindings.VisualizationPreviewResult>;
    publish: (input: Bindings.VisualizationPublishInput) => Promise<VisualizationArtifact>;
    export: (input: Bindings.VisualizationReadInput) => Promise<string>;
  };
  approvals: {
    pending: () => Promise<ApprovalRequest[]>;
    resolve: (input: ResolveApprovalInput) => Promise<ApprovalRequest>;
  };
  questions: {
    resolve: (input: QuestionsResolveInput) => Promise<QuestionResolveResult>;
  };
  session: {
    eventsSince: (input: SessionEventsSinceInput) => Promise<SessionEventsSinceResult>;
    agentEvents: (input: SessionAgentEventsInput) => Promise<SessionEventsSinceResult>;
    fork: (input: SessionForkInput) => Promise<SessionForkResult>;
    /** Where this chat was forked from, or null when it is not a fork. */
    forkLineage: (input: SessionForkLineageInput) => Promise<ForkLineage | null>;
    /** What bringing this fork's findings back to its source would send. */
    forkMergePreview: (input: SessionForkMergePreviewInput) => Promise<ForkMergePreview>;
    /** Send the previewed findings to the source as its next message. */
    forkMerge: (input: SessionForkMergeInput) => Promise<ForkMergeResult>;
    /** Dispatch a multitask: a sibling chat that runs alongside this one's
     *  turn, in the same checkout unless `worktree` asks for its own. */
    multitask: (input: {
      sessionId: string;
      prompt: string;
      pendingMessageId?: string;
      worktree?: boolean;
      taskLabel?: string | null;
    }) => Promise<MultitaskLaunched>;
    clear: (input: SessionClearInput) => Promise<SessionSummary>;
    /** A composer placeholder proposed by the cheap helper model from the
     *  agent's last message. `suggestion` is null when there is nothing to
     *  reply to yet or the helper call failed. */
    suggestFollowUp: (input: SessionSuggestFollowUpInput) => Promise<FollowUpSuggestion>;
    costSummary: (input: SessionCostSummaryInput) => Promise<SessionCostSummary>;
    /** The first answer of the turn `turnKey` was painted. Fire-and-forget;
     *  desktop only. See `providers::turn_waterfall`. */
    turnPainted: (input: Bindings.SessionTurnPaintedInput) => Promise<void>;
    /** The newest turn waterfalls, newest first. */
    turnWaterfalls: (input: Bindings.SessionTurnWaterfallsInput) => Promise<TurnWaterfall[]>;
    search: (input: { query: string; limit?: number }) => Promise<
      Array<{
        sessionId: string;
        eventId: string;
        snippet: string;
        rank: number;
      }>
    >;
  };
  goals: {
    set: (input: GoalSetInput) => Promise<Goal>;
    get: (input: GoalSessionInput) => Promise<Goal | null>;
    list: (input: GoalListInput) => Promise<Goal[]>;
    clear: (input: GoalSessionInput) => Promise<Goal | null>;
  };
  arcs: {
    create: (input: ArcCreateInput) => Promise<ArcRecord>;
    list: (input: ArcListInput) => Promise<ArcRecord[]>;
    get: (input: ArcGetInput) => Promise<ArcDetail>;
    update: (input: ArcUpdateFieldsInput) => Promise<ArcRecord>;
    setState: (input: ArcSetStateInput) => Promise<ArcRecord>;
    setArchived: (input: ArcSetArchivedInput) => Promise<ArcRecord>;
    launchCoordinator: (input: ArcLaunchCoordinatorInput) => Promise<ArcRecord>;
    timeline: (input: ArcTimelineInput) => Promise<ArcTimelinePage>;
    draftFromSession: (input: ArcDraftFromSessionInput) => Promise<ArcDraft>;
    promote: (input: ArcPromoteInput) => Promise<ArcRecord>;
  };
  review: {
    stageFile: (input: ReviewIndexFileInput) => Promise<void>;
    unstageFile: (input: ReviewIndexFileInput) => Promise<void>;
    revertFile: (input: ReviewIndexFileInput) => Promise<void>;
    revertHunk: (input: ReviewIndexHunkInput) => Promise<void>;
    stageHunk: (input: ReviewIndexHunkInput) => Promise<void>;
    unstageHunk: (input: ReviewIndexHunkInput) => Promise<void>;
    listChangedFiles: (
      target: WorkspaceTarget,
      comparison?: ReviewComparison,
    ) => Promise<ChangedFileSummary[]>;
    /** `contextLines` is only honored for a single-file request; omit it for
     *  git's default context. See ReviewLoadDiffInput. */
    loadDiff: (
      target: WorkspaceTarget,
      filePath?: string,
      comparison?: ReviewComparison,
      contextLines?: number,
    ) => Promise<WorkspaceDiff>;
  };
  workspace: {
    listFiles: (target: WorkspaceTarget) => Promise<WorkspaceFileEntry[]>;
    readFile: (target: WorkspaceTarget, filePath: string) => Promise<WorkspaceFilePreview>;
    writeFile: (
      target: WorkspaceTarget,
      filePath: string,
      content: string,
      expectedMtimeMs: number | null,
    ) => Promise<WorkspaceFileWriteResult>;
    statFile: (target: WorkspaceTarget, filePath: string) => Promise<WorkspaceFileStat>;
    /** Read-only preview of a file outside every workspace: an absolute path or `~/…`. */
    readExternalFile: (path: string) => Promise<WorkspaceFilePreview>;
    statExternalFile: (path: string) => Promise<WorkspaceFileStat>;
    grepContent: (input: {
      kind: "workspace" | "project" | "projectFolder";
      id: string;
      query: string;
    }) => Promise<WorkspaceContentSearchResult>;
  };
  checks: {
    run: (input: RunCheckInput) => Promise<CheckRun>;
  };
  checkpoints: {
    list: (input: CheckpointsListInput) => Promise<Checkpoint[]>;
    previewRewind: (input: CheckpointsPreviewRewindInput) => Promise<RewindPreview>;
    rewindFiles: (input: CheckpointsRewindFilesInput) => Promise<RewindFilesResult>;
  };
  health: {
    ping: () => Promise<Bindings.HealthPingOutput>;
  };
  skills: {
    list: (input: SkillsListInput) => Promise<SkillSummary[]>;
  };
  connections: {
    list: (input: ConnectionsListInput) => Promise<ConnectionSummary[]>;
  };
  settings: {
    agentTools: () => Promise<AgentToolsSettings>;
    routing: () => Promise<RoutingSettings>;
    setRoutingKey: (input: { apiKey: string }) => Promise<RoutingSettings>;
    clearRoutingKey: () => Promise<RoutingSettings>;
    setProjectCheck: (input: { mode: ProjectCheckMode }) => Promise<RoutingSettings>;
    /** Which gateway OpenCode runs on, and the keys saved for each. */
    opencodeGateway: () => Promise<OpencodeGatewaySettings>;
    setOpencodeGateway: (
      input: Bindings.SetOpencodeGatewayInput,
    ) => Promise<OpencodeGatewaySettings>;
    setOpencodeGatewayKey: (
      input: Bindings.SetOpencodeGatewayKeyInput,
    ) => Promise<OpencodeGatewaySettings>;
    clearOpencodeGatewayKey: (
      input: Bindings.ClearOpencodeGatewayKeyInput,
    ) => Promise<OpencodeGatewaySettings>;
    /** The app-wide branch template for new isolated workspaces. */
    branchTemplate: () => Promise<Bindings.BranchTemplateSettings>;
    setBranchTemplate: (
      input: Bindings.SetBranchTemplateInput,
    ) => Promise<Bindings.BranchTemplateSettings>;
    setBrowserTools: (input: { enabled: boolean }) => Promise<AgentToolsSettings>;
    /** Which MCP servers a Claude turn starts ("MCP at turn start"). */
    claudeMcp: () => Promise<Bindings.ClaudeMcpSettings>;
    setClaudeMcp: (input: Bindings.SetClaudeMcpInput) => Promise<Bindings.ClaudeMcpSettings>;
    /** Runs `claude mcp list` to count connectors and plugin servers; takes seconds. */
    claudeMcpProbe: () => Promise<Bindings.ClaudeProbeCounts | null>;
    previewChatCleanup: () => Promise<ChatCleanupPreview>;
    deleteOldChats: (input: DeleteOldChatsInput) => Promise<DeleteOldChatsResult>;
  };
  system: {
    confirm: (message: string) => Promise<boolean>;
    openPath: (input: { path: string; cwd?: string }) => Promise<Bindings.SystemOk>;
    openFileIn: (input: {
      path: string;
      cwd: string;
      app: OpenFileApp;
    }) => Promise<Bindings.SystemOk>;
    listDetectedIdes: () => Promise<DetectedIde[]>;
    diagnostics: () => Promise<DiagnosticsReport>;
    debugSnapshot: (input?: { afterLogSeq?: number }) => Promise<DebugSnapshot>;
    performanceStart: () => Promise<PerformanceStatus>;
    performanceStop: () => Promise<PerformanceCapture>;
    performanceStatus: () => Promise<PerformanceStatus>;
    performanceCapture: () => Promise<PerformanceCapture>;
    reportRendererStall: (durationMs: number) => Promise<Bindings.SystemOk>;
    /** The window's page zoom (⌘+/⌘−), published whenever it changes and
     *  restated on every load. CSS px are window points times this factor, so
     *  the band the page reserves for the native traffic lights divides it
     *  back out — see lib/windowChrome.ts and styles/shell-layout.css. */
    onZoom: (listener: (factor: number) => void) => EventSubscription;
    vacuumDatabase: () => Promise<Bindings.SystemOk>;
    setTheme: (mode: "light" | "dark" | "system") => Promise<Bindings.SystemOk>;
    setDefaultAgent: (input: {
      provider?: ProviderId;
      permissionMode?: PermissionMode | null;
      permissionModes?: Partial<Record<ProviderId, PermissionMode>>;
      modelLabel?: string;
      modelId?: string;
      reasoningEffort?: ReasoningEffort | null;
    }) => Promise<Bindings.SystemOk>;
    setNotificationsEnabled: (enabled: boolean) => Promise<Bindings.SystemOk>;
    setKeepAwake: (enabled: boolean) => Promise<Bindings.SystemOk>;
    testNotification: () => Promise<Bindings.SystemOk>;
  };
  remote: {
    getStatus: () => Promise<RemoteStatus>;
    setConfig: (input: {
      enabled: boolean;
      port: number;
      ntfyTopic: string;
    }) => Promise<RemoteStatus>;
    testNotification: () => Promise<Bindings.SystemOk>;
    setApnsConfig: (input: {
      keyPath: string;
      keyId: string;
      teamId: string;
      sandbox: boolean;
    }) => Promise<RemoteStatus>;
    registerPushDevice: (input: { token: string; name: string }) => Promise<RemotePushDevice[]>;
    unregisterPushDevice: (input: { token: string }) => Promise<RemotePushDevice[]>;
    pushTest: () => Promise<RemotePushTestResult[]>;
    /** What the phone checks before asking iOS for notification permission. */
    pushCapability: () => Promise<RemotePushCapability>;
  };
  sync: {
    getStatus: () => Promise<SyncStatus>;
    setConfig: (input: SyncConfigInput) => Promise<SyncStatus>;
    runNow: () => Promise<SyncStatus>;
  };
  routines: {
    list: () => Promise<Routine[]>;
    upsert: (input: RoutineUpsertInput) => Promise<Routine>;
    delete: (id: string) => Promise<null>;
    setEnabled: (id: string, enabled: boolean) => Promise<Routine>;
    runNow: (id: string) => Promise<Routine>;
    resetSession: (id: string) => Promise<Routine>;
  };
  usage: {
    summary: (input: UsageSummaryInput) => Promise<UsageSummary>;
    remaining: () => Promise<UsageRemaining>;
    /** What each Auto tier cost in the window; null when nothing was routed. */
    routerCost: (input: UsageRouterCostInput) => Promise<RouterCostSummary | null>;
  };
  activity: {
    summary: (input: ActivitySummaryInput) => Promise<ActivitySummary>;
  };
  menu: {
    onCommand: (listener: (command: MenuCommand) => void) => () => void;
  };
  windowSnapshot: {
    status: () => Promise<WindowSnapshotStatus>;
    /** Turn the global chord on or off, or move it. Rejects, leaving the old
     *  chord registered, when registration fails. macOS lets two apps share a
     *  chord, so a chord another app holds is not an error. */
    configure: (input: Bindings.WindowSnapshotConfigureInput) => Promise<WindowSnapshotStatus>;
    /** Prompt for Screen Recording, or open its System Settings pane after a refusal. */
    requestPermission: () => Promise<WindowSnapshotStatus>;
    /** A frontmost-app window was captured and saved as an attachment. See
     *  `lib/windowSnapshotInbox.ts` for who receives it. */
    onAttach: (listener: (snapshot: WindowSnapshotAttach) => void) => EventSubscription;
    onFailed: (listener: (failure: WindowSnapshotFailure) => void) => EventSubscription;
  };
  windows: {
    /** Select the exact chat named by a clicked desktop notification. */
    onFocusSession: (listener: (sessionId: string) => void) => EventSubscription;
    /** Opens the session in a desktop window of its own, or focuses the
     *  window already showing it. Resolves to that window's label. */
    openSession: (input: { sessionId: string }) => Promise<{ label: string }>;
    /** A torn-off window reports the chat it is showing, or null for none,
     *  so a later "Open in new window" focuses the right window. */
    setSession: (input: { sessionId: string | null }) => Promise<{ label: string }>;
  };
  learnings: {
    list: (input: { projectId: string; limit?: number }) => Promise<Learning[]>;
    update: (input: { id: string; summary?: string; verified?: boolean }) => Promise<Learning>;
    delete: (id: string) => Promise<null>;
  };
  linkedRepos: {
    list: (input: Bindings.LinkedReposListInput) => Promise<LinkedRepo[]>;
    add: (input: Bindings.LinkedReposAddInput) => Promise<LinkedRepo>;
    pickFolder: (input: Bindings.LinkedReposListInput) => Promise<LinkedRepo | null>;
    summarize: (input: Bindings.LinkedReposSummarizeInput) => Promise<LinkedRepo>;
    setEnabled: (input: Bindings.LinkedReposSetEnabledInput) => Promise<LinkedRepo>;
    remove: (input: Bindings.LinkedReposRemoveInput) => Promise<void>;
  };
  sources: {
    list: (input: Bindings.SourcesListInput) => Promise<ProjectSource[]>;
    add: (input: Bindings.SourcesAddInput) => Promise<ProjectSource>;
    update: (input: Bindings.SourcesUpdateInput) => Promise<ProjectSource>;
    delete: (input: Bindings.SourcesDeleteInput) => Promise<void>;
  };
  prs: {
    listForSession: (input: { sessionId: string }) => Promise<GhPrRecord[]>;
    refresh: (input: { sessionId: string }) => Promise<GhPrRecord[]>;
    setPrimary: (input: Bindings.PrsSetPrimaryInput) => Promise<SessionPrSummary[]>;
    dismiss: (input: Bindings.PrsDismissInput) => Promise<SessionPrSummary[]>;
    cleanup: (input: Bindings.PrsCleanupInput) => Promise<PrCleanupReport>;
  };
  terminal: {
    spawn: (input: TerminalSpawnInput) => Promise<{ terminalId: string }>;
    write: (input: TerminalWriteInput) => Promise<Bindings.SystemOk>;
    resize: (input: TerminalResizeInput) => Promise<Bindings.SystemOk>;
    terminate: (terminalId: string) => Promise<Bindings.SystemOk>;
    onData: (listener: (event: TerminalDataEvent) => void) => EventSubscription;
    onExit: (listener: (event: TerminalExitEvent) => void) => EventSubscription;
    onAgentOpen: (listener: (event: TerminalAgentOpenEvent) => void) => EventSubscription;
  };
  browser: {
    chromeProfiles: () => Promise<ChromeProfile[]>;
    importChromeHistory: (profileId: string) => Promise<ChromeHistoryImport>;
    contentBlocking: () => Promise<BrowserContentBlocking>;
    setSiteBlocking: (input: BrowserSetSiteBlockingInput) => Promise<BrowserContentBlocking>;
    open: (input: {
      url: string;
      bounds: BrowserBounds;
      tabId: string;
      /** Session the tab belongs to. Omitted for tabs the user opened, and
       *  when re-materializing a restored tab — the registry keeps the owner
       *  it already has. */
      ownerSessionId?: string | null;
    }) => Promise<Bindings.SystemOk>;
    navigate: (url: string, tabId: string) => Promise<Bindings.SystemOk>;
    back: (tabId: string) => Promise<Bindings.SystemOk>;
    forward: (tabId: string) => Promise<Bindings.SystemOk>;
    reload: (tabId: string) => Promise<Bindings.SystemOk>;
    stop: (tabId: string) => Promise<Bindings.SystemOk>;
    setTheme: (mode: Bindings.ThemeMode) => Promise<Bindings.SystemOk>;
    setBounds: (input: {
      bounds: BrowserBounds;
      visible: boolean;
      tabId: string;
    }) => Promise<Bindings.SystemOk>;
    /** Gives the page the window's keyboard focus, the way clicking into it would. */
    focus: (tabId: string) => Promise<Bindings.SystemOk>;
    /** Destroys the tab's webview (history and session included). */
    close: (tabId: string) => Promise<Bindings.SystemOk>;
    fillCredentials: (tabId: string) => Promise<BrowserFillResult>;
    /** PNG of the tab, base64. WebKit rasterises on demand, so a hidden tab still captures. */
    screenshot: (input: {
      tabId?: string;
      sessionId?: string;
      rect?: BrowserBounds;
      /** Crop to one snapshot ref; wins over `rect`. */
      ref?: string;
    }) => Promise<BrowserScreenshot>;
    evaluate: (input: {
      tabId: string;
      script: string;
      timeoutMs?: number;
    }) => Promise<BrowserEvaluateResult>;
    /** Live tabs, optionally only one session's. */
    listTabs: (input: { sessionId?: string }) => Promise<{ tabs: BrowserTabInfo[] }>;
    /** Opens a page in a tab owned by a session; the webview starts hidden. */
    openForSession: (input: { url: string; sessionId: string }) => Promise<{ tabId: string }>;
    snapshot: (
      input: BrowserTabTarget & { interactiveOnly?: boolean },
    ) => Promise<BrowserPageSnapshot>;
    find: (input: BrowserTabTarget & { query: string }) => Promise<BrowserFindResult>;
    getText: (input: BrowserTabTarget & { maxChars?: number }) => Promise<BrowserPageText>;
    extract: (input: BrowserTabTarget & { maxChars?: number }) => Promise<BrowserPageExtraction>;
    act: (input: BrowserTabTarget & { action: BrowserAction }) => Promise<BrowserActionOutcome>;
    onState: (listener: (event: BrowserStateEvent) => void) => EventSubscription;
    onNewTab: (listener: (event: BrowserNewTabEvent) => void) => EventSubscription;
    onPageCommand: (listener: (event: BrowserPageCommandEvent) => void) => EventSubscription;
    /** Whole tab list, pushed whenever it changes. The strip mirrors this. */
    onTabs: (listener: (event: { tabs: BrowserTabInfo[] }) => void) => EventSubscription;
    /** A session opened a tab; its pane switches to Browser mode to show it. */
    onAgentOpen: (listener: (event: BrowserAgentOpenEvent) => void) => EventSubscription;
  };
}

/** Logical (CSS-pixel) rect of the browser pane placeholder. */
export type BrowserBounds = Bindings.BrowserBounds;
export type BrowserContentBlocking = Bindings.BrowserContentBlocking;
export type BrowserSetSiteBlockingInput = Bindings.BrowserSetSiteBlockingInput;

export type BrowserStateEvent = Bindings.BrowserStateEvent;

/** A page asked for a popup / target="_blank"; the renderer opens a new tab. */
export type BrowserNewTabEvent = Bindings.BrowserNewTabEvent;

/** A browser shortcut pressed while the page itself had focus. */
export type BrowserPageCommandEvent = Bindings.BrowserPageCommandEvent;

/** `width`/`height` are device pixels: twice the captured CSS size on a retina display. */
export type BrowserScreenshot = Bindings.BrowserScreenshot;
/** `resultJson` is WebKit's JSON encoding of the value; empty when the script returned `undefined` — or threw. */
export type BrowserEvaluateResult = Bindings.BrowserEvaluateResult;
export type BrowserFillResult = Bindings.BrowserFillResult;
export type ChromeProfile = Bindings.ChromeProfile;
export type ChromeHistoryImport = Bindings.ChromeHistoryImport;
/** One live browser tab, as the app (not the renderer) knows it. */
export type BrowserTabInfo = Bindings.BrowserTabInfo;

export type BrowserAgentOpenEvent = Bindings.BrowserAgentOpenEvent;

/** Name a tab directly, or let the session's current tab answer. */
export interface BrowserTabTarget {
  tabId?: string;
  sessionId?: string;
}

export interface BrowserPageSnapshot {
  tabId: string;
  url: string;
  title: string;
  /** captcha, cookie, error, loading, or ready — plus a short reason. */
  state: string;
  /** Indented aria tree; interactive lines carry `[ref=eN]` handles. */
  tree: string;
  truncated: boolean;
}

export interface BrowserFoundElement {
  ref: string;
  role: string;
  name: string;
  value: string;
}

export interface BrowserFindResult {
  tabId: string;
  matches: BrowserFoundElement[];
}

export interface BrowserPageText {
  tabId: string;
  url: string;
  title: string;
  state: string;
  text: string;
  truncated: boolean;
}

export interface BrowserPageExtraction {
  tabId: string;
  url: string;
  title: string;
  metadata: {
    title: string;
    description: string | null;
    canonicalUrl: string | null;
    language: string | null;
    author: string | null;
    publishedTime: string | null;
    modifiedTime: string | null;
    siteName: string | null;
  };
  headings: Array<{ level: number; text: string }>;
  sections: Array<{ heading: string | null; level: number | null; text: string }>;
  tables: Array<{ caption: string | null; headers: string[]; rows: string[][] }>;
  links: Array<{ text: string | null; url: string }>;
  items: Array<{ text: string; ref: string | null }>;
  fields: Array<{ name: string; value: string; role: string; ref: string | null }>;
  state: string;
  truncated: boolean;
}

export interface BrowserActionOutcome {
  tabId: string;
  /** URL after the action — a click that navigated says so here. */
  url: string;
  detail: string | null;
  matched?: boolean | null;
  state?: string | null;
  urlChanged?: boolean | null;
  textChars?: number | null;
  textCharsDelta?: number | null;
  listboxOpen?: boolean | null;
}

/**
 * One interaction, addressed by a `[ref=eN]` handle from a snapshot.
 * `direction` is a `String` on the Rust side; this is an input, so the
 * renderer may be stricter.
 */
export type BrowserAction = WireSubtype<
  Bindings.BrowserAction,
  | { kind: "click"; ref: string }
  | { kind: "type"; ref: string; text: string; submit?: boolean }
  | { kind: "select"; ref: string; value: string }
  | { kind: "hover"; ref: string }
  | {
      kind: "drag";
      ref: string;
      toRef?: string;
      startX?: number;
      startY?: number;
      endX?: number;
      endY?: number;
      deltaX?: number;
      deltaY?: number;
      steps?: number;
    }
  | { kind: "pressKey"; key: string; modifiers?: string[] }
  | { kind: "scroll"; ref?: string; direction: "up" | "down" | "left" | "right"; amount?: number }
  | {
      kind: "waitFor";
      text?: string;
      ref?: string;
      urlIncludes?: string;
      quietMs?: number;
      minCount?: number;
      timeoutMs?: number;
    }
>;

/**
 * Sidebar markers resolve by `headRefName` — a PR belongs to its head branch,
 * not to whichever session was mid-turn when the poller looked. Null on rows
 * recorded before the branch was stored; those still attach to the observing
 * workspace.
 */
export type GhPrRecord = Retype<
  Bindings.GhPrRecord,
  {
    lastSeenCheckState: GhCheckState;
    /** Upper-case state from `gh pr view --json state`. Null when unknown. */
    prState: GhPrState | null;
  }
>;

export type GhPrState = "OPEN" | "CLOSED" | "MERGED";

export type SessionPrSummary = Bindings.SessionPrSummary;
export type PrCleanupReport = Bindings.PrCleanupReport;

export type GhCheckState =
  | "unknown"
  | "pending"
  | "success"
  | "failure"
  | "neutral"
  | "cancelled"
  | "skipped";

export type LearningKind = "pitfall" | "convention" | "command";
export type ProjectSource = Bindings.ProjectSource;
export type SourceInput = Bindings.SourceInput;

export type Learning = Retype<Bindings.Learning, { kind: LearningKind }>;

export type MenuCommand = Bindings.MenuCommand;

declare global {
  interface Window {
    argmax?: ArgmaxApi;
  }
}
