import { ipcMain, dialog, type IpcMainInvokeEvent } from 'electron';
import {
  ANSWER_SOURCE_EXTENSIONS,
  IPC_CHANNELS,
  BRIDGE_PROTOCOL_VERSION,
  emptyPresenceLog,
  type AnswerSourceResponse,
  type DispatchEventResponse,
  type PresenceLog,
} from '@focusloop/shared-types';
import type { FocusLoopService } from '../service';
import type { PreparationController } from '../preparation';
import type { EventRouter } from '../event-router';
import { extractAnswerSource } from '../answer-source';
import {
  parseConfirmProposal,
  parseConfirmShrink,
  parseAnswerQuiz,
  parseAnswerSourcePath,
  parseCourseId,
  parseDeleteAllData,
  parseDispatchRequest,
  parseEndSession,
  parseExecuteProposal,
  parseImportMaterial,
  parseInsightsRequest,
  parseListMoods,
  parseSaveMood,
  parseNoArgs,
  parsePreparation,
  parseProposeStructuralChange,
  parseTutorAsk,
  parseResolveIntervention,
  parseResolveRescue,
  parseResumeDecision,
  parseSessionId,
  parseSetLocale,
  parseSetAmbientSound,
  parseSetOnboarded,
  parseSetReminderEnabled,
  parseSetReminderTime,
  parseSetClockFormat,
  parseSetPresenceMode,
  parseUsageSettings,
  parseSaveProvider,
  parseProviderId,
  parseSelectModel,
  parseTestModel,
  parseDiscoverModels,
  parseSetShowMaterialText,
  parseSetTheme,
  parseSimulatorCommand,
  parseStartSession,
  parseMemoryList,
  parsePreferenceDelete,
} from './validate';
import type { createUsage } from '../usage';
import { parseUsagePair, runUsagePair } from './usage-pair';

interface Handler<TPayload, TResult> {
  readonly channel: string;
  readonly parse: (channel: string, value: unknown) => TPayload;
  readonly handle: (payload: TPayload, event: IpcMainInvokeEvent) => TResult | Promise<TResult>;
}

function defineHandler<TPayload, TResult>(
  handler: Handler<TPayload, TResult>,
): Handler<TPayload, TResult> {
  return handler;
}

/** The complete, closed list of what the renderer may ask for. */
export function createHandlers(
  service: FocusLoopService,
  router: EventRouter,
  preparation: PreparationController,
  presence: PresenceLogSource = { log: () => emptyPresenceLog() },
  usage?: ReturnType<typeof createUsage>,
) {
  function requireUsage() {
    if (!usage) throw new Error('Usage controller unavailable');
    return usage;
  }
  const { engine } = service;
  const syncSettings = (settings: ReturnType<typeof engine.getSettings>) => {
    presence.sync?.();
    return settings;
  };
  const bridgeInfo = () =>
    service.bridge === null
      ? {
          running: false,
          url: '',
          token: '',
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          connections: 0,
        }
      : {
          running: true,
          url: service.bridge.url,
          token: service.bridge.token,
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          connections: service.bridge.connectionCount(),
        };

  return [
    defineHandler({
      channel: IPC_CHANNELS.getAppVersion,
      parse: parseNoArgs,
      handle: () => process.env['npm_package_version'] ?? '0.1.0-demo',
    }),
    defineHandler({
      channel: IPC_CHANNELS.getRuntimeInfo,
      parse: parseNoArgs,
      handle: () => {
        const provider = engine.providerInfo();
        return {
          appVersion: process.env['npm_package_version'] ?? '0.1.0-demo',
          electronVersion: process.versions.electron ?? 'unknown',
          chromeVersion: process.versions.chrome ?? 'unknown',
          nodeVersion: process.versions.node,
          platform: process.platform,
          simulatorEnabled: engine.getSimulatorAvailability().enabled,
          providerId: provider.id,
          providerModel: provider.model,
          providerOffline: provider.offline,
          providerDegraded: provider.degraded,
        };
      },
    }),
    defineHandler({
      channel: IPC_CHANNELS.listCourses,
      parse: parseNoArgs,
      handle: () => engine.listCourses(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getCourse,
      parse: parseCourseId,
      handle: (courseId) => engine.getCourse(courseId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.listMaterials,
      parse: parseNoArgs,
      handle: () => engine.listMaterials(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.planMaterial,
      parse: (channel: string, value: unknown) => ({
        ...parseImportMaterial(channel, value),
        online: (value as { online?: boolean }).online === true,
      }),
      handle: (request) => engine.planMaterial(request.fileName, request.content, request.online),
    }),
    defineHandler({
      channel: IPC_CHANNELS.importMaterial,
      parse: parseImportMaterial,
      handle: (request) =>
        engine.importMaterial(
          request.fileName,
          request.content,
          request.planToken,
          request.choices,
        ),
    }),
    defineHandler({
      channel: IPC_CHANNELS.startSession,
      parse: parseStartSession,
      handle: (request) => engine.startSession(request.courseId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.endSession,
      parse: parseEndSession,
      handle: (request) => {
        const ended = engine.endSession(request);
        void preparation
          .command('close')
          .catch((error) => console.warn('Could not close preparation:', error));
        return ended;
      },
    }),
    defineHandler({
      channel: IPC_CHANNELS.getCurrentSession,
      parse: parseNoArgs,
      handle: () => engine.getCurrentSession(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.previewShrink,
      parse: parseNoArgs,
      handle: () => service.previewShrink(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.confirmShrink,
      parse: parseConfirmShrink,
      handle: (draft) => service.confirmShrink(draft),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getSessionProgress,
      parse: parseSessionId,
      handle: (sessionId) => engine.getSessionProgress(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.dispatchEvent,
      parse: parseDispatchRequest,
      handle: (request) => router.dispatch(request),
    }),
    /*
     * Through the router's publish, exactly as the simulator does it: a right answer moves the state
     * machine to FOCUSED and a second wrong one moves it to CONFUSED, so the window has to be told in
     * the same step rather than waiting for a tick to carry it (#204). The engine applies and this
     * tells; the response the caller gets back is the same object.
     */
    defineHandler({
      channel: IPC_CHANNELS.answerQuiz,
      parse: parseAnswerQuiz,
      handle: (request) => {
        const response = engine.answerQuiz(request);
        router.publish(response);
        return response;
      },
    }),
    /*
     * Reading an answer out of a file. The dialog is here because a file can only be opened here; the
     * reading itself is `extractAnswerSource`, which the second handler also uses for a path the window
     * already has (a drop).
     */
    defineHandler({
      channel: IPC_CHANNELS.pickAnswerSource,
      parse: parseNoArgs,
      handle: () => pickAndExtract(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.extractAnswerSource,
      parse: parseAnswerSourcePath,
      handle: (request) => extractAnswerSource(request.path, {}, request.study),
    }),
    defineHandler({
      channel: IPC_CHANNELS.listEvents,
      parse: parseSessionId,
      handle: (sessionId) => engine.listEvents(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getCheckpoint,
      parse: parseSessionId,
      handle: (sessionId) => engine.getLatestCheckpoint(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.createCheckpoint,
      parse: parseSessionId,
      handle: (sessionId) => engine.createCheckpoint(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getResumeCard,
      parse: parseSessionId,
      handle: (sessionId) => engine.getResumeCard(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.acceptResume,
      parse: parseResumeDecision,
      handle: (request) => engine.acceptResume(request.checkpointId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.dismissResume,
      parse: parseResumeDecision,
      handle: (request) => engine.dismissResume(request.checkpointId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getDashboard,
      parse: parseNoArgs,
      handle: () => engine.getDashboard(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.listOutcomes,
      parse: parseSessionId,
      handle: (sessionId) => engine.listOutcomes(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.resolveIntervention,
      parse: parseResolveIntervention,
      handle: (request) => engine.resolveIntervention(request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getPendingRescue,
      parse: parseSessionId,
      handle: (sessionId) => engine.getPendingRescue(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.generateRescueText,
      parse: parseSessionId,
      handle: (sessionId) => engine.suggestRescueText(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.resolveRescue,
      parse: parseResolveRescue,
      handle: (request) => engine.resolveRescue(request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getSimulatorAvailability,
      parse: parseNoArgs,
      handle: () => engine.getSimulatorAvailability(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.simulateEvent,
      parse: parseSimulatorCommand,
      handle: (command) => {
        const response = engine.simulate(command);
        /*
         * Pushed to the renderer rather than left for a tick to carry.
         *
         * The renderer refreshes on its own actions and on whatever the five-second tick's
         * transitions happen to push, so a simulation it did not click itself stays invisible until
         * some unrelated state change arrives — which is how the long resume card stayed off screen
         * while the engine had already offered it (#192). `subscribeToEvents` is subscribed to exactly
         * this channel, waiting for events the renderer did not cause; this is one of them.
         *
         * The requesting window is no longer named here: `router.publish` reaches every window, and it
         * is one of them (#204).
         */
        router.publish(response);
        return response;
      },
    }),
    defineHandler({
      channel: IPC_CHANNELS.getBridgeInfo,
      parse: parseNoArgs,
      handle: () => bridgeInfo(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getSettings,
      parse: parseNoArgs,
      handle: () => engine.getSettings(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.setLocale,
      parse: parseSetLocale,
      handle: (request) => {
        const settings = engine.setLocale(request.locale);
        /*
         * The built-in course is written in the learner's language (#2), and `saveCourse` replaces a
         * course's concepts, tasks and quizzes in place — the ids do not move, so a session that is
         * already running keeps pointing at the same step. Without this the catalogue would keep the
         * language it was first seeded in until the next restart, which is the mixing this exists to
         * remove.
         */
        engine.refreshAuthoredCourses();
        return syncSettings(settings);
      },
    }),
    defineHandler({
      channel: IPC_CHANNELS.setTheme,
      parse: parseSetTheme,
      handle: (request) => syncSettings(engine.setTheme(request.theme)),
    }),
    defineHandler({
      channel: IPC_CHANNELS.setShowMaterialText,
      parse: parseSetShowMaterialText,
      handle: (request) => syncSettings(engine.setShowMaterialText(request.showMaterialText)),
    }),
    defineHandler({
      channel: IPC_CHANNELS.setAmbientSound,
      parse: parseSetAmbientSound,
      handle: (request) => syncSettings(engine.setAmbientSound(request.ambientSound)),
    }),
    defineHandler({
      channel: IPC_CHANNELS.setReminderEnabled,
      parse: parseSetReminderEnabled,
      handle: (request) => syncSettings(engine.setReminderEnabled(request.reminderEnabled)),
    }),
    defineHandler({
      channel: IPC_CHANNELS.setReminderTime,
      parse: parseSetReminderTime,
      handle: (request) => syncSettings(engine.setReminderTime(request.reminderTime)),
    }),
    defineHandler({
      channel: IPC_CHANNELS.setOnboarded,
      parse: parseSetOnboarded,
      handle: (request) => syncSettings(engine.setOnboarded(request.onboarded)),
    }),
    defineHandler({
      channel: IPC_CHANNELS.setClockFormat,
      parse: parseSetClockFormat,
      handle: (request) => syncSettings(engine.setClockFormat(request.clockFormat)),
    }),
    defineHandler({
      channel: IPC_CHANNELS.setPresenceMode,
      parse: parseSetPresenceMode,
      handle: (request) => {
        const settings = engine.setPresenceMode(
          request.presenceMode,
          request.presenceShortcut,
          request.presenceMuted,
        );
        return syncSettings(settings);
      },
    }),
    defineHandler({
      channel: IPC_CHANNELS.clearPresenceLog,
      parse: parseNoArgs,
      handle: () => presence.clear?.(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getUsage,
      parse: parseNoArgs,
      handle: () => requireUsage().snapshot(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.setUsage,
      parse: parseUsageSettings,
      handle: (settings) => requireUsage().configure(settings),
    }),
    defineHandler({
      channel: IPC_CHANNELS.usagePair,
      parse: parseUsagePair,
      handle: (request) => runUsagePair(requireUsage(), request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.extendUsage,
      parse: (channel: string, value: unknown) => {
        if (typeof value !== 'string') throw new Error('Invalid usage key');
        parseUsageSettings(channel, { enabled: true, limits: { [value]: 1 } });
        return value;
      },
      handle: (key) => requireUsage().extend(key),
    }),
    defineHandler({
      channel: IPC_CHANNELS.clearUsage,
      parse: parseNoArgs,
      handle: () => requireUsage().clear(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getPreparation,
      parse: parseNoArgs,
      handle: preparation.view,
    }),
    defineHandler({
      channel: IPC_CHANNELS.changePreparation,
      parse: parsePreparation,
      handle: (command) => preparation.command(command),
    }),
    /*
     * The experiment's own readout. The sampler and the notification counters live in the main
     * process, not in the engine, so they reach the renderer through the same closed channel list
     * as everything else — the default is the empty log, which keeps every existing caller and
     * test honest when no presence machinery is running.
     */
    defineHandler({
      channel: IPC_CHANNELS.getPresenceLog,
      parse: parseNoArgs,
      handle: () => presence.log(),
    }),
    /*
     * The model key (#255), which goes to the service rather than the engine: it is a file the app
     * keeps, and swapping the provider is a wiring concern. The engine is told the *result* through
     * `setProviders`, and never sees the key itself.
     */
    defineHandler({
      channel: IPC_CHANNELS.getModelSettings,
      parse: parseNoArgs,
      handle: () => service.getModelSettings(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getLlmSettings,
      parse: parseNoArgs,
      handle: () => service.getLlmSettings(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.saveLlmProvider,
      parse: parseSaveProvider,
      handle: (request) => service.saveLlmProvider(request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.removeLlmProvider,
      parse: parseProviderId,
      handle: (request) => service.removeLlmProvider(request.providerConfigId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.clearLlmProviderKey,
      parse: parseProviderId,
      handle: (request) => service.clearLlmProviderKey(request.providerConfigId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.selectLlmModel,
      parse: parseSelectModel,
      handle: (request) => service.selectLlmModel(request.selection),
    }),
    defineHandler({
      channel: IPC_CHANNELS.testLlmModel,
      parse: parseTestModel,
      handle: (request) => service.testLlmModel(request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.discoverLlmModels,
      parse: parseDiscoverModels,
      handle: (request) => service.discoverLlmModels(request),
    }),
    /*
     * The data controls go to the service rather than to the engine.
     *
     * They are about the file: its path, the folder it is in, and deleting it. The engine is what knows
     * about courses and sessions, and it has no business knowing where it is stored.
     */
    defineHandler({
      channel: IPC_CHANNELS.getDataInfo,
      parse: parseNoArgs,
      handle: () => service.getDataInfo(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.openDataFolder,
      parse: parseNoArgs,
      handle: () => service.openDataFolder(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.deleteAllData,
      parse: parseDeleteAllData,
      handle: async () => {
        const outcome = await service.deleteAllData();
        if (outcome.ok || !outcome.usable) usage?.reset?.();
        if (outcome.ok || !outcome.usable) preparation.reset();
        /*
         * Deleting everything returns the app to a first-run state, which means the questionnaire would
         * come back. A launch that asked to skip it (the e2e harness) keeps skipping: the flag belongs to
         * the launch, not to the data, so it is re-applied after the wipe rather than left to the meta
         * that was just cleared.
         */
        if (outcome.usable && process.env['FOCUSLOOP_ONBOARDING'] === '0') {
          service.engine.setOnboarded(true);
        }
        return outcome;
      },
    }),
    defineHandler({
      channel: IPC_CHANNELS.getInsights,
      parse: parseInsightsRequest,
      handle: (request) => engine.getInsights(request.range),
    }),
    defineHandler({
      channel: IPC_CHANNELS.getMood,
      parse: parseNoArgs,
      handle: () => engine.getMood(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.listMoods,
      parse: parseListMoods,
      handle: (request) => engine.listMoods(request.limit),
    }),
    defineHandler({
      channel: IPC_CHANNELS.saveMood,
      parse: parseSaveMood,
      handle: (request) => engine.saveMood(request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.memorySummary,
      parse: parseSessionId,
      handle: (sessionId) => engine.getMemorySummary(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.memoryList,
      parse: parseMemoryList,
      handle: ({ sessionId, scope }) => engine.listMemory(sessionId, scope),
    }),
    defineHandler({
      channel: IPC_CHANNELS.memoryClear,
      parse: parseSessionId,
      handle: (sessionId) => engine.clearAgentMemory(sessionId, { actor: 'user' }),
    }),
    defineHandler({
      channel: IPC_CHANNELS.preferencesList,
      parse: parseSessionId,
      handle: (sessionId) => engine.listPreferences(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.preferenceCandidates,
      parse: parseSessionId,
      handle: (sessionId) => engine.listPreferenceCandidates(sessionId),
    }),
    defineHandler({
      channel: IPC_CHANNELS.preferenceDelete,
      parse: parsePreferenceDelete,
      handle: (request) => engine.deletePreference(request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.memoryCleanup,
      parse: parseNoArgs,
      handle: () => engine.cleanupOldEpisodicMemory({ actor: 'user' }),
    }),
    defineHandler({
      channel: IPC_CHANNELS.weeklyReflection,
      parse: parseNoArgs,
      handle: () => engine.getWeeklyReflection(),
    }),
    defineHandler({
      channel: IPC_CHANNELS.proposeStructuralChange,
      parse: parseProposeStructuralChange,
      handle: (request) => {
        const response = engine.proposeStructuralChange(request);
        /*
         * Pushed for the same reason the simulator's result is (#192): the renderer refreshes on
         * its own actions and on pushed events, and a proposal created here is neither — without
         * this push the confirmation dialog would never know there was anything to confirm. The
         * surrounding response is the dispatch shape this channel carries; only `event` is read on
         * the other side, and proposing itself changes no state, writes no checkpoint and offers
         * no rescue — which is exactly what the other fields say.
         */
        if (response.event !== null) {
          router.publish({
            event: response.event,
            state: engine.getCurrentSession()?.session.state ?? 'READY',
            checkpoint: null,
            resumeCard: null,
            decision: null,
            interventionId: null,
            rescue: null,
          });
        }
        return response;
      },
    }),
    defineHandler({
      channel: IPC_CHANNELS.confirmProposal,
      parse: parseConfirmProposal,
      handle: (request) => engine.confirmProposal(request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.declineProposal,
      parse: parseConfirmProposal,
      handle: (request) => engine.declineProposal(request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.executeProposal,
      parse: parseExecuteProposal,
      handle: (request) => engine.executeProposal(request),
    }),
    defineHandler({
      channel: IPC_CHANNELS.askTutor,
      parse: parseTutorAsk,
      handle: (request) => engine.askTutor(request),
    }),
  ] as const;
}

/**
 * The file dialog, then the reader.
 *
 * One file, because an answer is one thing the learner produced — and the two filters are the two kinds
 * this can actually read, taken from `ANSWER_SOURCE_EXTENSIONS` rather than restated, so a format added to
 * the vocabulary cannot end up unofferable in the picker that is supposed to offer it.
 *
 * Cancelling returns a response with neither half set: it is not a refusal, and putting a warning on
 * screen for pressing Cancel would be reporting the learner's own decision back to them as a failure.
 */
async function pickAndExtract(): Promise<AnswerSourceResponse> {
  const picked = await dialog.showOpenDialog({
    title: 'Choose a file to read',
    properties: ['openFile'],
    filters: [
      { name: 'Documents', extensions: extensionsFor('document') },
      { name: 'Images', extensions: extensionsFor('image') },
    ],
  });
  const chosen = picked.canceled ? undefined : picked.filePaths[0];
  if (chosen === undefined) return { source: null, refusal: null };
  return extractAnswerSource(chosen);
}

/** The dialog's extension list, without the leading dot it does not take. */
function extensionsFor(kind: 'document' | 'image'): string[] {
  return ANSWER_SOURCE_EXTENSIONS[kind].map((extension) => extension.replace(/^\./, ''));
}

/** Where the presence log is read from, so the handler list stays closed over one seam. */
export interface PresenceLogSource {
  log(): PresenceLog;
  clear?(): void;
  sync?(): void;
}

export function registerIpcHandlers(
  service: FocusLoopService,
  router: EventRouter,
  preparation: PreparationController,
  presence?: PresenceLogSource,
  usage?: ReturnType<typeof createUsage>,
): () => void {
  const handlers = createHandlers(service, router, preparation, presence, usage);

  for (const handler of handlers) {
    ipcMain.handle(handler.channel, async (event, rawPayload) => {
      const scoped = (handler.parse as (c: string, v: unknown) => unknown)(
        handler.channel,
        rawPayload,
      );
      return (handler.handle as (p: unknown, e: IpcMainInvokeEvent) => unknown)(scoped, event);
    });
  }

  return () => {
    for (const handler of handlers) ipcMain.removeHandler(handler.channel);
  };
}

/** Called by a timer in the main process; broadcasts state changes to windows. */
export function broadcastTick(service: FocusLoopService, router: EventRouter): void {
  /*
   * Guarded, and not defensively.
   *
   * The tick is one of the callers with no learner behind it, so it is one the UI cannot protect by refusing
   * to act: it fires every five seconds from a `setInterval` in the main process. The bridge's socket handler
   * is the other one, and it is guarded the same way for the same reason. The store is closed while a deletion
   * replaces the database, and it stays closed if the reopen fails (#10) — a state the learner is told about
   * and that ends with a restart. An uncaught throw from a timer callback is not a no-op there: Electron puts
   * up an error dialog, every five seconds, over the message telling them to restart. Reported once rather than
   * per tick, and a later success clears the flag so a transient failure still says so again.
   */
  let response: DispatchEventResponse | null;
  try {
    response = service.engine.tick();
    tickFailed = false;
  } catch (error) {
    if (!tickFailed) {
      tickFailed = true;
      console.error('FocusLoop could not run a tick; the store is not available:', error);
    }
    return;
  }

  if (response === null) return;
  router.publish(response);
}

/** Whether a tick has already failed, so a closed store is reported once instead of every five seconds. */
let tickFailed = false;
