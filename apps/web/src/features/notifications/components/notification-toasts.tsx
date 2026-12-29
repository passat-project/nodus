import { CheckCheck, X, Zap } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  isConversationEffectivelyMuted,
  isConversationSoundOnly,
} from '../../../shared/chat/conversations.js';
import { useConversations } from '../../../shared/chat/chat-queries.js';
import { MentionSnippet } from '../../../shared/chat/mention-chip.js';
import { PersonAvatar, PersonAvatarById } from '../../../shared/ui/person-avatar.js';
import { NotificationKindIcon } from './notification-kind-icon.js';
import { presentNotification } from '../model/format-notification.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useNotificationDetailStore } from '../model/detail-store.js';
import { useNotificationsToastStore } from '../model/toast-store.js';
import { PERSONAL_TOAST_TTL_MS } from '../model/toast-store.js';
import {
  openNotificationReader,
  openSourceCard,
  openSourceSection,
  sourceCardOf,
  sourceSectionOf,
} from '../model/open-notification.js';
import {
  installNotificationSoundUnlock,
  syncNotificationSoundSettings,
} from '../../../shared/notifications/notification-sound.js';
import {
  useNotificationSettings,
  useNotificationSummary,
  useReadNotification,
} from '../api/notifications-api.js';
import { useCardStack, useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useModalLayerCovered } from '../../../shared/attention/modal-layers.js';
import { usePauseEscalation } from '../model/use-pause-escalation.js';
import { formatCount } from '../model/group-notifications.js';

/**
 * Тост-контур (#100, вердикты 30.09; геометрия — #1038): личный стак
 * колонкой ПОД линией топбара СПРАВА. Якорь — сама мягкая рама (компонент
 * смонтирован в app-shell сразу после TopBar): absolute right-4 = px-4
 * топбара (правый край по правой группе иконок при любом --ui-scale),
 * top = calc(3.5rem + 14px) — НИЗ h-14 шапки в том же rem-пространстве
 * плюс ясный зазор, карточка не налезает на линию разделителя. Карточки —
 * вида десктопных попапов
 * (ADR-0019): 360px, зазор 5, предел 3, автоскрытие ~8 с (hover — пауза),
 * клик — переход в источник (F1). ОДНА сводная карточка действий «Требуют
 * внимания: N» — персистентная до открытия (F3), той же колонкой. Низкий
 * приоритет — тостов не имеет никогда (F4). Слой z-[70] над контентом
 * страницы. Сводная «Требуют внимания» (#1811) не показывается при открытой
 * карточке/модальном слое (там она перекрывала бы правые кнопки шапки) и на
 * /tasks (там её роль выполняют переключатели «Требует действия»/«Просрочено»).
 * Подавления (mute/snooze/DND/открытый чат) — в shouldToast (toast-store).
 *
 * В десктоп-оболочке веб-тосты не рендерятся (всплывающий канал один — нативные
 * попапы), но синхронизация настроек (DND + звук + предзагрузка customSound)
 * обязана работать всегда, ДО раннего `return null` (#2017).
 */
export function NotificationToasts() {
  useDndSettingsSync();
  if (isDesktopShell()) return null;
  return <ToastColumn />;
}

function ToastColumn() {
  const isMobile = useIsMobile();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const cardStack = useCardStack();
  const modalLayerOpen = useModalLayerCovered();
  const personal = useNotificationsToastStore((s) => s.personal);
  const actions = useNotificationsToastStore((s) => s.actions);
  const mutedSync = useMutedSnoozeSync();
  void mutedSync;
  // Ф4: эскалация по паузам (idle/смена раздела) — одна мягкая волна ≤1/5мин.
  usePauseEscalation();
  // #616: сводная «Требуют внимания» следует журналу — внимание угасло
  // (письмо открыто/уведомление прочитано в другой вкладке), карточка не
  // висит бесконечно. Тот же ключ сводки, что у заголовка вкладки — один
  // запрос; WS notification.read/dispatch держит кэш свежим.
  const summary = useNotificationSummary();
  useActionsFollowJournal(summary.data);
  const attention = summary.data?.attention;
  // #1811: персистентная сводная не перекрывает модальную карточку/диалог и
  // фильтры /tasks (там уже есть свои переключатели «Требует действия»).
  const showActionsToast =
    actions.count > 0 &&
    attention !== 0 &&
    cardStack.length === 0 &&
    !modalLayerOpen &&
    pathname !== '/tasks';

  return (
    <div
      aria-live="polite"
      aria-label={ui.notifications.bellLabel}
      data-notification-toasts
      className={cn(
        'pointer-events-none absolute top-[calc(3.5rem+14px)] z-[70] flex flex-col gap-[5px]',
        isMobile ? 'right-2 left-2 w-auto' : 'right-4 w-[360px]',
      )}
    >
      {showActionsToast && <ActionsToast count={attention ?? actions.count} />}
      {personal.map((toast) => (
        <PersonalToastCard
          key={toast.key}
          toastKey={toast.key}
          snapshot={toast.snapshot}
          count={toast.count}
          attempt={toast.attempt}
        />
      ))}
    </div>
  );
}

function PersonalToastCard({
  toastKey,
  snapshot,
  count,
  attempt,
}: {
  toastKey: string;
  snapshot: Parameters<ReturnType<typeof useNotificationsToastStore.getState>['push']>[0];
  count: number;
  attempt: number;
}) {
  const dismiss = useNotificationsToastStore((s) => s.dismissPersonal);
  const read = useReadNotification();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openCard = useOpenCard();

  useEffect(() => {
    const arm = () => {
      timer.current = setTimeout(() => dismiss(toastKey), PERSONAL_TOAST_TTL_MS);
    };
    arm();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // #1149: «+1» обновляет count/addedAt у того же ключа — таймер обязан
    // перевзвестись, иначе второй тост живёт остаток окна первого.
  }, [dismiss, toastKey, count]);

  const urgent = snapshot.priority === 'urgent';
  const view = presentNotification({
    kind: snapshot.kind,
    sourceType: snapshot.sourceType,
    preview: snapshot.preview,
    subjectTitle: snapshot.subjectTitle,
    conversationTitle: snapshot.conversationTitle,
    actorName: snapshot.actorName,
  });
  // Клик — к источнику (F1, #300): у тоста только снимок события, источник
  // чата восстанавливается по conversationId (срочное — лист ознакомления).
  function open() {
    // Уведомление задачи (#252) — сразу карточка задачи, не лист просмотра;
    // письмо — карточка письма. Маппинг — общий с лентой (sourceCardOf),
    // чтобы копии не расходились (баг: тост письма уводил в ридер).
    const card = snapshot.priority === 'urgent' ? null : sourceCardOf(snapshot);
    if (card) {
      openSourceCard(openCard, card, snapshot.threadRootId, undefined, snapshot.messageId);
    } else if (snapshot.priority !== 'urgent' && snapshot.sourceType === 'absence') {
      const target = { ...snapshot, sourceType: 'absence' as const };
      if (sourceSectionOf(target)) {
        read.mutate(snapshot.notificationId);
        openSourceSection(target);
      } else {
        openNotificationReader(snapshot.notificationId);
      }
    } else {
      openNotificationReader(snapshot.notificationId);
    }
  }
  return (
    // Карточка — вида десктопного попапа (popup-view.tsx): поверхность
    // node-panel (--card + бордюр + радиус поверхностей), аватар задаёт
    // высоту, два слоя текста (заголовок 13 semibold / тело 12 muted),
    // крестик абсолютный у правого верхнего угла.
    <div
      className="node-panel shadow-sm pointer-events-auto relative flex items-start gap-2.5 p-2"
      onMouseEnter={() => timer.current && clearTimeout(timer.current)}
      onMouseLeave={() => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => dismiss(toastKey), 2500);
      }}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left"
        onClick={() => {
          open();
          dismiss(toastKey);
        }}
      >
        {!snapshot.actorName ? (
          <NotificationKindIcon kind={snapshot.kind} className="size-14" />
        ) : snapshot.actorAvatarUrl ? (
          <PersonAvatar
            name={snapshot.actorName}
            avatarUrl={snapshot.actorAvatarUrl}
            className="size-14 shrink-0"
          />
        ) : snapshot.actorId ? (
          <PersonAvatarById
            userId={snapshot.actorId}
            name={snapshot.actorName}
            className="size-14 shrink-0"
          />
        ) : (
          <PersonAvatar name={snapshot.actorName} className="size-14 shrink-0" />
        )}
        <span className="min-w-0 flex-1">
          {/* Отступ под крестик — только у строки заголовка: тело ниже
              крестика и использует всю ширину (канон попапа). */}
          <span className="flex items-center gap-1.5 pr-6">
            <span className="truncate text-[13px] leading-4 font-semibold">{view.title}</span>
            {urgent && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-4xl bg-danger-soft px-1.5 py-0.5 text-[10px] font-semibold text-danger">
                <Zap className="size-3" strokeWidth={1.75} fill="currentColor" />
                {attempt > 0 ? ui.notifications.toastUrgentRepeat : ui.notifications.priorityUrgent}
              </span>
            )}
            {count > 1 && (
              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                +{count - 1}
              </span>
            )}
          </span>
          {view.reason && (
            <span className="mt-1 line-clamp-2 text-[12px] leading-4 text-muted-foreground [overflow-wrap:anywhere]">
              <MentionSnippet text={view.reason} />
            </span>
          )}
          {view.context && (
            <span className="mt-0.5 block truncate text-[12px] leading-4 text-muted-foreground">
              {view.context}
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        aria-label={ui.common.close}
        className="text-muted-foreground hover:bg-accent hover:text-foreground absolute top-1 right-1 z-10 flex size-5 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100"
        onClick={() => dismiss(toastKey)}
      >
        <X className="size-3.5" strokeWidth={2.6} />
      </button>
    </div>
  );
}

/** Сводная карточка «Требуют внимания»: число — внимание из сводки журнала
 *  (#1233), отформатированное как на колокольчике (`formatCount`, cap «999+»),
 *  а не количество срабатываний лейна `actions`. */
function ActionsToast({ count }: { count: number }) {
  const dismiss = useNotificationsToastStore((s) => s.dismissActions);
  return (
    <div className="node-panel shadow-sm pointer-events-auto relative flex items-center gap-2.5 p-2">
      <span className="grid size-14 shrink-0 place-items-center rounded-full bg-warning/15 text-warning">
        <CheckCheck className="size-5" strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] leading-4 font-semibold">
        {ui.notifications.toastActionsSummary}
        <span className="ml-1.5 font-mono text-[12px] text-muted-foreground tabular-nums">
          {formatCount(count)}
        </span>
      </span>
      {/* mr-5 — clearance абсолютного крестика у правого края. */}
      <button
        type="button"
        className="mr-5 text-xs font-medium whitespace-nowrap text-info hover:underline"
        onClick={() => {
          dismiss();
          // Открываем глобальное окно Центра поверх текущего экрана (#1199).
          useNotificationDetailStore.getState().openCenter();
        }}
      >
        {ui.notifications.toastOpen}
      </button>
      <button
        type="button"
        aria-label={ui.common.close}
        className="text-muted-foreground hover:bg-accent hover:text-foreground absolute top-1 right-1 z-10 flex size-5 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100"
        onClick={dismiss}
      >
        <X className="size-3.5" strokeWidth={2.6} />
      </button>
    </div>
  );
}

/**
 * Сводная «Требуют внимания» следует журналу (#616): сводка — та же, что у
 * заголовка вкладки (общий ключ кэша, один запрос); внимание угасло —
 * карточка гаснет (локальный счётчик раньше висел бесконечно после
 * прочтения источника в другой вкладке/разделе).
 */
function useActionsFollowJournal(summary: { attention: number } | undefined): void {
  const syncWithAttention = useNotificationsToastStore((s) => s.syncWithAttention);
  useEffect(() => {
    if (summary) syncWithAttention(summary.attention);
  }, [summary, syncWithAttention]);
}

/** Muted/mutedUntil/soundOnly/snoozed беседы → тост-гейты (B3/B4, #2021): один запрос, тишина на моках. */
function useMutedSnoozeSync(): void {
  const setConversationFlags = useNotificationsToastStore((s) => s.setConversationFlags);
  const { data } = useConversations();
  useEffect(() => {
    if (!data) return;
    const now = Date.now();
    const muted = new Set<string>();
    const mutedUntil = new Map<string, number>();
    const soundOnly = new Set<string>();
    const snoozed = new Set<string>();
    for (const c of data.items) {
      if (c.mutedUntil != null) {
        const untilMs = Date.parse(c.mutedUntil);
        if (Number.isFinite(untilMs)) mutedUntil.set(c.id, untilMs);
      } else if (isConversationEffectivelyMuted(c, now)) {
        muted.add(c.id);
      }
      if (isConversationSoundOnly(c, now)) soundOnly.add(c.id);
      if (c.snoozed) snoozed.add(c.id);
    }
    setConversationFlags({ muted, mutedUntil, soundOnly, snoozed });
  }, [data, setConversationFlags]);
}

/** Синхронизирует расписание «Не беспокоить» и настройки звука из сервера (W14-12, #2017). */
function useDndSettingsSync(): void {
  const setDnd = useNotificationsToastStore((s) => s.setDnd);
  const { data } = useNotificationSettings();
  useEffect(() => {
    installNotificationSoundUnlock();
  }, []);
  useEffect(() => {
    if (!data) return;
    setDnd({ enabled: data.dndEnabled, start: data.dndStart, end: data.dndEnd });
    syncNotificationSoundSettings(data);
  }, [data, setDnd]);
}
