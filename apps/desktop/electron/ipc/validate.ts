import {
  isAdaptiveTaskDraft,
  type AdaptiveTaskDraft,
  isAgentProposalKind,
  isClockFormat,
  isInsightRange,
  isLocale,
  isMoodValue,
  isPresenceMode,
  isPresenceShortcut,
  isPreparationMinutes,
  type PreparationCommand,
  isReminderTime,
  MOOD_NOTE_MAX_CHARACTERS,
  isStuckReason,
  isThemePreference,
  isTutorMode,
  LEARNER_ANSWER_CHARACTERS,
  LEARNING_EVENT_TYPES,
  MODEL_API_KEY_MAX_LENGTH,
  QUIZ_LIMITS,
  SESSION_END_REASONS,
  TUTOR_LIMITS,
  type ConfirmDeleteDataRequest,
  type ConfirmProposalRequest,
  type DispatchEventRequest,
  type ExecuteProposalRequest,
  type ProposeStructuralChangeRequest,
  type EndSessionRequest,
  type ImportMaterialRequest,
  type InsightsRequest,
  type ListMoodsRequest,
  type SaveMoodRequest,
  type LearningEvent,
  type QuizAnswerRequest,
  type ResumeDecisionRequest,
  type ResolveInterventionRequest,
  type ResolveRescueRequest,
  type SessionEndReason,
  type SetAmbientSoundRequest,
  type SetOnboardedRequest,
  type SetReminderEnabledRequest,
  type SetReminderTimeRequest,
  type SetClockFormatRequest,
  type SetLocaleRequest,
  type SetPresenceModeRequest,
  type UsageSettings,
  parseProviderConfig,
  parseProviderConnection,
  type DiscoverModelsRequest,
  parseModelSelection,
  type SaveProviderRequest,
  type SelectModelRequest,
  type TestModelRequest,
  type ProviderIdRequest,
  type SetThemeRequest,
  type SetShowMaterialTextRequest,
  type SimulatorCommand,
  type StartSessionRequest,
  type TutorAskRequest,
  type AgentMemoryScope,
  type AgentMemoryWindow,
  type AnswerSourceRequest,
  AGENT_MEMORY_SCOPES,
} from '@focusloop/shared-types';
import { isHostname } from '../bridge/hostname';

/**
 * A payload the boundary refuses, naming the channel it arrived on so the main process can log where
 * it came from rather than just that something was malformed.
 */
export class IpcValidationError extends Error {
  readonly channel: string;

  constructor(channel: string, message: string) {
    super(`${channel}: ${message}`);
    this.name = 'IpcValidationError';
    this.channel = channel;
  }
}

export function parseUsageSettings(channel: string, value: unknown): UsageSettings {
  const { enabled, limits } = asRecord(channel, value);
  if (typeof enabled !== 'boolean') fail(channel, 'expected boolean enabled');
  const entries = asRecord(channel, limits);
  if (
    Object.getPrototypeOf(entries) !== Object.prototype &&
    Object.getPrototypeOf(entries) !== null
  )
    fail(channel, 'expected a limits dictionary');
  const checked: Record<string, number> = {};
  for (const [key, minutes] of Object.entries(entries)) {
    const valid =
      key === 'group:douyin' ||
      key === 'group:browsers' ||
      (key.startsWith('site:') && isHostname(key.slice(5))) ||
      (key === key.toLowerCase() && /^app:[^\\/:*?"<>|\p{Cc}]+\.exe$/u.test(key));
    if (!valid) fail(channel, 'invalid usage target');
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
      fail(channel, 'expected 1 to 1440 whole minutes');
    checked[key] = minutes;
  }
  return { enabled, limits: checked };
}

function fail(channel: string, message: string): never {
  throw new IpcValidationError(channel, message);
}

function asRecord(channel: string, value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(channel, 'expected an object payload');
  }
  return value as Record<string, unknown>;
}

export function parsePreparation(channel: string, value: unknown): PreparationCommand {
  const { command } = asRecord(channel, value);
  if (
    command === 'open' ||
    command === 'restart' ||
    command === 'focus' ||
    command === 'close' ||
    command === 'pair' ||
    command === 'pair-relay' ||
    command === 'unpair' ||
    isPreparationMinutes(command)
  )
    return command;
  return fail(channel, 'invalid preparation command');
}

function asString(channel: string, record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.length === 0) {
    fail(channel, `"${key}" must be a non-empty string`);
  }
  return value;
}

function asOptionalString(
  channel: string,
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') fail(channel, `"${key}" must be a string when present`);
  return value;
}

const EVENT_TYPES = new Set<string>(LEARNING_EVENT_TYPES);
const EVENT_SOURCES = new Set<string>(['user', 'extension', 'simulator', 'system', 'agent']);

/**
 * Events only the agent command layer may write.
 *
 * `AGENT_PROPOSAL_EXECUTED` exists to say "this proposal ran". The dispatch channel carries the whole
 * vocabulary and accepts every source, so without this gate a renderer could write that record — for
 * a proposal that never existed — and the audit trail would be forgeable by the very layer whose
 * privileged actions it is supposed to be evidence about.
 */
const AGENT_ONLY_EVENT_TYPES = new Set<string>(['AGENT_PROPOSAL_EXECUTED']);
const MAX_PAYLOAD_BYTES = 4 * 1024;

/** Validates the payload of `focusloop:event:dispatch`. */
export function parseDispatchRequest(channel: string, value: unknown): DispatchEventRequest {
  const record = asRecord(channel, value);
  const sessionId = asString(channel, record, 'sessionId');
  const type = asString(channel, record, 'type');
  if (!EVENT_TYPES.has(type)) fail(channel, `unknown learning event type "${type}"`);
  if (AGENT_ONLY_EVENT_TYPES.has(type)) {
    fail(channel, `"${type}" is written by the agent command layer, not dispatched`);
  }

  const source = asString(channel, record, 'source');
  if (!EVENT_SOURCES.has(source)) fail(channel, `unknown event source "${source}"`);

  const payload = record['payload'];
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    fail(channel, '"payload" must be an object');
  }
  if (JSON.stringify(payload).length > MAX_PAYLOAD_BYTES) {
    fail(channel, 'payload is too large');
  }
  const fields = payload as Record<string, unknown>;

  /*
   * Most event payloads are carried, not read, so the boundary leaves them opaque rather than
   * learning the shape of every event. `HELP_REQUESTED` is the exception: the policy turns its
   * `reason` into a decision about what the agent does next, so the value is acted on — and a value
   * that is only rejected later by `isStuckReason` has already been written verbatim into the
   * learner's event log by then.
   */
  if (type === 'HELP_REQUESTED') {
    // Absent is allowed; an explicit `null` is not, for the same reason as the reason below. A
    // `taskId` of `null` is a second spelling of absent, and it reaches the log verbatim.
    const taskId = fields['taskId'];
    if (taskId !== undefined && (typeof taskId !== 'string' || taskId.length === 0)) {
      fail(channel, '"taskId" must be a non-empty string when present');
    }
    const reason = fields['reason'];
    if (reason !== undefined && !isStuckReason(reason)) {
      fail(channel, '"reason" must be a known stuck reason when present');
    }
  }

  /*
   * `TASK_COMPLETED` is the other one that is read rather than carried, because its `answer` is the
   * learner's own prose: it is stored, it is shown back to them, and it is put in front of a model. The
   * engine bounds it too — the bridge writes through the same door — but a value this size is refused
   * here rather than silently cut there, so a caller that is not the screen is told rather than served.
   */
  if (type === 'TASK_COMPLETED') {
    const answer = fields['answer'];
    if (
      answer !== undefined &&
      (typeof answer !== 'string' || answer.length > LEARNER_ANSWER_CHARACTERS)
    ) {
      fail(
        channel,
        `"answer" must be a string of at most ${LEARNER_ANSWER_CHARACTERS} characters when present`,
      );
    }
  }

  /*
   * `TASK_ANSWERED` is read for the same reason and one more: it has nothing but the learner's prose, so
   * a payload missing it is not a thinner event but a broken one — it would be stored without its own
   * subject and then dropped from every agent context, which is a silent loss where a refusal is the
   * honest answer. Bounded here as well as in the engine because a value this size is refused at the
   * door rather than quietly cut behind it.
   */
  if (type === 'TASK_ANSWERED') {
    const taskId = fields['taskId'];
    if (typeof taskId !== 'string' || taskId.length === 0) {
      fail(channel, '"taskId" must be a non-empty string');
    }
    const text = fields['text'];
    if (typeof text !== 'string' || text.trim().length === 0) {
      fail(channel, '"text" must be a non-empty string');
    }
    if (text.length > LEARNER_ANSWER_CHARACTERS) {
      fail(channel, `"text" must be at most ${LEARNER_ANSWER_CHARACTERS} characters`);
    }
  }

  const at = asOptionalString(channel, record, 'at');
  const eventId = asOptionalString(channel, record, 'eventId');

  return {
    sessionId,
    type: type as LearningEvent['type'],
    source: source as LearningEvent['source'],
    payload: payload as Record<string, unknown>,
    ...(at === undefined ? {} : { at }),
    ...(eventId === undefined ? {} : { eventId }),
  };
}

export function parseStartSession(channel: string, value: unknown): StartSessionRequest {
  const record = asRecord(channel, value);
  return { courseId: asString(channel, record, 'courseId') };
}

export function parseEndSession(channel: string, value: unknown): EndSessionRequest {
  const record = asRecord(channel, value);
  const sessionId = asString(channel, record, 'sessionId');
  const reason = asString(channel, record, 'reason');
  if (!(SESSION_END_REASONS as readonly string[]).includes(reason)) {
    fail(channel, `unknown session end reason "${reason}"`);
  }
  return { sessionId, reason: reason as SessionEndReason };
}

export function parseImportMaterial(channel: string, value: unknown): ImportMaterialRequest {
  const record = asRecord(channel, value);
  const fileName = asString(channel, record, 'fileName');
  const content = record['content'];
  if (typeof content !== 'string') fail(channel, '"content" must be a string');
  if (typeof record['planToken'] === 'string')
    return {
      fileName,
      content,
      planToken: record['planToken'],
      ...(Array.isArray(record['choices']) ? { choices: record['choices'] } : {}),
    };
  return { fileName, content };
}

export function parseResumeDecision(channel: string, value: unknown): ResumeDecisionRequest {
  const record = asRecord(channel, value);
  return { checkpointId: asString(channel, record, 'checkpointId') };
}

export function parseSessionId(channel: string, value: unknown): string {
  return asString(channel, asRecord(channel, value), 'sessionId');
}

export function parseCourseId(channel: string, value: unknown): string {
  return asString(channel, asRecord(channel, value), 'courseId');
}

/** Deleting one preference: an opaque id plus the session that claims it (AG7.6). */
export function parsePreferenceDelete(
  channel: string,
  value: unknown,
): { id: string; sessionId: string } {
  const record = asRecord(channel, value);
  return {
    id: asString(channel, record, 'id'),
    sessionId: asString(channel, record, 'sessionId'),
  };
}

/** A memory-list read: the session and one of the three closed scopes (AG7.5). */
export function parseMemoryList(
  channel: string,
  value: unknown,
): { sessionId: string; scope: AgentMemoryScope; window: AgentMemoryWindow } {
  const record = asRecord(channel, value);
  const sessionId = asString(channel, record, 'sessionId');
  const scope = asString(channel, record, 'scope');
  if (!(AGENT_MEMORY_SCOPES as readonly string[]).includes(scope)) {
    fail(channel, `unsupported memory scope "${scope}"`);
  }

  // The window is checked at the boundary so the engine never has to guess: a bound that names no
  // moment, or a page size that is not a positive integer, never crosses it.
  const since = record['since'];
  const until = record['until'];
  if (since !== undefined && (typeof since !== 'string' || !Number.isFinite(Date.parse(since)))) {
    fail(channel, '"since" must be an ISO-8601 timestamp');
  }
  if (until !== undefined && (typeof until !== 'string' || !Number.isFinite(Date.parse(until)))) {
    fail(channel, '"until" must be an ISO-8601 timestamp');
  }
  const limit = record['limit'];
  if (limit !== undefined && (!Number.isInteger(limit) || (limit as number) < 1)) {
    fail(channel, '"limit" must be a positive integer');
  }

  return {
    sessionId,
    scope: scope as AgentMemoryScope,
    window: {
      ...(since === undefined ? {} : { since: since as string }),
      ...(until === undefined ? {} : { until: until as string }),
      ...(limit === undefined ? {} : { limit: limit as number }),
    },
  };
}

export function parseSetLocale(channel: string, value: unknown): SetLocaleRequest {
  const record = asRecord(channel, value);
  const locale = asString(channel, record, 'locale');
  if (!isLocale(locale)) fail(channel, `unsupported locale "${locale}"`);
  return { locale };
}

export function parseSetTheme(channel: string, value: unknown): SetThemeRequest {
  const record = asRecord(channel, value);
  const theme = asString(channel, record, 'theme');
  if (!isThemePreference(theme)) fail(channel, `unsupported theme "${theme}"`);
  return { theme };
}

/**
 * The only setting that is not a string of a known set, so the check is a plain type test. Kept
 * explicit rather than coerced: a renderer that sends "yes" has a bug, and quietly reading it as
 * `true` would hide that bug behind a preference that looks like it worked.
 */
export function parseSetShowMaterialText(
  channel: string,
  value: unknown,
): SetShowMaterialTextRequest {
  const record = asRecord(channel, value);
  const showMaterialText = record['showMaterialText'];
  if (typeof showMaterialText !== 'boolean') {
    fail(channel, `showMaterialText must be a boolean, received ${typeof showMaterialText}`);
  }
  return { showMaterialText };
}

/** The ambient layer's preference, checked the same way and for the same reason as the one above. */
export function parseSetAmbientSound(channel: string, value: unknown): SetAmbientSoundRequest {
  const record = asRecord(channel, value);
  const ambientSound = record['ambientSound'];
  if (typeof ambientSound !== 'boolean') {
    fail(channel, `ambientSound must be a boolean, received ${typeof ambientSound}`);
  }
  return { ambientSound };
}

export function parseSetReminderEnabled(
  channel: string,
  value: unknown,
): SetReminderEnabledRequest {
  const record = asRecord(channel, value);
  const reminderEnabled = record['reminderEnabled'];
  if (typeof reminderEnabled !== 'boolean') {
    fail(channel, `reminderEnabled must be a boolean, received ${typeof reminderEnabled}`);
  }
  return { reminderEnabled };
}

/** The time is checked against `HH:MM`, not coerced: a bad time is a caller bug, not a preference. */
export function parseSetReminderTime(channel: string, value: unknown): SetReminderTimeRequest {
  const record = asRecord(channel, value);
  const reminderTime = asString(channel, record, 'reminderTime');
  if (!isReminderTime(reminderTime)) {
    fail(channel, `reminderTime must be HH:MM in 24-hour form, received "${reminderTime}"`);
  }
  return { reminderTime };
}

export function parseSetOnboarded(channel: string, value: unknown): SetOnboardedRequest {
  const record = asRecord(channel, value);
  const onboarded = record['onboarded'];
  if (typeof onboarded !== 'boolean') {
    fail(channel, `onboarded must be a boolean, received ${typeof onboarded}`);
  }
  return { onboarded };
}

/** The clock's format, checked against the closed set rather than coerced. */
export function parseSetClockFormat(channel: string, value: unknown): SetClockFormatRequest {
  const record = asRecord(channel, value);
  const clockFormat = asString(channel, record, 'clockFormat');
  if (!isClockFormat(clockFormat)) fail(channel, `unsupported clock format "${clockFormat}"`);
  return { clockFormat };
}

/**
 * The presence mode, checked against the closed set: a renderer that sends "menu" has a bug, and
 * reading it as `window` would hide that bug behind a preference that looks like it worked.
 */
export function parseSetPresenceMode(channel: string, value: unknown): SetPresenceModeRequest {
  const record = asRecord(channel, value);
  const presenceMode = asString(channel, record, 'presenceMode');
  if (!isPresenceMode(presenceMode)) fail(channel, `unsupported presence mode "${presenceMode}"`);
  const { presenceShortcut, presenceMuted } = record;
  if (presenceShortcut !== undefined && !isPresenceShortcut(presenceShortcut)) {
    fail(channel, 'unsupported presence shortcut');
  }
  if (presenceMuted !== undefined && typeof presenceMuted !== 'boolean') {
    fail(channel, 'presenceMuted must be a boolean');
  }
  return {
    presenceMode,
    ...(presenceShortcut !== undefined && { presenceShortcut }),
    ...(presenceMuted !== undefined && { presenceMuted }),
  };
}

/** The history window: a count of days, bounded so a caller cannot ask the store for everything. */
export function parseListMoods(channel: string, value: unknown): ListMoodsRequest {
  const record = asRecord(channel, value);
  const limit = record['limit'];
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0 || limit > 366) {
    fail(channel, `limit must be an integer between 0 and 366, received ${String(limit)}`);
  }
  return { limit };
}

/**
 * A check-in, refused rather than clamped when it is out of range: the screen only offers five values,
 * so a sixth means the request did not come from the screen it claims to. The note, being free text, is
 * bounded at the boundary the same way a learner answer is.
 */
export function parseSaveMood(channel: string, value: unknown): SaveMoodRequest {
  const record = asRecord(channel, value);
  const mood = record['mood'];
  if (!isMoodValue(mood)) fail(channel, `mood must be an integer between 1 and 5`);
  const note = record['note'];
  if (typeof note !== 'string') fail(channel, `note must be a string, received ${typeof note}`);
  if (note.length > MOOD_NOTE_MAX_CHARACTERS) {
    fail(channel, `note must be at most ${MOOD_NOTE_MAX_CHARACTERS} characters`);
  }
  return { mood: mood as number, note };
}

export function parseSaveProvider(channel: string, value: unknown): SaveProviderRequest {
  const record = asRecord(channel, value);
  let provider;
  try {
    provider = parseProviderConfig(record['provider']);
  } catch (error) {
    return fail(channel, error instanceof Error ? error.message : 'Invalid provider');
  }
  const apiKey = record['apiKey'];
  if (
    apiKey !== undefined &&
    (typeof apiKey !== 'string' ||
      !apiKey.trim() ||
      apiKey.length > MODEL_API_KEY_MAX_LENGTH ||
      /[\r\n]/.test(apiKey))
  )
    fail(channel, 'Invalid API key');
  return { provider, ...(apiKey === undefined ? {} : { apiKey: (apiKey as string).trim() }) };
}
export function parseDiscoverModels(channel: string, value: unknown): DiscoverModelsRequest {
  const record = asRecord(channel, value);
  let provider;
  try {
    provider = parseProviderConnection(record['provider']);
  } catch {
    return fail(channel, 'Invalid provider connection');
  }
  const apiKey = record['apiKey'];
  if (
    apiKey !== undefined &&
    (typeof apiKey !== 'string' ||
      !apiKey.trim() ||
      apiKey.length > MODEL_API_KEY_MAX_LENGTH ||
      /[\r\n]/.test(apiKey))
  )
    fail(channel, 'Invalid API key');
  return { provider, ...(apiKey === undefined ? {} : { apiKey: (apiKey as string).trim() }) };
}
export function parseProviderId(channel: string, value: unknown): ProviderIdRequest {
  const record = asRecord(channel, value);
  const id = asString(channel, record, 'providerConfigId');
  if (id.length > 80 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id))
    fail(channel, 'Invalid provider ID');
  return { providerConfigId: id };
}
export function parseTestModel(channel: string, value: unknown): TestModelRequest {
  try {
    return parseModelSelection(value);
  } catch {
    return fail(channel, 'Invalid model selection');
  }
}
export function parseSelectModel(channel: string, value: unknown): SelectModelRequest {
  const record = asRecord(channel, value);
  return {
    selection: record['selection'] === null ? null : parseTestModel(channel, record['selection']),
  };
}

export function parseInsightsRequest(channel: string, value: unknown): InsightsRequest {
  const record = asRecord(channel, value);
  const range = asString(channel, record, 'range');
  if (!isInsightRange(range)) fail(channel, `unsupported insight range "${range}"`);
  return { range };
}

export function parseResolveIntervention(
  channel: string,
  value: unknown,
): ResolveInterventionRequest {
  const record = asRecord(channel, value);
  const interventionId = asString(channel, record, 'interventionId');

  for (const key of ['accepted', 'dismissed', 'taskCompleted'] as const) {
    if (typeof record[key] !== 'boolean') fail(channel, `"${key}" must be a boolean`);
  }

  const quizOutcome = record['quizOutcome'];
  if (
    quizOutcome !== undefined &&
    quizOutcome !== null &&
    quizOutcome !== 'correct' &&
    quizOutcome !== 'incorrect'
  ) {
    fail(channel, '"quizOutcome" must be "correct", "incorrect" or null');
  }

  return {
    interventionId,
    accepted: record['accepted'] as boolean,
    dismissed: record['dismissed'] as boolean,
    taskCompleted: record['taskCompleted'] as boolean,
    quizOutcome: (quizOutcome ?? null) as 'correct' | 'incorrect' | null,
  };
}

export function parseResolveRescue(channel: string, value: unknown): ResolveRescueRequest {
  const record = asRecord(channel, value);
  const resolution = asString(channel, record, 'resolution');
  if (resolution !== 'accept' && resolution !== 'dismiss' && resolution !== 'continue') {
    fail(channel, `unknown rescue resolution "${resolution}"`);
  }
  return {
    sessionId: asString(channel, record, 'sessionId'),
    interventionId: asString(channel, record, 'interventionId'),
    resolution,
  };
}

/**
 * Validates the payload of `focusloop:quiz:answer`.
 *
 * The index is checked against the range a quiz may have rather than against this course's options —
 * the options live in the main process, and the engine is what refuses a choice that is not one of
 * them. What is refused here is the shape: a negative index, a fraction, or a number larger than any
 * quiz the product will render is not a choice that came from a screen.
 */
/**
 * The path of a file to read an answer out of.
 *
 * A path and nothing else: no text comes in with it, because the reading happens on the other side of this
 * boundary. The length bound is not a security measure — it is the same "a value this size means the
 * caller is not our screens" rule the answer box uses, and a path is far shorter than any real file name.
 */
export function parseAnswerSourcePath(channel: string, value: unknown): AnswerSourceRequest {
  const record = asRecord(channel, value);
  const path = asString(channel, record, 'path');
  if (path.length === 0 || path.length > 4096) {
    fail(channel, '"path" must be a non-empty path of at most 4096 characters');
  }
  return record['study'] === true ? { path, study: true } : { path };
}

export function parseAnswerQuiz(channel: string, value: unknown): QuizAnswerRequest {
  const record = asRecord(channel, value);
  const choiceIndex = record['choiceIndex'];
  if (
    typeof choiceIndex !== 'number' ||
    !Number.isInteger(choiceIndex) ||
    choiceIndex < 0 ||
    choiceIndex >= QUIZ_LIMITS.options
  ) {
    fail(channel, `"choiceIndex" must be an integer from 0 to ${QUIZ_LIMITS.options - 1}`);
  }
  return {
    sessionId: asString(channel, record, 'sessionId'),
    taskId: asString(channel, record, 'taskId'),
    choiceIndex,
  };
}

const SIMULATOR_COMMANDS = new Set<string>([
  'distraction',
  'return',
  'confusion',
  'overload',
  'success',
]);

export function parseSimulatorCommand(channel: string, value: unknown): SimulatorCommand {
  const record = asRecord(channel, value);
  const command = asString(channel, record, 'command');
  if (!SIMULATOR_COMMANDS.has(command)) fail(channel, `unknown simulator command "${command}"`);

  const durationMs = record['durationMs'];
  if (durationMs !== undefined && durationMs !== null) {
    // A duration the app would read as "not a number" falls back to the medium tier, which is a
    // wrong answer rather than a crash — so it is rejected here instead of being trusted.
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
      fail(channel, '"durationMs" must be a non-negative number when present');
    }
  }

  return {
    command: command as SimulatorCommand['command'],
    sessionId: asString(channel, record, 'sessionId'),
    ...(durationMs === undefined || durationMs === null ? {} : { durationMs }),
  };
}

/**
 * The renderer must never be able to reach Node directly, so every argument is
 * re-validated here even though TypeScript already types it.
 */
export function parseConfirmShrink(channel: string, value: unknown): AdaptiveTaskDraft {
  if (!isAdaptiveTaskDraft(value)) fail(channel, 'expected an adaptive task draft');
  return value;
}

export function parseNoArgs(channel: string, value: unknown): void {
  if (value !== undefined && value !== null) {
    fail(channel, 'this channel takes no arguments');
  }
}

/**
 * The deletion's payload is its consent.
 *
 * Every other channel here can be called by any code the renderer happens to run; this is the one that
 * leaves the learner with nothing, so an empty payload is not enough and the confirmation has to be on
 * the wire. Extra keys are dropped like everywhere else, so a payload cannot smuggle a path in and get
 * something other than the one database the process already has open deleted.
 */
export function parseDeleteAllData(channel: string, value: unknown): ConfirmDeleteDataRequest {
  const record = asRecord(channel, value);
  if (record['confirmed'] !== true) {
    fail(channel, '"confirmed" must be true to delete all data');
  }
  return { confirmed: true };
}

/**
 * How long a question may be **on the wire**, which is not the same bound as
 * `TUTOR_LIMITS.questionCharacters`.
 *
 * Two different jobs. The semantic cap is what the tutor will show the model, and a question longer
 * than it is clipped and the clip is reported — telling a learner who pasted three paragraphs that the
 * last of it was left out is the right behaviour, and refusing the ask outright is not. This bound
 * exists so that a malformed or hostile renderer cannot push an unbounded string across the bridge, so
 * it only has to be far enough above the semantic cap that the clip is still the path a real learner
 * meets, and low enough that the payload is bounded. Twice the cap is the smallest number that does
 * both.
 */
const MAX_QUESTION_CHARACTERS = TUTOR_LIMITS.questionCharacters * 2;

/**
 * Validates the payload of `focusloop:tutor:ask`.
 *
 * **An empty question is not malformed.** A learner who presses Ask with an empty box has made a
 * mistake the product can explain — the engine refuses with `no-question` and a sentence — whereas a
 * thrown `IpcValidationError` reaches the renderer as a failed promise with no outcome to render. The
 * boundary rejects what is not a question *shape*; the domain decides what is not a question.
 *
 * The transcript is absent from this payload on purpose, and its absence is the security property:
 * turns are text the model reads as its own prior output, they live in the main process, and there is
 * no field here for a renderer to supply them in.
 */
export function parseTutorAsk(channel: string, value: unknown): TutorAskRequest {
  const record = asRecord(channel, value);
  const sessionId = asString(channel, record, 'sessionId');

  const mode = asString(channel, record, 'mode');
  if (!isTutorMode(mode)) fail(channel, `unknown tutor mode "${mode}"`);

  const question = record['question'];
  if (typeof question !== 'string') fail(channel, '"question" must be a string');
  if (question.length > MAX_QUESTION_CHARACTERS) {
    fail(channel, `"question" must be at most ${MAX_QUESTION_CHARACTERS} characters`);
  }

  return { sessionId, mode, question };
}

/** Validates the payload of `focusloop:agent:propose`. */
export function parseProposeStructuralChange(
  channel: string,
  value: unknown,
): ProposeStructuralChangeRequest {
  const record = asRecord(channel, value);
  const sessionId = asString(channel, record, 'sessionId');
  const kind = asString(channel, record, 'kind');
  if (!isAgentProposalKind(kind)) fail(channel, `unknown proposal kind "${kind}"`);
  const createdBy = asString(channel, record, 'createdBy');
  const idempotencyKey = asString(channel, record, 'idempotencyKey');
  if (idempotencyKey.length > 200) fail(channel, '"idempotencyKey" is too long');

  const payload = record['payload'];
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    fail(channel, '"payload" must be an object');
  }
  const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (bytes > 16 * 1024) fail(channel, '"payload" exceeds 16KB');

  const ttlMs = record['ttlMs'];
  if (ttlMs !== undefined && ttlMs !== null) {
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      fail(channel, '"ttlMs" must be a positive number when present');
    }
  }

  return {
    sessionId,
    kind,
    payload: payload as Record<string, unknown>,
    createdBy,
    idempotencyKey,
    ...(ttlMs === undefined || ttlMs === null ? {} : { ttlMs }),
  };
}

/** Validates the payload of `focusloop:agent:confirm-proposal`. */
export function parseConfirmProposal(channel: string, value: unknown): ConfirmProposalRequest {
  const record = asRecord(channel, value);
  return {
    proposalId: asString(channel, record, 'proposalId'),
    sessionId: asString(channel, record, 'sessionId'),
    expectedHash: asString(channel, record, 'expectedHash'),
  };
}

/** Validates the payload of `focusloop:agent:execute-proposal`. */
export function parseExecuteProposal(channel: string, value: unknown): ExecuteProposalRequest {
  const record = asRecord(channel, value);
  return {
    proposalId: asString(channel, record, 'proposalId'),
    sessionId: asString(channel, record, 'sessionId'),
    idempotencyKey: asString(channel, record, 'idempotencyKey'),
  };
}
