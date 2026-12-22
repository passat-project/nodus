import { useQueryClient } from '@tanstack/react-query';
import { CheckCheck, ClipboardCheck, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  ui,
  type Absence,
  type AbsenceRequestItem,
  type AbsenceRequestsTab,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { api } from '../../../shared/api-client.js';
import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import { desktopDismissPopups, isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { notificationsKeys } from '../../../shared/notifications-keys.js';
import { PriorityCountBadge } from '../../../shared/chat/priority-count-badge.js';
import { useAbsenceRequestsState } from '../lib/use-absence-requests-state.js';
import { AbsenceRequestRow } from './absence-request-row.js';
import { AbsenceRequestsFilters } from './absence-requests-filters.js';

export interface AbsenceRequestsDialogProps {
  open: boolean;
  /** Начальная вкладка (из deep-link или по умолчанию по роли). */
  initialTab?: AbsenceRequestsTab;
  /** ID заявки для прокрутки и подсветки из уведомления (deep-link). */
  initialRequestId?: string;
  /** Текущая дата YYYY-MM-DD. */
  today: string;
  /** Подразделения компании для фильтра «Входящие». */
  departments: readonly DepartmentOption[];
  onClose: () => void;
  /** Открыть карточку записи (просмотр или правка). */
  onOpenAbsence: (absence: Absence) => void;
  /** Перейти на таймлайн к дате и сотруднику заявки. */
  onGoToTimeline: (item: AbsenceRequestItem) => void;
  /** Открыть окно создания новой заявки с предзаполнением отклонённой. */
  onResubmit: (absence: Absence) => void;
}

/**
 * Единое модальное окно «Заявки на отсутствия» (#1485) в стиле `ResourceRequestsDialog`:
 * вкладки «Входящие / Мои» с приоритетными счётчиками, инлайн-одобрение (вкл. ст. 171 ТК РБ),
 * инлайн-отказ с обязательной причиной и авто-прочтение «Моих» без пересортировки списка.
 */
export function AbsenceRequestsDialog({
  open,
  initialTab,
  initialRequestId,
  today,
  departments,
  onClose,
  onOpenAbsence,
  onGoToTimeline,
  onResubmit,
}: AbsenceRequestsDialogProps) {
  const t = ui.absences.requests;
  const queryClient = useQueryClient();
  const readAbsenceRef = useRef<string | null>(null);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const state = useAbsenceRequestsState({ open, initialTab, initialRequestId, scrollRoot });

  // Гасим уведомления по открытой заявке напрямую, т.к. диалог регистрируется в modal-layers (W14-14).
  useEffect(() => {
    if (!open || !initialRequestId || initialRequestId.startsWith('temp-')) {
      readAbsenceRef.current = null;
      return;
    }
    if (readAbsenceRef.current === initialRequestId) return;
    readAbsenceRef.current = initialRequestId;
    if (isDesktopShell()) void desktopDismissPopups(initialRequestId);
    void api<{ read: number }>('/notifications/read-by-source', {
      method: 'POST',
      body: { sourceType: 'absence', sourceId: initialRequestId },
    })
      .then((res) => {
        if (res.read > 0) void queryClient.invalidateQueries({ queryKey: notificationsKeys.all });
      })
      .catch(() => {});
  }, [open, initialRequestId, queryClient]);

  const handleClose = () => {
    state.setRejectDraft(null);
    state.setSickApproveDraft(null);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        onInteractOutside={state.hasVisibleDraft ? (event) => event.preventDefault() : undefined}
        onEscapeKeyDown={(event) => {
          if (state.hasVisibleDraft) {
            event.preventDefault();
            state.setRejectDraft(null);
            state.setSickApproveDraft(null);
          }
        }}
        className="flex max-h-[82vh] max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        data-absence-requests-dialog
      >
        <DialogHeader className="shrink-0 flex-row items-center justify-between gap-2 px-5 pt-3.5 pb-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="text-base font-semibold">{t.title}</DialogTitle>
            <PriorityCountBadge unread={state.activeUnread} size="sm" />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {state.showMarkAllRead ? (
              <Button
                type="button"
                variant="ghost"
                disabled={state.isMarkingSeen}
                onClick={state.handleMarkAllRead}
              >
                <CheckCheck data-icon="inline-start" />
                {t.markAllRead}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui.common.close}
              onClick={handleClose}
              className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
            >
              <X className="size-4" strokeWidth={1.75} />
            </Button>
          </div>
        </DialogHeader>

        <AbsenceRequestsFilters
          canApprove={state.canApprove}
          tab={state.tab}
          onTabChange={state.handleTabChange}
          counters={state.counters}
          range={state.range}
          onRangeChange={state.setRange}
          status={state.status}
          onStatusChange={state.setStatus}
          search={state.search}
          onSearchChange={state.setSearch}
          departmentId={state.departmentId}
          onDepartmentChange={state.setDepartmentId}
          type={state.type}
          onTypeChange={state.setType}
          departments={departments}
        />

        <div
          ref={setScrollRoot}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 pt-2.5 pb-4"
        >
          {state.requestsQuery.isLoading && !state.requestsQuery.data ? (
            <div className="flex flex-col gap-2.5">
              <Skeleton className="h-24 w-full rounded-lg" />
              <Skeleton className="h-24 w-full rounded-lg" />
            </div>
          ) : state.requestsQuery.isError ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <p className="text-sm text-muted-foreground">{t.loadError}</p>
              <Button
                type="button"
                variant="ghost"
                onClick={() => void state.requestsQuery.refetch()}
              >
                {t.retry}
              </Button>
            </div>
          ) : state.items.length === 0 ? (
            <div className="flex flex-col items-center gap-1.5 py-10 text-center">
              <ClipboardCheck className="size-8 text-muted-foreground/60" strokeWidth={1.5} />
              <p className="text-sm font-medium text-foreground">
                {state.hasFilters
                  ? t.emptyFiltered
                  : state.tab === 'inbox'
                    ? t.emptyInbox
                    : t.emptyMine}
              </p>
              <p className="text-xs text-muted-foreground">
                {state.hasFilters
                  ? t.emptyFilteredHint
                  : state.tab === 'inbox'
                    ? t.emptyInboxHint
                    : t.emptyMineHint}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              <ul className="flex flex-col gap-1.5" data-absence-requests-list>
                {state.items.map((item) => (
                  <AbsenceRequestRow
                    key={item.absence.id}
                    item={item}
                    tab={state.tab}
                    today={today}
                    showNewBadge={state.initialUnreadIds.has(item.absence.id) || item.unread}
                    highlighted={state.highlightedId === item.absence.id}
                    rejectDraft={state.rejectDraft}
                    sickApproveDraft={state.sickApproveDraft}
                    isPending={state.isPending}
                    rowRef={state.tab === 'mine' ? state.registerRow(item.absence.id) : undefined}
                    onStartReject={(id) => {
                      state.setSickApproveDraft(null);
                      state.setRejectDraft({ id, comment: '' });
                    }}
                    onRejectCommentChange={(id, comment) =>
                      state.setRejectDraft((cur) => (cur?.id === id ? { id, comment } : cur))
                    }
                    onCancelReject={() => state.setRejectDraft(null)}
                    onSubmitReject={state.handleSubmitReject}
                    onStartApprove={state.handleStartApprove}
                    onSickAdjustChange={(id, adjust) =>
                      state.setSickApproveDraft((cur) => (cur?.id === id ? { id, adjust } : cur))
                    }
                    onCancelSickApprove={() => state.setSickApproveDraft(null)}
                    onConfirmSickApprove={state.handleConfirmSickApprove}
                    onOpenAbsence={(absence) => {
                      handleClose();
                      onOpenAbsence(absence);
                    }}
                    onGoToTimeline={(reqItem) => {
                      state.setRejectDraft(null);
                      state.setSickApproveDraft(null);
                      onGoToTimeline(reqItem);
                    }}
                    onResubmit={(absence) => {
                      handleClose();
                      onResubmit(absence);
                    }}
                    onWithdraw={state.handleWithdraw}
                  />
                ))}
              </ul>

              {state.requestsQuery.hasNextPage ? (
                <div className="flex justify-center">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={state.requestsQuery.isFetchingNextPage}
                    onClick={() => void state.requestsQuery.fetchNextPage()}
                  >
                    {t.loadMore}
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
