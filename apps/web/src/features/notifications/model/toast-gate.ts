import {
  companyMinutesOfDay,
  DEFAULT_COMPANY_TIMEZONE,
  isNotificationCategoryPushEnabled,
  isNotificationPaused,
  notificationCategoryOf,
  type NotificationCategoriesSettings,
  type NotificationSnapshot,
} from '@nodus/contracts';

/** Проверяет, попадает ли момент `now` в окно DND по часовому поясу компании. */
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

/**
 * Чистая функция решения о показе веб-тоста (#100, #2021):
 * учитывает DND, паузу фокуса, матрицу категорий, временный `mutedUntil`,
 * пробитие `muted` `@упоминаниями` и прямыми `reply` в групповых/рабочих чатах
 * и активный просмотр низа беседы/треда. Отметка «Посмотреть позже» (`snoozed`)
 * тосты не глушит (#1960).
 */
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
    /** Временные метки истечения mute (мс): если метка истекла на момент `ctx.now`, беседа уже не muted (#2021). */
    mutedUntil?: ReadonlyMap<string, number>;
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
        const category = notificationCategoryOf(
          snapshot.kind,
          snapshot.sourceType,
          snapshot.priority,
        );
        if (!isNotificationCategoryPushEnabled(ctx.categories, category)) return null;
      }
    }
  }
  if (snapshot.conversationId) {
    const untilMs = ctx.mutedUntil?.get(snapshot.conversationId);
    const isMutedNow =
      untilMs !== undefined ? untilMs > ctx.now.getTime() : ctx.muted.has(snapshot.conversationId);
    // `@упоминания` и прямые `reply` (priority='high' в не-direct беседах) пробивают mute (#2021).
    const breaksMute =
      snapshot.priority === 'urgent' ||
      snapshot.kind === 'chat.mention' ||
      (snapshot.priority === 'high' && snapshot.kind !== 'chat.direct_message');
    if (isMutedNow && !breaksMute) return null; // B3
  }
  // B6: открытый активный КОНКРЕТНЫЙ чат-источник — только счётчики; события
  // без беседы (действия) null-сравнением не гасятся (bug: null === null).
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
  // Реакции (`chat.reaction`) всегда идут личным тостом (`personal`) с прямым переходом к
  // сообщению, чтобы независимый тумблер `{ bell: false, push: true }` работал в браузере (#1845).
  return snapshot.priority === 'medium' && snapshot.kind !== 'chat.reaction'
    ? 'actions'
    : 'personal';
}
