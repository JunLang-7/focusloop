import type {
  AdaptiveTaskDraft,
  ConfirmDeleteDataRequest,
  ConfirmProposalRequest,
  DispatchEventRequest,
  EndSessionRequest,
  ExecuteProposalRequest,
  ImportMaterialRequest,
  AnswerSourceRequest,
  InsightRange,
  InsightsRequest,
  ListMoodsRequest,
  Locale,
  SaveMoodRequest,
  ProposeStructuralChangeRequest,
  QuizAnswerRequest,
  ResumeDecisionRequest,
  ResolveInterventionRequest,
  SetAmbientSoundRequest,
  SetOnboardedRequest,
  SetReminderEnabledRequest,
  SetReminderTimeRequest,
  SetClockFormatRequest,
  ClockFormat,
  SetLocaleRequest,
  SetPresenceModeRequest,
  PresenceMode,
  PreparationCommand,
  SetThemeRequest,
  SetShowMaterialTextRequest,
  SaveProviderRequest,
  DiscoverModelsRequest,
  ProviderIdRequest,
  SelectModelRequest,
  TestModelRequest,
  SimulatorCommand,
  StartSessionRequest,
  ThemePreference,
  TutorAskRequest,
  AgentMemoryScope,
  AgentMemoryWindow,
} from '@focusloop/shared-types';

/**
 * Payload builders shared by the preload script and the main-process validators.
 *
 * The renderer must never invent a payload shape: the same builder that the
 * preload sends with is the one the validator is tested against, so the two
 * sides of the bridge cannot drift apart.
 */
export const payload = {
  preparation: (command: PreparationCommand) => ({ command }),
  none: (): undefined => undefined,
  confirmShrink: (draft: AdaptiveTaskDraft): AdaptiveTaskDraft => draft,
  /**
   * The one builder whose value is a decision rather than data: it carries the learner's confirmation
   * through unchanged, so the field the validator insists on is the field the renderer had to supply.
   */
  confirmDeleteAllData: (request: ConfirmDeleteDataRequest): ConfirmDeleteDataRequest => ({
    confirmed: request.confirmed,
  }),
  courseId: (courseId: string): { courseId: string } => ({ courseId }),
  sessionId: (sessionId: string): { sessionId: string } => ({ sessionId }),
  memoryList: (
    sessionId: string,
    scope: AgentMemoryScope,
    window: AgentMemoryWindow = {},
  ): { sessionId: string; scope: AgentMemoryScope } & AgentMemoryWindow => ({
    sessionId,
    scope,
    ...window,
  }),
  preferenceDelete: (id: string, sessionId: string): { id: string; sessionId: string } => ({
    id,
    sessionId,
  }),
  startSession: (courseId: string): StartSessionRequest => ({ courseId }),
  endSession: (sessionId: string, reason: EndSessionRequest['reason']): EndSessionRequest => ({
    sessionId,
    reason,
  }),
  importMaterial: (fileName: string, content: string): ImportMaterialRequest => ({
    fileName,
    content,
  }),
  resumeDecision: (checkpointId: string): ResumeDecisionRequest => ({ checkpointId }),
  resolveIntervention: (request: ResolveInterventionRequest): ResolveInterventionRequest => request,
  simulatorCommand: (
    command: SimulatorCommand['command'],
    sessionId: string,
    durationMs?: number,
  ): SimulatorCommand => ({
    command,
    sessionId,
    ...(durationMs === undefined ? {} : { durationMs }),
  }),
  setLocale: (locale: Locale): SetLocaleRequest => ({ locale }),
  setTheme: (theme: ThemePreference): SetThemeRequest => ({ theme }),
  setShowMaterialText: (showMaterialText: boolean): SetShowMaterialTextRequest => ({
    showMaterialText,
  }),
  setAmbientSound: (ambientSound: boolean): SetAmbientSoundRequest => ({ ambientSound }),
  setReminderEnabled: (reminderEnabled: boolean): SetReminderEnabledRequest => ({
    reminderEnabled,
  }),
  setReminderTime: (reminderTime: string): SetReminderTimeRequest => ({ reminderTime }),
  setOnboarded: (onboarded: boolean): SetOnboardedRequest => ({ onboarded }),
  setClockFormat: (clockFormat: ClockFormat): SetClockFormatRequest => ({ clockFormat }),
  setPresenceMode: (
    presenceMode: PresenceMode,
    presenceShortcut?: string,
    presenceMuted?: boolean,
  ): SetPresenceModeRequest => ({
    presenceMode,
    ...(presenceShortcut !== undefined && { presenceShortcut }),
    ...(presenceMuted !== undefined && { presenceMuted }),
  }),
  saveLlmProvider: (request: SaveProviderRequest): SaveProviderRequest => ({
    provider: request.provider,
    ...(request.apiKey === undefined ? {} : { apiKey: request.apiKey }),
  }),
  discoverLlmModels: (request: DiscoverModelsRequest): DiscoverModelsRequest => ({
    provider: request.provider,
    ...(request.apiKey === undefined ? {} : { apiKey: request.apiKey }),
  }),
  providerId: (request: ProviderIdRequest): ProviderIdRequest => ({
    providerConfigId: request.providerConfigId,
  }),
  selectLlmModel: (request: SelectModelRequest): SelectModelRequest => ({
    selection: request.selection,
  }),
  testLlmModel: (request: TestModelRequest): TestModelRequest => ({
    providerConfigId: request.providerConfigId,
    modelId: request.modelId,
  }),
  insights: (range: InsightRange): InsightsRequest => ({ range }),
  listMoods: (limit: number): ListMoodsRequest => ({ limit }),
  saveMood: (mood: number, note: string): SaveMoodRequest => ({ mood, note }),
  askTutor: (request: TutorAskRequest): TutorAskRequest => request,
  dispatchEvent: (request: DispatchEventRequest): DispatchEventRequest => request,
  answerQuiz: (request: QuizAnswerRequest): QuizAnswerRequest => request,
  answerSourcePath: (path: string): AnswerSourceRequest => ({ path }),
  proposeStructuralChange: (
    request: ProposeStructuralChangeRequest,
  ): ProposeStructuralChangeRequest => request,
  confirmProposal: (request: ConfirmProposalRequest): ConfirmProposalRequest => request,
  executeProposal: (request: ExecuteProposalRequest): ExecuteProposalRequest => request,
} as const;

export type PayloadBuilder = typeof payload;
