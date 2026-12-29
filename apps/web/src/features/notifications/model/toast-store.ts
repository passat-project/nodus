import { create } from 'zustand';
import {
  companyMinutesOfDay,
  DEFAULT_COMPANY_TIMEZONE,
  isNotificationCategoryPushEnabled,
  isNotificationPaused,
  notificationCategoryOf,
  type NotificationCategoriesSettings,
  type NotificationSnapshot,
} from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { isUserActive } from '../../../shared/attention/attention-store.js';
import { isModalLayerOpen } from '../../../shared/attention/modal-layers.js';
import {
  getOpenConversation,
  isOpenConversationAtBottom,
} from '../../../shared/chat/open-conversation.js';
import { getOpenThread, isOpenThreadAtBottom } from '../../../shared/chat/open-thread.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge-global.js';
import { getNotificationDeliveryPrefs } from '../../../shared/notifications/notification-delivery-prefs.js';
import { playNotificationSound } from '../../../shared/notifications/notification-sound.js';

/**
 * Тост-контур уведомлений (#100, вердикты 30.09): стак личного (каждое
 * отдельно, ≤3 видимых — геометрия веб-стека по десктопным попапам, #1038
 * фаза F; «+1» при повторе того же автора в чате ≤60 с — B7/F2),
 * ОДНА сводная карточка действий (F3), низкий приоритет — тостов не имеет
 * никогда (F4),
 * DND глушит кроме срочного (F6), открытый активный чат-источник — без
 * тоста, только счётчики (B6). Snoozed-беседа — тихое накопление, одна
 * сводная по экспирации (B4 — флаг знает клиент из данных беседы).
 */

/** Стак личных тостов: кап видимых — 3, как предел нативных попапов оболочки
 *  (#1038 фаза F; прежде 4 по F2 — выравнивание веб-стека с попапами). */
export const PERSONAL_TOAST_CAP = 3;
/** Окно схлопывания повторов одного автора в одном чате (B7). */
const STACK_WINDOW_MS = 60_000;
/** Автоскрытие личного тоста (~8 с; hover — пауза, реализует хост). */
export const PERSONAL_TOAST_TTL_MS = 8_000;

/** Виды «новое сообщение чата»: при схлопывании показывают ПЕРВЫЙ текст (B7);
 *  все прочие виды обновляют превью на свежее событие (#1032, #2021). */
const CHAT_NEW_MESSAGE_KINDS = new Set<string>([
  'chat.direct_message',
  'chat.mention',
  'chat.thread_reply',
  'chat.channel_post',
  'chat.task_message',
  'chat.letter_message',
]);

export interface PersonalToast {
  key: string;
  snapshot: NotificationSnapshot;
  count: number;
  attempt: number;
  addedAt: number;
  /** Максимальный `messageSeq` среди схлопнутых сообщений пачки (#771):
   *  прочтение до более раннего seq не гасит тост с непрочитанным хвостом. */
  maxMessageSeq?: number;
}

interface NotificationsToastState {
  personal: PersonalToast[];
  /** Сводная карточка действий: персистентна до открытия (F3). */
  actions: { count: number; latest: NotificationSnapshot | null };
  /** Muted-беседы: без тостов (B3). */
  mutedConversations: ReadonlySet<string>;
  /** Snoozed-беседы: тихое накопление (B4). */
  snoozedConversations: ReadonlySet<string>;
  /** DND-окно (F6): тосты глушатся, срочное пробивается. */
  dnd: { enabled: boolean; start: string; end: string };

  push: (snapshot: NotificationSnapshot, attempt: number) => void;
  dismissPersonal: (key: string) => void;
  /** Прочтение беседы на другом устройстве (#771): гасим тосты-сообщения до
   *  watermark; без `messageSeq` (старый сервер) не гадаем — живёт TTL. */
  dismissForRead: (conversationId: string, upToSeq: number) => void;
  /** Одиночное уведомление прочитано (клик/другое устройство). */
  dismissByNotificationIds: (notificationIds: readonly string[]) => void;
  /** Полное гашение всех тостов сущности (письмо/задача/проект, #1624). */
  dismissBySource: (sourceId: string) => void;
  clearPersonal: () => void;
  dismissActions: () => void;
  /** Синхронизация сводной карточки с журналом (#616): внимание угасло —
   *  карточка «Требуют внимания» больше не актуальна (сервер — истина,
   *  локальный счётчик жил сам по себе и висел бесконечно). */
  syncWithAttention: (attention: number) => void;
  setConversationFlags: (flags: {
    muted: ReadonlySet<string>;
    snoozed: ReadonlySet<string>;
  }) => void;
  setDnd: (dnd: { enabled: boolean; start: string; end: string }) => void;
  /** Полный сброс состояния тост-контура при завершении или смене сессии (W14-13). */
  resetSession: () => void;
}

const DEFAULT_DND = { enabled: true, start: '22:00', end: '08:00' } as const;

function inDndWindow(
  dnd: { enabled: boolean; start: string; end: string },
  now: Date,
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
): boolean {
  if (!dnd.enabled) return false;
  const minutes = companyMinutesOfDay(now, timeZone);
  const [sh, sm] = dnd.start.split(':').map(Number);
  const [eh, em] = dnd.end.split(':').map(Number);
  if (!Number.isFinite(sh) || !Number.isFinite(eh) || sh === undefined || eh === undefined) {
    return false;
  }
  const start = sh * 60 + (sm || 0);
  const end = eh * 60 + (em || 0);
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/** Чистая функция решения о тосте (юнит-покрыта): приоритет/контекст → показать? */
export function shouldToast(
  snapshot: NotificationSnapshot,
  attempt: number,
  ctx: {
    viewerId: string | null;
    openConversationId: string | null;
    /** Находится ли открытая беседа в зоне автодогона у низа (#1460; дефолт true). */
    openConversationAtBottom?: boolean;
    /** Открытое окно треда (#1072): область тишины ответа в треде. */
    openThread: { conversationId: string; threadRootId: string } | null;
    /** Находится ли открытый тред у низа ленты (#1460; дефолт true). */
    openThreadAtBottom?: boolean;
    muted: ReadonlySet<string>;
    snoozed: ReadonlySet<string>;
    dnd: { enabled: boolean; start: string; end: string };
    /** Режим концентрации («Пауза» до ISO UTC, клиентский фолбэк при `silent === undefined`, #2021). */
    pauseUntil?: string | null;
    /** Матрица категорий (клиентский фолбэк при `silent === undefined`, #2021). */
    categories?: NotificationCategoriesSettings;
    /** Часовой пояс компании для локального расчёта окна DND (по умолчанию DEFAULT_COMPANY_TIMEZONE). */
    timeZone?: string;
    /** Пользователь реально смотрит (#770): окно на виду + ввод за 30 с. */
    userActive: boolean;
    now: Date;
  },
): 'personal' | 'actions' | null {
  void attempt;
  if (snapshot.userId !== ctx.viewerId) return null; // чужие будила
  if (snapshot.priority === 'low') return null; // F4: низкий — никогда
  if (snapshot.priority !== 'urgent') {
    // Серверный silent имеет приоритет; локальные DND/пауза/категории применяем только при silent === undefined (W14-12, #2021).
    if (snapshot.silent === true) return null;
    if (snapshot.silent === undefined) {
      if (inDndWindow(ctx.dnd, ctx.now, ctx.timeZone)) return null; // F6
      if (isNotificationPaused(ctx.pauseUntil, ctx.now)) return null;
      if (ctx.categories) {
        const category = notificationCategoryOf(snapshot.kind, snapshot.sourceType);
        if (!isNotificationCategoryPushEnabled(ctx.categories, category)) return null;
      }
    }
  }
  if (snapshot.conversationId && ctx.muted.has(snapshot.conversationId)) {
    if (snapshot.priority !== 'urgent') return null; // B3 (срочное пробивает)
  }
  if (
    snapshot.conversationId &&
    ctx.snoozed.has(snapshot.conversationId) &&
    snapshot.priority !== 'urgent'
  ) {
    return null; // B4: копится в журнал, тост по экспирации — сводной
  }
  // B6: открытый активный КОНКРЕТНЫЙ чат-источник — только счётчики; события
  // без беседы (действия) null-сравнением не гасятся (bug: null === null).
  // Ответ в треде (#1072) гасится только открытым окном ЭТОГО треда: лента
  // канала ответов не показывает — «в канале» ≠ «вижу тред».
  if (snapshot.priority !== 'urgent' && snapshot.conversationId !== null && ctx.userActive) {
    const looking =
      snapshot.threadRootId !== null
        ? ctx.openThread !== null &&
          ctx.openThread.conversationId === snapshot.conversationId &&
          ctx.openThread.threadRootId === snapshot.threadRootId &&
          (ctx.openThreadAtBottom ?? true)
        : ctx.openConversationId === snapshot.conversationId &&
          (ctx.openConversationAtBottom ?? true);
    if (looking) return null;
  }
  return snapshot.priority === 'medium' ? 'actions' : 'personal';
}

export const useNotificationsToastStore = create<NotificationsToastState>((set, get) => ({
  personal: [],
  actions: { count: 0, latest: null },
  mutedConversations: new Set<string>(),
  snoozedConversations: new Set<string>(),
  // Начальное окно тихих часов до ответа `/notifications/settings` (#1578).
  dnd: { ...DEFAULT_DND },

  push: (snapshot, attempt) => {
    const state = get();
    const authUser = useAuthStore.getState?.()?.user;
    const openConversationId = getOpenConversation();
    const openThread = getOpenThread();
    const userActive = isUserActive() && !isModalLayerOpen();
    const openConversationAtBottom = openConversationId
      ? isOpenConversationAtBottom(openConversationId)
      : true;
    const openThreadAtBottom = openThread ? isOpenThreadAtBottom(openThread) : true;
    const deliveryPrefs = getNotificationDeliveryPrefs();
    const lane = shouldToast(snapshot, attempt, {
      viewerId: authUser?.id ?? null,
      openConversationId,
      openConversationAtBottom,
      openThread,
      openThreadAtBottom,
      muted: state.mutedConversations,
      snoozed: state.snoozedConversations,
      dnd: state.dnd,
      pauseUntil: deliveryPrefs.pauseUntil,
      categories: deliveryPrefs.categories,
      timeZone: authUser?.companyTimezone ?? DEFAULT_COMPANY_TIMEZONE,
      // Модальный слой (#809): пользователь в окне/просмотрщике — чат под ним
      // не «активно просматриваемый», тост обязан прийти.
      userActive,
      now: new Date(),
    });
    if (lane === null) return;
    // Мягкая волна `wave` (usePauseEscalation) по задумке беззвучна; остальные
    // всплывающие тосты в браузере сопровождаются звуком 1-в-1 с показом (#2017).
    const emitToastSound = () => {
      if (snapshot.sourceId === 'wave' || isDesktopShell()) return;
      void playNotificationSound({
        urgent: snapshot.priority === 'urgent',
        dedupKey: `toast:${snapshot.messageId ?? snapshot.notificationId}:${attempt}`,
      });
    };
    if (lane === 'actions') {
      set({ actions: { count: state.actions.count + 1, latest: snapshot } });
      emitToastSound();
      return;
    }
    // B7 + #1460: тот же чат ≤60 с ИЛИ пользователь активно в этом же чате наверху —
    // «+1», новый тост не плодится.
    const inActiveChat =
      userActive &&
      snapshot.conversationId !== null &&
      (snapshot.threadRootId !== null
        ? openThread !== null &&
          openThread.conversationId === snapshot.conversationId &&
          openThread.threadRootId === snapshot.threadRootId &&
          !openThreadAtBottom
        : openConversationId === snapshot.conversationId && !openConversationAtBottom);
    const key = `${snapshot.conversationId ?? snapshot.sourceId}:${snapshot.priority === 'urgent' ? snapshot.messageId : (snapshot.preview ?? '')}:${(snapshot as { kind?: string }).kind ?? ''}:${attempt}`;
    const stackKey = `${snapshot.conversationId ?? snapshot.sourceId}:${snapshot.priority === 'urgent' ? 'urgent' : 'personal'}`;
    const now = Date.now();
    const existing = state.personal.find(
      (t) => stackKeyOf(t) === stackKey && (inActiveChat || now - t.addedAt < STACK_WINDOW_MS),
    );
    if (existing && snapshot.priority !== 'urgent') {
      // #1032: «+1» сохраняет первый текст только для НОВЫХ сообщений чата
      // (B7: «ещё одно от того же» — превью первого читается как контекст).
      // События-состояния (срок задачи, статусы) и правки обязаны показать
      // свежие данные: иначе две смены срока за 60 с дают «+1» со старым сроком.
      const refreshSnapshot = !CHAT_NEW_MESSAGE_KINDS.has(snapshot.kind);
      set({
        personal: state.personal.map((t) => {
          if (t !== existing) return t;
          const prevMax = t.maxMessageSeq ?? t.snapshot.messageSeq;
          const maxMessageSeq =
            prevMax !== undefined && snapshot.messageSeq !== undefined
              ? Math.max(prevMax, snapshot.messageSeq)
              : (snapshot.messageSeq ?? prevMax);
          return {
            ...t,
            snapshot: refreshSnapshot ? snapshot : t.snapshot,
            count: t.count + 1,
            addedAt: now,
            maxMessageSeq,
          };
        }),
      });
      emitToastSound();
      return;
    }
    const nextItem: PersonalToast = {
      key,
      snapshot,
      count: 1,
      attempt,
      addedAt: now,
      maxMessageSeq: snapshot.messageSeq,
    };
    // Защита `urgent` от вытеснения при переполнении PERSONAL_TOAST_CAP (#1624):
    // сначала убираем старейший не-urgent; если все 3 слота заняты urgent,
    // входящий не-urgent не выбивает срочные (остаётся в колокольчике).
    let personal = [...state.personal];
    let displayed = false;
    if (personal.length >= PERSONAL_TOAST_CAP) {
      const nonUrgentIdx = personal.findIndex((t) => t.snapshot.priority !== 'urgent');
      if (nonUrgentIdx >= 0) {
        personal.splice(nonUrgentIdx, 1);
        personal.push(nextItem);
        displayed = true;
      } else if (snapshot.priority === 'urgent') {
        personal = [...personal.slice(1), nextItem];
        displayed = true;
      }
    } else {
      personal.push(nextItem);
      displayed = true;
    }
    set({ personal });
    if (displayed) emitToastSound();
  },

  dismissPersonal: (key) => set((s) => ({ personal: s.personal.filter((t) => t.key !== key) })),
  dismissForRead: (conversationId, upToSeq) =>
    set((s) => ({
      personal: s.personal.filter((t) => {
        const seq = t.maxMessageSeq ?? t.snapshot.messageSeq;
        return !(
          t.snapshot.conversationId === conversationId &&
          seq !== undefined &&
          seq <= upToSeq
        );
      }),
    })),
  dismissByNotificationIds: (notificationIds) => {
    if (notificationIds.length === 0) return;
    const ids = new Set(notificationIds);
    set((s) => ({ personal: s.personal.filter((t) => !ids.has(t.snapshot.notificationId)) }));
  },
  dismissBySource: (sourceId) =>
    set((s) => ({
      personal: s.personal.filter((t) => t.snapshot.sourceId !== sourceId),
      actions: s.actions.latest?.sourceId === sourceId ? { count: 0, latest: null } : s.actions,
    })),
  clearPersonal: () => set({ personal: [] }),
  dismissActions: () => set({ actions: { count: 0, latest: null } }),
  syncWithAttention: (attention) => {
    if (attention > 0) return;
    const { actions } = get();
    if (actions.count > 0) set({ actions: { count: 0, latest: null } });
  },
  setConversationFlags: (flags) =>
    set({ mutedConversations: flags.muted, snoozedConversations: flags.snoozed }),
  setDnd: (dnd) => set({ dnd }),
  resetSession: () =>
    set({
      personal: [],
      actions: { count: 0, latest: null },
      mutedConversations: new Set<string>(),
      snoozedConversations: new Set<string>(),
      dnd: { ...DEFAULT_DND },
    }),
}));

function stackKeyOf(toast: PersonalToast): string {
  return `${toast.snapshot.conversationId ?? toast.snapshot.sourceId}:${toast.snapshot.priority === 'urgent' ? 'urgent' : 'personal'}`;
}
