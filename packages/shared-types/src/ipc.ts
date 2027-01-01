import type {
  ActiveModelSelection,
  LlmSettings,
  SaveProviderRequest,
  ProviderIdRequest,
  SelectModelRequest,
  TestModelRequest,
  TestModelResult,
  DiscoverModelsRequest,
  DiscoverModelsResult,
} from './llm-settings';
import type { AdaptiveTaskDraft } from './adaptive-task';
import type { Course, StudyChoice } from './course';
import type { QuizAnswerRequest, QuizAnswerResult } from './quiz';
import type { AnswerSourceResponse } from './answer-source';
import type { LearningCheckpoint } from './checkpoint';
import type { DashboardSummary } from './dashboard';
import type { AgentProposalProposedEvent, LearningEvent, SessionEndReason } from './events';
import type {
  AgentMemoryListResult,
  AgentMemoryScope,
  AgentMemorySummaryResult,
  AgentMemoryWindow,
  EpisodicCleanupResult,
} from './memory';
import type { WeeklyReflection } from './reflection';
import type {
  LearnerPreferenceCandidatesResult,
  LearnerPreferenceListResult,
  PreferenceDeleteResult,
} from './learner-preference';
import type { InterventionDecision, InterventionOutcome } from './intervention';
import type { RescueView } from './rescue';
import type { InsightsRequest, InsightsSummary } from './insights';
import type { MaterialDocument } from './material';
import type { ListMoodsRequest, MoodEntry, SaveMoodRequest } from './mood';
import type { PreparationCommand, PreparationView } from './preparation';
import type { AppSettings, ClockFormat, Locale, PresenceMode, ThemePreference } from './settings';
import type { PresenceLog } from './presence';
import type { UsageSettings, UsageSnapshot } from './usage';
import type { ResumeCardView } from './resume';
import type { LearningSession, SessionProgress } from './session';
import type { LearningState } from './state';
import type { TutorAnswer, TutorAskRequest } from './tutor';
import type {
  AgentProposal,
  AgentProposalKind,
  ConfirmProposalRequest,
  ExecuteProposalRequest,
  ProposalConfirmResult,
  ProposalDeclineResult,
  ProposalExecuteResult,
} from './proposal';

/**
 * The ONLY surface the renderer may reach. Everything else in the renderer runs
 * with `contextIsolation: true` and `nodeIntegration: false`.
 */
export const IPC_CHANNELS = {
  getAppVersion: 'focusloop:app:get-version',
  getRuntimeInfo: 'focusloop:app:get-runtime-info',
  listCourses: 'focusloop:course:list',
  getCourse: 'focusloop:course:get',
  planMaterial: 'focusloop:material:plan',
  importMaterial: 'focusloop:material:import',
  listMaterials: 'focusloop:material:list',
  startSession: 'focusloop:session:start',
  endSession: 'focusloop:session:end',
  getCurrentSession: 'focusloop:session:current',
  getSessionProgress: 'focusloop:session:progress',
  previewShrink: 'focusloop:session:preview-shrink',
  confirmShrink: 'focusloop:session:confirm-shrink',
  dispatchEvent: 'focusloop:event:dispatch',
  answerQuiz: 'focusloop:quiz:answer',
  pickAnswerSource: 'focusloop:answer:pick-source',
  extractAnswerSource: 'focusloop:answer:extract-source',
  listEvents: 'focusloop:event:list',
  getCheckpoint: 'focusloop:checkpoint:latest',
  createCheckpoint: 'focusloop:checkpoint:create',
  getResumeCard: 'focusloop:resume:get',
  acceptResume: 'focusloop:resume:accept',
  dismissResume: 'focusloop:resume:dismiss',
  getDashboard: 'focusloop:dashboard:get',
  getInsights: 'focusloop:insights:get',
  getMood: 'focusloop:mood:get',
  listMoods: 'focusloop:mood:list',
  saveMood: 'focusloop:mood:save',
  memorySummary: 'focusloop:agent:memory-summary',
  memoryList: 'focusloop:agent:memory-list',
  memoryClear: 'focusloop:agent:memory-clear',
  preferencesList: 'focusloop:agent:preferences-list',
  preferenceCandidates: 'focusloop:agent:preference-candidates',
  preferenceDelete: 'focusloop:agent:preference-delete',
  memoryCleanup: 'focusloop:agent:memory-cleanup',
  weeklyReflection: 'focusloop:reflection:weekly',
  proposeStructuralChange: 'focusloop:agent:propose',
  confirmProposal: 'focusloop:agent:confirm-proposal',
  declineProposal: 'focusloop:agent:decline-proposal',
  executeProposal: 'focusloop:agent:execute-proposal',
  askTutor: 'focusloop:tutor:ask',
  listOutcomes: 'focusloop:outcome:list',
  resolveIntervention: 'focusloop:intervention:resolve',
  getPendingRescue: 'focusloop:intervention:pending-rescue',
  generateRescueText: 'focusloop:intervention:generate-rescue-text',
  resolveRescue: 'focusloop:intervention:resolve-rescue',
  simulateEvent: 'focusloop:simulator:dispatch',
  getSimulatorAvailability: 'focusloop:simulator:available',
  getBridgeInfo: 'focusloop:bridge:info',
  getSettings: 'focusloop:settings:get',
  setLocale: 'focusloop:settings:set-locale',
  setTheme: 'focusloop:settings:set-theme',
  setShowMaterialText: 'focusloop:settings:set-material-text',
  setAmbientSound: 'focusloop:settings:set-ambient-sound',
  setReminderEnabled: 'focusloop:settings:set-reminder-enabled',
  setReminderTime: 'focusloop:settings:set-reminder-time',
  setOnboarded: 'focusloop:settings:set-onboarded',
  setClockFormat: 'focusloop:settings:set-clock-format',
  setPresenceMode: 'focusloop:settings:set-presence-mode',
  getPreparation: 'focusloop:preparation:get',
  changePreparation: 'focusloop:preparation:change',
  onPreparation: 'focusloop:preparation:changed',
  getPresenceLog: 'focusloop:presence:log',
  clearPresenceLog: 'focusloop:presence:clear-log',
  getUsage: 'focusloop:usage:get',
  setUsage: 'focusloop:usage:set',
  clearUsage: 'focusloop:usage:clear',
  usagePair: 'focusloop:usage:pair',
  extendUsage: 'focusloop:usage:extend',
  getModelSettings: 'focusloop:model:settings',
  getLlmSettings: 'focusloop:llm:settings',
  saveLlmProvider: 'focusloop:llm:save-provider',
  removeLlmProvider: 'focusloop:llm:remove-provider',
  clearLlmProviderKey: 'focusloop:llm:clear-key',
  selectLlmModel: 'focusloop:llm:select-model',
  testLlmModel: 'focusloop:llm:test-model',
  discoverLlmModels: 'focusloop:llm:discover-models',
  getDataInfo: 'focusloop:data:info',
  openDataFolder: 'focusloop:data:open-folder',
  deleteAllData: 'focusloop:data:delete-all',
  subscribeEvents: 'focusloop:event:subscribe',
  unsubscribeEvents: 'focusloop:event:unsubscribe',
  onDispatch: 'focusloop:event:push',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export interface RuntimeInfo {
  readonly appVersion: string;
  readonly electronVersion: string;
  readonly chromeVersion: string;
  readonly nodeVersion: string;
  readonly platform: string;
  readonly simulatorEnabled: boolean;
  readonly providerId: string;
  readonly providerModel: string;
  readonly providerOffline: boolean;
  /** True when the last runtime call failed over to the fallback provider. */
  readonly providerDegraded: boolean;
}

/**
 * The model the app is using, and whether the learner can change it (#255).
 *
 * Deliberately not the key: the renderer displays this and never holds the secret. `keySource` is
 * here because "I saved a key and nothing changed" is the failure this surface has to prevent — an
 * environment variable outranks a stored key, and the learner deserves to be told which one is in
 * force rather than watching their own input do nothing.
 */
export interface ModelSettings {
  readonly providerId: string;
  readonly providerModel: string;
  /** True while local-only is selected or the selected provider has no usable credential. */
  readonly offline: boolean;
  /** True when the last runtime call failed over to the fallback provider. */
  readonly degraded: boolean;
  readonly keySource: 'environment' | 'stored' | 'none';
  /** False when this machine has no OS keychain: a key cannot be stored, and the surface says so. */
  readonly canStore: boolean;
  readonly selection: ActiveModelSelection | null;
  readonly verified: boolean;
}

/**
 * How long a model key may be.
 *
 * A bound rather than a format: provider keys are opaque strings that change shape between providers
 * and between their own versions, so anything that pattern-matched them would reject a valid key the
 * day the provider changed. What has to be true of a value arriving from the renderer and going to
 * disk is that it is a string, and that it is not an unbounded one.
 */
export const MODEL_API_KEY_MAX_LENGTH = 512;

export interface StudyPreview {
  readonly course: Course;
  readonly token: string;
  readonly mode: 'local' | 'ai' | 'fallback' | 'existing';
  readonly partial: boolean;
}
export interface ImportMaterialRequest {
  readonly planToken?: string;
  readonly choices?: readonly StudyChoice[];

  readonly fileName: string;
  readonly content: string;
}

export interface ImportMaterialResponse {
  readonly materialId: string;
  readonly title: string;
  readonly conceptsCreated: number;
  readonly microTasksCreated: number;
  readonly warnings: readonly string[];
}

export interface StartSessionRequest {
  readonly courseId: string;
}

export interface StartSessionResponse {
  readonly session: LearningSession;
  readonly checkpoint: LearningCheckpoint | null;
  readonly resumeCard: ResumeCardView | null;
}

export interface EndSessionRequest {
  readonly sessionId: string;
  readonly reason: SessionEndReason;
}

export interface DispatchEventRequest {
  readonly sessionId: string;
  readonly type: LearningEvent['type'];
  readonly source: LearningEvent['source'];
  readonly payload: Record<string, unknown>;
  /** Optional ISO timestamp; defaults to now. Used by deterministic replay. */
  readonly at?: string;
  /**
   * Optional caller-supplied id. The desktop–extension bridge sends the id it
   * already assigned so a reconnect cannot apply the same event twice.
   */
  readonly eventId?: string;
}

export interface DispatchEventResponse {
  readonly event: LearningEvent;
  readonly state: LearningState;
  readonly checkpoint: LearningCheckpoint | null;
  readonly resumeCard: ResumeCardView | null;
  /** Non-null whenever the policy produced something other than NO_ACTION. */
  readonly decision: InterventionDecision | null;
  readonly interventionId: string | null;
  readonly rescue: RescueView | null;
}

/**
 * What answering a quiz comes back with.
 *
 * A dispatch's response *and* the verdict, because answering a quiz is a dispatch: the state machine
 * moves on `QUIZ_CORRECT` / `QUIZ_INCORRECT`, the policy may speak, and the screen needs all of that
 * as well as the right/wrong it has to show. Returning only the verdict would leave the screen to make
 * a second call and reconcile two answers, and returning only the dispatch would leave the learner
 * without the explanation.
 */
export interface QuizAnswerResponse extends DispatchEventResponse {
  readonly quiz: QuizAnswerResult;
}

/** The path of a file the learner chose or dropped: the only input reading a file needs. */
export interface AnswerSourceRequest {
  readonly study?: true;
  readonly path: string;
}

export interface ResolveInterventionRequest {
  readonly interventionId: string;
  readonly accepted: boolean;
  readonly dismissed: boolean;
  readonly taskCompleted: boolean;
  readonly quizOutcome?: 'correct' | 'incorrect' | null;
}

export interface ResolveRescueRequest {
  readonly sessionId: string;
  readonly interventionId: string;
  readonly resolution: 'accept' | 'dismiss' | 'continue';
}

export interface ResolveRescueResponse {
  readonly outcome: InterventionOutcome | null;
  readonly rescue: RescueView | null;
}

export interface SessionSnapshot {
  readonly session: LearningSession;
  readonly progress: SessionProgress;
  readonly courseTitle: string | null;
  readonly checkpoints: readonly LearningCheckpoint[];
}

export interface ResumeDecisionRequest {
  readonly checkpointId: string;
}

export interface ResumeDecisionResponse {
  readonly timing: ResumeCardView['timing'];
  readonly state: LearningState;
  readonly outcome: InterventionOutcome | null;
}

export interface SimulatorCommand {
  readonly command: 'distraction' | 'return' | 'confusion' | 'overload' | 'success';
  readonly sessionId: string;
  /**
   * For `return`: how long the absence was, in milliseconds.
   *
   * The demo's own interruption is 30 seconds, which is the short tier, so before this the long card
   * could only be reached by waiting a day (#192). A test says how long it was away, and the gap is
   * then read from the event exactly as an extension's `awayMs` is read — nothing here fakes a clock.
   * Omitted means the demo's own 30 seconds.
   */
  readonly durationMs?: number;
}

export interface SimulatorAvailability {
  readonly enabled: boolean;
  readonly reason: string;
}

/**
 * A proposal left for the learner, plus the event that announces it.
 *
 * Both null together: a session that does not exist cannot be proposed against, and there is then
 * nothing to announce.
 */
export interface ProposeStructuralChangeResponse {
  readonly proposal: AgentProposal | null;
  readonly event: AgentProposalProposedEvent | null;
}

export interface ProposeStructuralChangeRequest {
  readonly sessionId: string;
  readonly kind: AgentProposalKind;
  readonly payload: Record<string, unknown>;
  readonly createdBy: string;
  readonly idempotencyKey: string;
  readonly ttlMs?: number;
}

/**
 * Everything the extension needs to pair with this desktop instance.
 * The token is per-run and only valid on loopback.
 */
export interface BridgeInfo {
  readonly running: boolean;
  readonly url: string;
  readonly token: string;
  readonly protocolVersion: number;
  readonly connections: number;
}

export interface SetLocaleRequest {
  readonly locale: Locale;
}

export interface SetThemeRequest {
  readonly theme: ThemePreference;
}

export interface SetShowMaterialTextRequest {
  readonly showMaterialText: boolean;
}

export interface SetAmbientSoundRequest {
  readonly ambientSound: boolean;
}

export interface SetReminderEnabledRequest {
  readonly reminderEnabled: boolean;
}

export interface SetReminderTimeRequest {
  /** `HH:MM`, 24-hour. */
  readonly reminderTime: string;
}

export interface SetOnboardedRequest {
  readonly onboarded: boolean;
}

export interface SetClockFormatRequest {
  readonly clockFormat: ClockFormat;
}

export interface SetPresenceModeRequest {
  readonly presenceMode: PresenceMode;
  readonly presenceShortcut?: string;
  readonly presenceMuted?: boolean;
}

/**
 * Where the learner's data is. Both paths are the main process's answer, not the renderer's guess:
 * `directory` is `app.getPath('userData')` and `databasePath` is the file the store actually opened,
 * so what the UI shows cannot drift from where the data is.
 */
export interface DataInfo {
  readonly directory: string;
  readonly databasePath: string;
}

/** `opened` is false when the OS would not show the folder; the renderer says so rather than nothing. */
export interface OpenDataFolderResponse {
  readonly opened: boolean;
}

/**
 * A deletion carries the confirmation the learner pressed, not only the fact that a button was pressed.
 *
 * The dialog is what asks the question. This is what stops every other path to `deleteAllData` from
 * being one call away from an empty database, and it keeps the decision visible on the wire, where the
 * validator can refuse a payload that does not carry it.
 */
export interface ConfirmDeleteDataRequest {
  readonly confirmed: true;
}

/** Why the data is still there. A token the renderer translates, never a sentence from the OS. */
export type DeleteDataFailureReason = 'locked' | 'failed';

/**
 * What the deletion did, in the process's own words.
 *
 * `ok` is what the learner is told, so it is derived from the file being gone rather than from the code
 * path having run: a delete that reports success while the database is still on disk is the one outcome
 * this feature must not have.
 */
export interface DeleteDataResponse {
  readonly ok: boolean;
  readonly reason: DeleteDataFailureReason | null;
  /** The files this call removed, so a report can be checked against the disk rather than trusted. */
  readonly removed: readonly string[];
  /**
   * The files that are still there, which is not the same as "nothing was removed": the database can be
   * gone while a sidecar that holds its page images is not. Empty in the ordinary case.
   *
   * A leftover file is not by itself a reason the app cannot be used again, but it is the state in which
   * that can happen: the reopen has to get past whatever kept the file there. `usable` is what reports it.
   */
  readonly leftBehind: readonly string[];
  /**
   * False when the database could not be opened again after the delete, which is not the same question as
   * `ok`: the learner's data can be gone while nothing in the app works until it is restarted. The two are
   * reported separately because either one can be true on its own.
   */
  readonly usable: boolean;
}

/** Typed, promise-based API exposed as `window.focusloop`. */
export interface FocusLoopApi {
  getAppVersion(): Promise<string>;
  getRuntimeInfo(): Promise<RuntimeInfo>;

  listCourses(): Promise<readonly Course[]>;
  getCourse(courseId: string): Promise<Course | null>;
  planMaterial?(request: ImportMaterialRequest & { online: boolean }): Promise<StudyPreview>;
  importMaterial(request: ImportMaterialRequest): Promise<ImportMaterialResponse>;
  /**
   * The parsed documents behind imported courses. Their sections hold the text that was uploaded,
   * which is the only place it is kept: a course carries concept summaries and tasks, never the
   * material itself.
   */
  listMaterials(): Promise<readonly MaterialDocument[]>;

  startSession(request: StartSessionRequest): Promise<StartSessionResponse>;
  endSession(request: EndSessionRequest): Promise<LearningSession>;
  getCurrentSession(): Promise<SessionSnapshot | null>;
  getSessionProgress(sessionId: string): Promise<SessionProgress | null>;
  previewShrink(): Promise<AdaptiveTaskDraft | null>;
  /** True when applied, false when the draft is stale. */
  confirmShrink(draft: AdaptiveTaskDraft): Promise<boolean>;

  dispatchEvent(request: DispatchEventRequest): Promise<DispatchEventResponse>;
  /**
   * Answers the quiz attached to a step, and is told whether it was right.
   *
   * A channel of its own rather than a `dispatchEvent` with a `QUIZ_CORRECT` in it, because the screen
   * does not know which of the two it is: it sends the option the learner picked and the main process
   * compares it against the course row. A renderer that decided this would be grading its own
   * homework — and it is the one caller that could be wrong about the answer without anyone noticing.
   */
  answerQuiz(request: QuizAnswerRequest): Promise<QuizAnswerResponse>;
  /**
   * Reads the text out of a file the learner picks, for the answer box.
   *
   * The dialog is in the main process because that is where a file can be read at all, and because the
   * path never has to exist in the renderer: the learner names a file through the operating system's own
   * picker and gets back text. Cancelling is not a refusal — the response has neither a source nor a
   * reason for one.
   */
  pickAnswerSource(): Promise<AnswerSourceResponse>;
  /**
   * The same, for a path that is already known.
   *
   * Its caller is a drop: a file dragged onto the window arrives as a path, and asking the learner to
   * pick it again from a dialog would be asking them to do the same thing twice. Nothing on screen types
   * a path — the picker is the only producer of one — and the file is read locally and never sent.
   */
  readStudyDocument?(file: File): Promise<AnswerSourceResponse>;
  extractAnswerSource(request: AnswerSourceRequest): Promise<AnswerSourceResponse>;
  listEvents(sessionId: string): Promise<readonly LearningEvent[]>;

  getLatestCheckpoint(sessionId: string): Promise<LearningCheckpoint | null>;
  createCheckpoint(sessionId: string): Promise<LearningCheckpoint>;

  getResumeCard(sessionId: string): Promise<ResumeCardView | null>;
  acceptResume(request: ResumeDecisionRequest): Promise<ResumeDecisionResponse>;
  dismissResume(request: ResumeDecisionRequest): Promise<ResumeDecisionResponse>;

  getDashboard(): Promise<DashboardSummary>;
  listOutcomes(sessionId: string): Promise<readonly InterventionOutcome[]>;
  resolveIntervention(request: ResolveInterventionRequest): Promise<InterventionOutcome | null>;
  getPendingRescue(sessionId: string): Promise<RescueView | null>;
  /**
   * One budgeted generation pass for the active HINT/EXAMPLE card (#205): returns the view with a
   * `model-generated` grounding, or `null` when nothing changes — the renderer keeps the grounded
   * quote. Offline, a failure and an invalid line all arrive as `null`; none of them is an error.
   */
  generateRescueText(sessionId: string): Promise<RescueView | null>;
  resolveRescue(request: ResolveRescueRequest): Promise<ResolveRescueResponse>;

  getSimulatorAvailability(): Promise<SimulatorAvailability>;
  simulate(command: SimulatorCommand): Promise<DispatchEventResponse>;
  getBridgeInfo(): Promise<BridgeInfo>;

  getSettings(): Promise<AppSettings>;
  setLocale(request: SetLocaleRequest): Promise<AppSettings>;
  setTheme(request: SetThemeRequest): Promise<AppSettings>;
  setShowMaterialText(request: SetShowMaterialTextRequest): Promise<AppSettings>;
  setAmbientSound(request: SetAmbientSoundRequest): Promise<AppSettings>;
  setReminderEnabled(request: SetReminderEnabledRequest): Promise<AppSettings>;
  setReminderTime(request: SetReminderTimeRequest): Promise<AppSettings>;
  setOnboarded(request: SetOnboardedRequest): Promise<AppSettings>;
  setClockFormat(request: SetClockFormatRequest): Promise<AppSettings>;
  setPresenceMode(request: SetPresenceModeRequest): Promise<AppSettings>;
  /**
   * The presence experiment's own measurements: per-session foreground ratios and the resume
   * notification counters.
   *
   * Local like everything else, and an instrument rather than a feature: nothing here leaves the
   * machine, and nothing on any screen depends on it. The learner who wants the numbers can read
   * them; the learner who does not is never shown them.
   */
  getPreparation(): Promise<PreparationView>;
  changePreparation(command: PreparationCommand): Promise<PreparationView>;
  onPreparation(listener: (view: PreparationView) => void): () => void;
  getPresenceLog(): Promise<PresenceLog>;
  clearPresenceLog(): Promise<void>;
  getUsage(): Promise<UsageSnapshot>;
  setUsage(settings: UsageSettings): Promise<UsageSnapshot>;
  clearUsage(): Promise<UsageSnapshot>;
  usagePair(request: UsagePairRequest): Promise<string>;
  extendUsage(key: string): Promise<UsageSnapshot>;

  /** Runtime identity and non-secret provider configuration. */
  getModelSettings(): Promise<ModelSettings>;
  getLlmSettings(): Promise<LlmSettings>;
  saveLlmProvider(request: SaveProviderRequest): Promise<LlmSettings>;
  removeLlmProvider(request: ProviderIdRequest): Promise<LlmSettings>;
  clearLlmProviderKey(request: ProviderIdRequest): Promise<LlmSettings>;
  selectLlmModel(request: SelectModelRequest): Promise<LlmSettings>;
  testLlmModel(request: TestModelRequest): Promise<TestModelResult>;
  discoverLlmModels(request: DiscoverModelsRequest): Promise<DiscoverModelsResult>;

  /**
   * Where the local database is. Local-first, so this is the whole of it: one directory, one file, and
   * a button that opens the folder so the learner can see it for themselves instead of trusting a page.
   */
  getDataInfo(): Promise<DataInfo>;
  openDataFolder(): Promise<OpenDataFolderResponse>;
  /**
   * Deletes everything FocusLoop has stored and returns the app to a first-run state.
   *
   * Takes the confirmation rather than assuming it, and reports what happened instead of promising it:
   * see `DeleteDataResponse`.
   */
  deleteAllData(request: ConfirmDeleteDataRequest): Promise<DeleteDataResponse>;

  getInsights(request: InsightsRequest): Promise<InsightsSummary>;

  /** The day's wellbeing check-in, and its history, newest first. */
  getMood(): Promise<MoodEntry | null>;
  listMoods(request: ListMoodsRequest): Promise<readonly MoodEntry[]>;
  saveMood(request: SaveMoodRequest): Promise<MoodEntry>;
  /**
   * What agent memory exists for a session, per source (AG7.5): count, newest time, opaque clear.
   *
   * Metadata only — the result is the panel's whole input, and the no-content scan in the engine's
   * spec is what keeps it that way. Refused for another session and when nothing is running.
   */
  getMemorySummary(sessionId: string): Promise<AgentMemorySummaryResult>;
  /** One scope's items, newest first and bounded — source and time, never content (AG7.5). */
  listMemory(
    sessionId: string,
    scope: AgentMemoryScope,
    window?: AgentMemoryWindow,
  ): Promise<AgentMemoryListResult>;
  /**
   * Draws the retention line and removes what is past it, across sessions (AG7.3).
   *
   * The running session is spared by construction, a run that removes nothing writes no audit row,
   * and course tables are never in reach. Read-only for the renderer: it reports what happened.
   */
  cleanupOldEpisodicMemory(): Promise<EpisodicCleanupResult>;
  /**
   * This week as counts and quoted preferences (AG6.5) — cross-session like the dashboard's views,
   * every line carrying the rows behind it. No args: the window comes from the engine's clock.
   */
  getWeeklyReflection(): Promise<WeeklyReflection>;
  /** Clears session memory through the tested engine path (ADR 0001); null when the session is not. */
  clearAgentMemory(sessionId: string): Promise<{ clearedAt: string; actor: string } | null>;
  /** This session's stored preferences, newest first; refused like the memory reads (AG7.4). */
  listPreferences(sessionId: string): Promise<LearnerPreferenceListResult>;
  /** This session's suggestion candidates (AG6.6) — derived with evidence, stored nowhere. */
  listPreferenceCandidates(sessionId: string): Promise<LearnerPreferenceCandidatesResult>;
  /**
   * Deletes one preference (AG7.6). Idempotent — the second delete of an id is `deleted: false`,
   * not an error — and another session's row is a refusal, never a row that quietly vanished.
   */
  deletePreference(request: {
    readonly id: string;
    readonly sessionId: string;
  }): Promise<PreferenceDeleteResult>;

  /**
   * Builds a structural proposal bound to the session's current state.
   * The learner must `confirmProposal` before `executeProposal` will run it.
   *
   * Returns the proposal **and** its `AGENT_PROPOSAL_PROPOSED` event: the event is what the push
   * carries to the renderer, and returning it rather than making the handler reconstruct it keeps
   * one writer of the id, the timestamp and the payload (#209).
   */
  proposeStructuralChange(
    request: ProposeStructuralChangeRequest,
  ): Promise<ProposeStructuralChangeResponse>;
  confirmProposal(request: ConfirmProposalRequest): Promise<ProposalConfirmResult>;
  /** Saves the learner's decline on the existing proposal; no preference is written. */
  declineProposal(request: ConfirmProposalRequest): Promise<ProposalDeclineResult>;
  executeProposal(request: ExecuteProposalRequest): Promise<ProposalExecuteResult>;

  /**
   * Asks the tutor about the step the learner is on, and gets back either an answer, a rejection or a
   * fallback.
   *
   * One channel rather than three, because the result is a discriminated union the renderer has to
   * branch on anyway: splitting "ask" from "ask again" would put the retry budget on the wrong side of
   * the boundary. **The renderer sends the question and nothing else** — the transcript lives in the
   * main process, because it becomes text the model reads as its own prior output.
   */
  askTutor(request: TutorAskRequest): Promise<TutorAnswer>;

  /**
   * What the engine just did, whoever caused it (#204): the same response a renderer action gets back.
   *
   * The whole response rather than only its event, because the decision is part of the news. An event
   * this window did not cause — the bridge's, the tick's, a demo command — can still be answered with
   * an intervention, and a response reduced to its event left that answer on the main process side of
   * the boundary: the panel shows what the decision was, so a listener that cannot see the decision
   * cannot show it. Returns an unsubscribe function.
   */
  onDispatch(listener: (response: DispatchEventResponse) => void): () => void;
}

export type UsageScope = 'douyin' | 'browsers' | 'both';
export type UsagePairRequest =
  | { action: 'invite'; host: string; scope: UsageScope }
  | { action: 'join'; code: string; scope: UsageScope }
  | { action: 'preview'; code: string }
  | { action: 'revoke' };
