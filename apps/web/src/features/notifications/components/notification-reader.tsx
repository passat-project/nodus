import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, X } from 'lucide-react';
import type { Notification } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { Button } from '@nodus/ui/components/button';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { isModalLayerOpen } from '../../../shared/attention/modal-layers.js';
import { hasOpenPopperLayer } from '../../../shared/lib/overlay-layers.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import {
  findNotificationInCache,
  useNotifications,
  useReadNotification,
} from '../api/notifications-api.js';
import { useNotificationDetailStore } from '../model/detail-store.js';
import {
  sourceCardOf,
  openSourceCard,
  openSourceSection,
  sourceSectionOf,
} from '../model/open-notification.js';

import { NotificationKindIcon } from './notification-kind-icon.js';
import { presentFeedNotification } from '../model/format-notification.js';

/**
 * Встроенная панель просмотра уведомления (#244, #1199): открывается
 * внутри глобального окна Центра уведомлений (для важных `urgent` и записей
 * без карточки-источника), не уводя пользователя со страницы на Главную.
 *
 * Источник записи: сначала живой кэш журнала (все страницы `attention`/`low`/
 * `all`/поиска), затем снимок из стора (гарантирует открытие записей из
 * догруженных страниц и поиска `?q=` вне первых 50 строк `filter=all`), и
 * fallback на `useNotifications('all')` при входе по голому `id` (из тоста).
 * Просмотр = прочтение (#244): открытие сразу гасит уведомление оптимистично.
 */
export function NotificationReader({
  /** true — рендер внутри `NotificationsCenterDialog` (Esc управляет сам Dialog). */
  inline = false,
}: {
  inline?: boolean;
}) {
  const queryClient = useQueryClient();
  const notificationId = useNotificationDetailStore((s) => s.notificationId);
  const snapshot = useNotificationDetailStore((s) => s.snapshot);
  const backToList = useNotificationDetailStore((s) => s.backToList);
  const close = useNotificationDetailStore((s) => s.close);
  const closeCenter = useNotificationDetailStore((s) => s.closeCenter);
  const { data, isLoading } = useNotifications('all');

  const cachedItem = notificationId ? findNotificationInCache(queryClient, notificationId) : null;
  const snapshotItem = snapshot && snapshot.id === notificationId ? snapshot : null;
  const fallbackItem =
    notificationId !== null ? (data?.items.find((n) => n.id === notificationId) ?? null) : null;
  const item = fallbackItem ?? cachedItem ?? snapshotItem;

  // Guard: запись исчезла и не найдена ни в снимке, ни в кэше, ни в fallback-ответе.
  useEffect(() => {
    if (notificationId !== null && !item && !isLoading && data) {
      close();
    }
  }, [notificationId, item, data, isLoading, close]);

  // Автономный Esc-слушатель (вне Dialog — для тестов и изолированного монтажа).
  useEffect(() => {
    if (inline || notificationId === null) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // #1161: Esc принадлежит верхнему слою (Ctrl+K, поповер, другое окно).
      if (hasOpenPopperLayer() || isModalLayerOpen()) return;
      close();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inline, notificationId, close]);

  if (notificationId === null) return null;

  const content = (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="gap-1.5 text-muted-foreground hover:text-foreground"
          onClick={backToList}
        >
          <ArrowLeft className="size-4" strokeWidth={1.75} />
          {ui.notifications.backToList}
        </Button>
        <span className="min-w-0 flex-1 truncate text-base font-semibold text-foreground">
          {item ? ui.notifications.kindTitles[item.kind] : ui.notifications.detailTitle}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={ui.common.close}
          onClick={inline ? closeCenter : close}
        >
          <X className="size-4" strokeWidth={1.75} />
        </Button>
      </header>
      {item ? (
        <PlainBody item={item} onCloseAll={inline ? closeCenter : close} />
      ) : isLoading ? (
        <ReaderSkeleton />
      ) : null}
    </>
  );

  if (inline) {
    return <div className="flex min-h-0 flex-1 flex-col">{content}</div>;
  }

  return (
    <div
      role="dialog"
      aria-label={ui.notifications.detailTitle}
      className="slider-shadow flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground"
    >
      {content}
    </div>
  );
}

function ReaderSkeleton() {
  return (
    <div className="flex w-full flex-col gap-4 px-6 py-6">
      <Skeleton className="h-10 w-64 rounded-lg" />
      <Skeleton className="h-4 w-40 rounded-md" />
      <Skeleton className="mt-2 h-32 w-full rounded-[10px]" />
      <Skeleton className="h-4 w-3/4 rounded-md" />
    </div>
  );
}

/** Мета источника: автор (аватар) или иконка вида события и момент — единая шапка тела карточки. */
function ReaderMeta({ item }: { item: Notification }) {
  const view = presentFeedNotification(item);
  return (
    <div className="flex items-center gap-3">
      {item.actor === null ? (
        <NotificationKindIcon kind={item.kind} className="size-10" />
      ) : (
        <PersonAvatar
          name={item.actor.displayName}
          avatarUrl={item.actor.avatarUrl}
          className="size-10"
        />
      )}
      <div className="min-w-0">
        <div className="truncate text-sm font-semibold">
          {view.layout === 'entity'
            ? view.title
            : (item.actor?.displayName ?? ui.notifications.detailTitle)}
        </div>
        <div className="text-xs text-muted-foreground">
          {new Date(item.createdAt).toLocaleString('ru-RU')}
        </div>
      </div>
    </div>
  );
}

/** Тело уведомления: полный текст (urgentText или preview) и переход к источнику.
 *  Открытие карточки — уже прочтение (#244): гашение уходит оптимистично. */
function PlainBody({ item, onCloseAll }: { item: Notification; onCloseAll: () => void }) {
  const read = useReadNotification();
  const openCard = useOpenCard();
  const source = sourceCardOf(item);
  // У источника без карточки (маршрут процесса, #448) ссылка ведёт в раздел.
  const section = sourceSectionOf(item);

  // Один вызов на запись: ремаунты (StrictMode) и рефетчи не дёргают повторно.
  const firedFor = useRef<string | null>(null);
  useEffect(() => {
    if (item.readAt !== null || firedFor.current === item.id) return;
    firedFor.current = item.id;
    read.mutate(item.id);
  }, [item.id, item.readAt, read]);

  const view = presentFeedNotification(item);
  const bodyText =
    item.urgentText ?? (view.layout === 'entity' ? view.reason : (item.preview ?? ''));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <ReaderMeta item={item} />
        <p className="mt-5 text-[15px] leading-relaxed whitespace-pre-wrap text-foreground/90">
          {bodyText}
        </p>
      </div>
      {source || section ? (
        <footer className="shrink-0 border-t border-border px-6 py-3.5">
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              onClick={() => {
                onCloseAll();
                if (!source) {
                  openSourceSection(item);
                  return;
                }
                // Уведомление об ответе в треде — источник с окном треда (#300).
                openSourceCard(openCard, source, item.threadRootId, undefined, item.messageId);
              }}
            >
              {ui.notifications.detailOpenSource}
            </Button>
          </div>
        </footer>
      ) : null}
    </div>
  );
}
