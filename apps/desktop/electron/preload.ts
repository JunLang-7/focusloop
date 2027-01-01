import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  IPC_CHANNELS,
  type AgentMemoryScope,
  type AgentMemoryWindow,
  type DispatchEventResponse,
  type FocusLoopApi,
  type PreparationView,
} from '@focusloop/shared-types';
import { payload } from './ipc/payloads';

/**
 * The bridge. Only these methods exist on `window.focusloop`; the renderer can
 * never name an arbitrary channel nor reach Node.
 *
 * Every payload is built by the shared `payload` helpers, which are the same
 * shapes the main process validates. That is what keeps the two sides of the
 * bridge from drifting apart.
 */
const api: FocusLoopApi = {
  getAppVersion: () => ipcRenderer.invoke(IPC_CHANNELS.getAppVersion, payload.none()),
  getRuntimeInfo: () => ipcRenderer.invoke(IPC_CHANNELS.getRuntimeInfo, payload.none()),

  listCourses: () => ipcRenderer.invoke(IPC_CHANNELS.listCourses, payload.none()),
  getCourse: (courseId) => ipcRenderer.invoke(IPC_CHANNELS.getCourse, payload.courseId(courseId)),
  planMaterial: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.planMaterial, {
      ...payload.importMaterial(request.fileName, request.content),
      online: request.online,
    }),
  importMaterial: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.importMaterial, {
      ...payload.importMaterial(request.fileName, request.content),
      ...(request.choices ? { choices: request.choices } : {}),
      ...(request.planToken ? { planToken: request.planToken } : {}),
    }),
  listMaterials: () => ipcRenderer.invoke(IPC_CHANNELS.listMaterials, payload.none()),

  startSession: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.startSession, payload.startSession(request.courseId)),
  endSession: (request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.endSession,
      payload.endSession(request.sessionId, request.reason),
    ),
  getCurrentSession: () => ipcRenderer.invoke(IPC_CHANNELS.getCurrentSession, payload.none()),
  previewShrink: () => ipcRenderer.invoke(IPC_CHANNELS.previewShrink, payload.none()),
  confirmShrink: (draft) =>
    ipcRenderer.invoke(IPC_CHANNELS.confirmShrink, payload.confirmShrink(draft)),
  getSessionProgress: (sessionId) =>
    ipcRenderer.invoke(IPC_CHANNELS.getSessionProgress, payload.sessionId(sessionId)),

  dispatchEvent: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.dispatchEvent, payload.dispatchEvent(request)),
  answerQuiz: (request) => ipcRenderer.invoke(IPC_CHANNELS.answerQuiz, payload.answerQuiz(request)),
  pickAnswerSource: () => ipcRenderer.invoke(IPC_CHANNELS.pickAnswerSource, payload.none()),
  readStudyDocument: (file) =>
    ipcRenderer.invoke(IPC_CHANNELS.extractAnswerSource, {
      path: webUtils.getPathForFile(file),
      study: true,
    }),
  extractAnswerSource: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.extractAnswerSource, payload.answerSourcePath(request.path)),
  listEvents: (sessionId) =>
    ipcRenderer.invoke(IPC_CHANNELS.listEvents, payload.sessionId(sessionId)),

  getLatestCheckpoint: (sessionId) =>
    ipcRenderer.invoke(IPC_CHANNELS.getCheckpoint, payload.sessionId(sessionId)),
  createCheckpoint: (sessionId) =>
    ipcRenderer.invoke(IPC_CHANNELS.createCheckpoint, payload.sessionId(sessionId)),

  getResumeCard: (sessionId) =>
    ipcRenderer.invoke(IPC_CHANNELS.getResumeCard, payload.sessionId(sessionId)),
  acceptResume: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.acceptResume, payload.resumeDecision(request.checkpointId)),
  dismissResume: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.dismissResume, payload.resumeDecision(request.checkpointId)),

  getDashboard: () => ipcRenderer.invoke(IPC_CHANNELS.getDashboard, payload.none()),
  listOutcomes: (sessionId) =>
    ipcRenderer.invoke(IPC_CHANNELS.listOutcomes, payload.sessionId(sessionId)),
  resolveIntervention: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.resolveIntervention, payload.resolveIntervention(request)),
  getPendingRescue: (sessionId) =>
    ipcRenderer.invoke(IPC_CHANNELS.getPendingRescue, payload.sessionId(sessionId)),
  generateRescueText: (sessionId) =>
    ipcRenderer.invoke(IPC_CHANNELS.generateRescueText, payload.sessionId(sessionId)),
  resolveRescue: (request) => ipcRenderer.invoke(IPC_CHANNELS.resolveRescue, request),

  getSimulatorAvailability: () =>
    ipcRenderer.invoke(IPC_CHANNELS.getSimulatorAvailability, payload.none()),
  simulate: (command) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.simulateEvent,
      payload.simulatorCommand(command.command, command.sessionId, command.durationMs),
    ),
  getBridgeInfo: () => ipcRenderer.invoke(IPC_CHANNELS.getBridgeInfo, payload.none()),
  getMemorySummary: (sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.memorySummary, payload.sessionId(sessionId)),
  listMemory: (sessionId: string, scope: AgentMemoryScope, window?: AgentMemoryWindow) =>
    ipcRenderer.invoke(IPC_CHANNELS.memoryList, payload.memoryList(sessionId, scope, window)),
  cleanupOldEpisodicMemory: () => ipcRenderer.invoke(IPC_CHANNELS.memoryCleanup, payload.none()),
  getWeeklyReflection: () => ipcRenderer.invoke(IPC_CHANNELS.weeklyReflection, payload.none()),
  clearAgentMemory: (sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.memoryClear, payload.sessionId(sessionId)),
  listPreferences: (sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.preferencesList, payload.sessionId(sessionId)),
  listPreferenceCandidates: (sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.preferenceCandidates, payload.sessionId(sessionId)),
  deletePreference: (request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.preferenceDelete,
      payload.preferenceDelete(request.id, request.sessionId),
    ),
  proposeStructuralChange: (request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.proposeStructuralChange,
      payload.proposeStructuralChange(request),
    ),
  confirmProposal: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.confirmProposal, payload.confirmProposal(request)),
  declineProposal: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.declineProposal, payload.confirmProposal(request)),
  executeProposal: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.executeProposal, payload.executeProposal(request)),
  askTutor: (request) => ipcRenderer.invoke(IPC_CHANNELS.askTutor, payload.askTutor(request)),

  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.getSettings, payload.none()),
  setLocale: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.setLocale, payload.setLocale(request.locale)),
  setTheme: (request) => ipcRenderer.invoke(IPC_CHANNELS.setTheme, payload.setTheme(request.theme)),
  setShowMaterialText: (request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.setShowMaterialText,
      payload.setShowMaterialText(request.showMaterialText),
    ),
  setAmbientSound: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.setAmbientSound, payload.setAmbientSound(request.ambientSound)),
  setReminderEnabled: (request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.setReminderEnabled,
      payload.setReminderEnabled(request.reminderEnabled),
    ),
  setReminderTime: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.setReminderTime, payload.setReminderTime(request.reminderTime)),
  setOnboarded: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.setOnboarded, payload.setOnboarded(request.onboarded)),
  setClockFormat: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.setClockFormat, payload.setClockFormat(request.clockFormat)),
  setPresenceMode: (request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.setPresenceMode,
      payload.setPresenceMode(
        request.presenceMode,
        request.presenceShortcut,
        request.presenceMuted,
      ),
    ),
  getPreparation: () => ipcRenderer.invoke(IPC_CHANNELS.getPreparation, payload.none()),
  changePreparation: (command) =>
    ipcRenderer.invoke(IPC_CHANNELS.changePreparation, payload.preparation(command)),
  onPreparation: (listener) => {
    const handler = (_event: unknown, view: PreparationView) => listener(view);
    ipcRenderer.on(IPC_CHANNELS.onPreparation, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.onPreparation, handler);
    };
  },
  getPresenceLog: () => ipcRenderer.invoke(IPC_CHANNELS.getPresenceLog, payload.none()),
  clearPresenceLog: () => ipcRenderer.invoke(IPC_CHANNELS.clearPresenceLog, payload.none()),
  getUsage: () => ipcRenderer.invoke(IPC_CHANNELS.getUsage, payload.none()),
  setUsage: (settings) => ipcRenderer.invoke(IPC_CHANNELS.setUsage, settings),
  clearUsage: () => ipcRenderer.invoke(IPC_CHANNELS.clearUsage, payload.none()),
  usagePair: (request) => ipcRenderer.invoke(IPC_CHANNELS.usagePair, request),
  extendUsage: (key) => ipcRenderer.invoke(IPC_CHANNELS.extendUsage, key),

  getModelSettings: () => ipcRenderer.invoke(IPC_CHANNELS.getModelSettings, payload.none()),
  getLlmSettings: () => ipcRenderer.invoke(IPC_CHANNELS.getLlmSettings, payload.none()),
  saveLlmProvider: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.saveLlmProvider, payload.saveLlmProvider(request)),
  removeLlmProvider: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.removeLlmProvider, payload.providerId(request)),
  clearLlmProviderKey: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.clearLlmProviderKey, payload.providerId(request)),
  selectLlmModel: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.selectLlmModel, payload.selectLlmModel(request)),
  testLlmModel: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.testLlmModel, payload.testLlmModel(request)),
  discoverLlmModels: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.discoverLlmModels, payload.discoverLlmModels(request)),

  getDataInfo: () => ipcRenderer.invoke(IPC_CHANNELS.getDataInfo, payload.none()),
  openDataFolder: () => ipcRenderer.invoke(IPC_CHANNELS.openDataFolder, payload.none()),
  deleteAllData: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.deleteAllData, payload.confirmDeleteAllData(request)),

  getInsights: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.getInsights, payload.insights(request.range)),
  getMood: () => ipcRenderer.invoke(IPC_CHANNELS.getMood, payload.none()),
  listMoods: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.listMoods, payload.listMoods(request.limit)),
  saveMood: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.saveMood, payload.saveMood(request.mood, request.note)),

  /**
   * The engine's own pushes (#204), whole.
   *
   * Everything but the event used to be dropped here, and the decision is not in the event: an
   * intervention decided in the main process — a demo command, the bridge, a tick — reached the
   * renderer as a state change with nothing to show for it, so the agent panel only ever appeared
   * after an action the window itself had taken. The response crosses as it stands; the listener
   * decides what of it to use.
   */
  onDispatch: (listener: (response: DispatchEventResponse) => void) => {
    const handler = (_event: unknown, response: DispatchEventResponse): void => {
      listener(response);
    };
    ipcRenderer.on(IPC_CHANNELS.onDispatch, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.onDispatch, handler);
    };
  },
};

contextBridge.exposeInMainWorld('focusloop', api);
