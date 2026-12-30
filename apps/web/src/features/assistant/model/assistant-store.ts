import { create } from 'zustand';
import type {
  AssistantAction,
  AssistantCompaction,
  AssistantNote,
  AssistantToolCall,
} from '@nodus/contracts';

import { safeLocalGet } from '../../../shared/lib/safe-storage.js';
import { registerSessionReset } from '../../../shared/session-reset.js';
import { uiPx } from '../../../shared/ui/ui-scale.js';

/** Ширины окна ассистента (дизайн-px, масштаб --ui-scale): узкое окно чата
 *  поверх правой части рабочей зоны; пол — лента читается, потолок — окно
 *  не накрывает больше половины рамы. */
export const ASSISTANT_W_DEFAULT = uiPx(420);
export const ASSISTANT_W_MIN = uiPx(340);
export const ASSISTANT_W_MAX = uiPx(680);
export const ASSISTANT_W_KEY = 'nodus-assistant-w-v1';

/** Ключ черновика и фокуса композера ассистента для конкретной сессии (или нового диалога, #2039). */
export function assistantDraftKey(sessionId: string | null): string {
  return sessionId ? `assistant:${sessionId}` : 'assistant:new';
}

/** Состояние живого прогона: буфер до прихода серверной истории. */
export interface AssistantLiveRun {
  runId: string;
  sessionId: string;
  /** Сообщение ассистента на сервере (приходит в `run.started`). */
  messageId: string | null;
  /** Вопрос сотрудника: пузырь рисуется из буфера ДО прихода истории
   *  (оптимистичный UI, I4) — иначе ответ «думает» раньше вопроса. */
  userText: string;
  /** id сохранённого вопроса: с его приходом синтетический пузырь уходит. */
  userMessageId: string | null;
  /** Клиентская метка старта — время синтетического пузыря. */
  startedAt: number;
  /** Текст ТЕКУЩЕГО шага: пузырь ответа. Шаг закончился вызовами — текст
   *  уходит в `notes` (`message.note`), пузырь освобождается (#1422). */
  text: string;
  reasoning: string;
  /** Промежуточные реплики хода работы — в порядке шагов. */
  notes: AssistantNote[];
  /** Длительность работы над ответом: приходит с финалом прогона. */
  workMs: number | null;
  tools: AssistantToolCall[];
  /** Карточки действий прогона (Ф2): подтверждение/результат записи. */
  actions: AssistantAction[];
  status: 'running' | 'done' | 'error' | 'cancelled';
  /** Идёт cache-safe сжатие после ответа (#1489): ввод заблокирован. */
  compacting: boolean;
  compactionAfterMessageId: string | null;
  compaction: AssistantCompaction | null;
  compactionError: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** Модель прогона (подпись под ответом). */
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

interface AssistantState {
  open: boolean;
  /** Идёт ручной drag границы: окно следует за курсором 1:1 без transition. */
  dragging: boolean;
  /** Живая ширина открытого окна (кадрово при drag). */
  width: number;
  /** Открытая сессия; null — ещё не открывали (при открытии — последняя). */
  activeId: string | null;
  /** Вопрос до создания сессии: первый в «Новом диалоге» POST ждёт ответа
   *  `POST /sessions`, а пузырь обязан появиться мгновенно (I4, канон чатов). */
  pending: { text: string; at: number } | null;
  /** Живой прогон вкладки: один на вкладку (второй вопрос останавливает первый). */
  live: AssistantLiveRun | null;
  /** Байпас подтверждений (ADR-0048): включён долгим нажатием в композере.
   *  Сбрасывается при смене диалога и закрытии окна — решение владельца. */
  bypass: boolean;
  /** Одноразовый черновик, переданный через мост `assistant-bridge` до авто-выбора сессии дня (#2039). */
  bridgeDraft: { key: string; text: string } | null;
  setOpen: (open: boolean) => void;
  setDragging: (dragging: boolean) => void;
  setWidth: (width: number) => void;
  setActive: (id: string | null) => void;
  setPending: (text: string | null) => void;
  setBypass: (value: boolean) => void;
  resetBypass: () => void;
  setBridgeDraft: (draft: { key: string; text: string } | null) => void;
  startLive: (run: {
    runId: string;
    sessionId: string;
    userText: string;
    userMessageId: string | null;
  }) => void;
  patchLive: (patch: Partial<AssistantLiveRun>, runId?: string) => void;
  appendDelta: (kind: 'text' | 'reasoning', chunk: string, runId?: string) => void;
  /** Текст шага оказался репликой перед вызовами: из пузыря — в ход работы. */
  commitNote: (note: AssistantNote, runId?: string) => void;
  upsertTool: (tool: AssistantToolCall, runId?: string) => void;
  upsertAction: (action: AssistantAction, sessionId?: string) => void;
  finishLive: (
    status: AssistantLiveRun['status'],
    error?: { code: string; message: string },
    runId?: string,
  ) => void;
  clearLive: () => void;
}

/** Кламп персистентной ширины: мусор/легаси → дефолт (чистая, тестируется). */
export function clampStoredWidth(raw: string | null): number {
  const stored = Number(raw);
  return Number.isFinite(stored) && stored >= ASSISTANT_W_MIN
    ? Math.min(stored, ASSISTANT_W_MAX)
    : ASSISTANT_W_DEFAULT;
}

/** Живые пределы ширины: не больше 45% рамы (узкое окно) и не уже читаемого
 *  минимума; потолок ASSISTANT_W_MAX (чистая, тестируется). */
export function assistantLiveBounds(frameW: number): { min: number; max: number } {
  const max = Math.min(ASSISTANT_W_MAX, Math.max(uiPx(240), Math.floor(frameW * 0.45)));
  return { min: Math.min(ASSISTANT_W_MIN, max), max };
}

function readWidth(): number {
  return clampStoredWidth(safeLocalGet(ASSISTANT_W_KEY));
}

/** Стор окна ассистента: геометрия (ширина/открытость) и буфер живого
 *  прогона. Данные диалогов живут в TanStack Query (сервер), здесь — только
 *  то, что приходит потоком и должно переживать смену сессии. */
export const useAssistantStore = create<AssistantState>()((set) => ({
  open: false,
  dragging: false,
  width: readWidth(),
  activeId: null,
  pending: null,
  live: null,
  bypass: false,
  bridgeDraft: null,
  setOpen: (open) =>
    set({
      open,
      // Закрытие окна гасит байпас (решение владельца 17.11.2026): режим без
      // подтверждений не должен «ждать» следующего открытия.
      ...(open ? {} : { bypass: false }),
    }),
  setDragging: (dragging) => set({ dragging }),
  setWidth: (width) => set({ width }),
  setActive: (activeId) => set({ activeId }),
  setPending: (text) => set({ pending: text ? { text, at: Date.now() } : null }),
  setBypass: (bypass) => set({ bypass }),
  resetBypass: () => set({ bypass: false }),
  setBridgeDraft: (bridgeDraft) => set({ bridgeDraft }),
  startLive: ({ runId, sessionId, userText, userMessageId }) =>
    set({
      // Живой буфер с вопросом заменил временный пузырь — он больше не нужен.
      pending: null,
      live: {
        runId,
        sessionId,
        messageId: null,
        userText,
        userMessageId,
        startedAt: Date.now(),
        text: '',
        reasoning: '',
        notes: [],
        workMs: null,
        tools: [],
        actions: [],
        status: 'running',
        compacting: false,
        compactionAfterMessageId: null,
        compaction: null,
        compactionError: null,
        errorCode: null,
        errorMessage: null,
        model: null,
        inputTokens: null,
        outputTokens: null,
      },
    }),
  patchLive: (patch, runId) =>
    set((state) => {
      if (!state.live) return state;
      if (runId !== undefined && state.live.runId !== runId) return state;
      // События чужого или уже остановленного прогона не перезаписывают буфер.
      if (runId !== undefined && state.live.status !== 'running' && patch.status === undefined) {
        return state;
      }
      return { live: { ...state.live, ...patch } };
    }),
  appendDelta: (kind, chunk, runId) =>
    set((state) => {
      if (!state.live || state.live.status !== 'running') return state;
      if (runId !== undefined && state.live.runId !== runId) return state;
      return {
        live:
          kind === 'text'
            ? { ...state.live, text: state.live.text + chunk }
            : { ...state.live, reasoning: state.live.reasoning + chunk },
      };
    }),
  commitNote: (note, runId) =>
    set((state) => {
      if (!state.live) return state;
      if (runId !== undefined && (state.live.runId !== runId || state.live.status !== 'running')) {
        return state;
      }
      // Повтор события (переподключение к журналу) — без дублей и без
      // стирания текста, который уже печатает следующий шаг.
      if (state.live.notes.some((item) => item.step === note.step)) return state;
      return { live: { ...state.live, text: '', notes: [...state.live.notes, note] } };
    }),
  upsertTool: (tool, runId) =>
    set((state) => {
      if (!state.live) return state;
      if (runId !== undefined && (state.live.runId !== runId || state.live.status !== 'running')) {
        return state;
      }
      const existing = state.live.tools.findIndex((item) => item.id === tool.id);
      const tools =
        existing === -1
          ? [...state.live.tools, tool]
          : state.live.tools.map((item, index) =>
              // `tool.finished` не несёт аргументов и шага: берём их из
              // строки, начатой `tool.started`, иначе раскрытый вызов терял
              // параметры до перечитывания истории.
              index === existing
                ? { ...tool, args: tool.args ?? item.args, step: tool.step || item.step }
                : item,
            );
      return { live: { ...state.live, tools } };
    }),
  upsertAction: (action, sessionId) =>
    set((state) => {
      if (!state.live) return state;
      if (sessionId !== undefined && state.live.sessionId !== sessionId) return state;
      const existing = state.live.actions.findIndex((item) => item.id === action.id);
      // Карточка попадает в живой буфер только если уже там или относится к текущему сообщению.
      const matchesLiveMessage =
        Boolean(state.live.messageId) && action.messageId === state.live.messageId;
      if (existing === -1 && !matchesLiveMessage) return state;
      const actions =
        existing === -1
          ? [...state.live.actions, action]
          : state.live.actions.map((item, index) => (index === existing ? action : item));
      return { live: { ...state.live, actions } };
    }),
  finishLive: (status, error, runId) =>
    set((state) => {
      if (!state.live) return state;
      if (runId !== undefined && state.live.runId !== runId) return state;
      return {
        live: {
          ...state.live,
          status,
          compacting: false,
          errorCode: error?.code ?? null,
          errorMessage: error?.message ?? null,
        },
      };
    }),
  clearLive: () => set({ live: null }),
}));

/**
 * Сброс состояния ассистента при выходе или смене пользователя в той же вкладке:
 * регистрируется сразу в модуле стора, не дожидаясь загрузки ленивого чанка API.
 */
registerSessionReset(() => {
  useAssistantStore.setState({
    open: false,
    dragging: false,
    activeId: null,
    pending: null,
    live: null,
    bypass: false,
    bridgeDraft: null,
  });
});
