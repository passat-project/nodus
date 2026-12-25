import { Check, ClipboardCheck, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { ui, type ResourceBooking } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { useDecideResourceBooking } from '../../../../shared/calendar/calendar-api.js';
import { openCardViaBridge } from '../../../../shared/lib/card-bridge.js';
import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { useResourceApprovalRequests } from '../../api/calendar-queues.js';
import { formatMinskDateTimeShort } from '../../lib/booking-timeline.js';

/**
 * Модальное окно «Заявки на ресурсы» (#1495):
 * показывает ответственному все актуальные брони в статусе `pending`,
 * позволяет одобрить или отклонить (с причиной) прямо в строке либо перейти к карточке брони.
 */
export function ResourceRequestsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = ui.calendar.requests;
  const cardText = ui.calendar.bookingCard;
  const { data, isLoading, isError, refetch } = useResourceApprovalRequests(open);
  const decide = useDecideResourceBooking();
  const submittingRef = useRef(false);
  const [rejectDraft, setRejectDraft] = useState<{ id: string; reason: string } | null>(null);

  const items = data?.items ?? [];
  const hasUrgent = items.some((item) => item.urgent);
  const hasVisibleDraft =
    rejectDraft !== null && items.some((item) => item.booking.id === rejectDraft.id);

  const handleClose = () => {
    setRejectDraft(null);
    onClose();
  };

  /** Отправляет решение по заявке с синхронным замком против двойного клика. */
  const handleDecide = async (
    booking: ResourceBooking,
    decision: 'approve' | 'reject',
    reasonText?: string,
  ) => {
    if (submittingRef.current || decide.isPending) return;
    submittingRef.current = true;
    try {
      await decide.mutateAsync({
        id: booking.id,
        body: {
          decision,
          reason: decision === 'reject' ? (reasonText ?? '').trim() || null : null,
        },
      });
      setRejectDraft((cur) => (cur?.id === booking.id ? null : cur));
      toast.success(decision === 'approve' ? cardText.approvedSuccess : cardText.rejectedSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    } finally {
      submittingRef.current = false;
    }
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
        onInteractOutside={hasVisibleDraft ? (e) => e.preventDefault() : undefined}
        onEscapeKeyDown={(e) => {
          if (hasVisibleDraft) {
            e.preventDefault();
            setRejectDraft(null);
          }
        }}
        className="flex max-h-[82vh] max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        data-calendar-requests-dialog
      >
        <DialogHeader className="shrink-0 flex-row items-center justify-between gap-2 px-5 pt-4 pb-3">
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="text-base font-semibold">{t.title}</DialogTitle>
            {items.length > 0 ? (
              <CountBadge count={items.length} tone={hasUrgent ? 'danger' : 'muted'} size="sm" />
            ) : null}
          </div>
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
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 pb-5">
          {isLoading && !data ? (
            <div className="flex flex-col gap-2.5">
              <Skeleton className="h-24 w-full rounded-lg" />
              <Skeleton className="h-24 w-full rounded-lg" />
            </div>
          ) : isError ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <p className="text-sm text-muted-foreground">{t.loadError}</p>
              <Button type="button" variant="ghost" onClick={() => void refetch()}>
                {ui.calendar.meetings.retry}
              </Button>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-1.5 py-10 text-center">
              <ClipboardCheck className="size-8 text-muted-foreground/60" strokeWidth={1.5} />
              <p className="text-sm font-medium text-foreground">{t.empty}</p>
              <p className="text-xs text-muted-foreground">{t.emptyHint}</p>
            </div>
          ) : (
            <ul className="flex flex-col gap-2.5" data-resource-requests-list>
              {items.map(({ booking, urgent }) => {
                const isRejecting = rejectDraft?.id === booking.id;
                const period = `${formatMinskDateTimeShort(booking.startsAt)} — ${
                  booking.endsAt
                    ? formatMinskDateTimeShort(booking.endsAt)
                    : ui.calendar.resources.openEndedBadge
                }`;
                return (
                  <li
                    key={booking.id}
                    data-resource-request-row={booking.id}
                    className="flex flex-col gap-2.5 rounded-lg bg-muted/45 p-3"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleClose();
                        openCardViaBridge({ kind: 'booking', id: booking.id });
                      }}
                      className="flex w-full flex-col gap-1.5 rounded-md text-left transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold break-words text-foreground">
                          {booking.resourceName}
                        </span>
                        {!booking.detailsHidden && booking.title ? (
                          <span className="text-sm break-words text-muted-foreground">
                            · {booking.title}
                          </span>
                        ) : null}
                        {urgent ? <NodeChip tone="danger">{t.urgent}</NodeChip> : null}
                        {booking.linkedChildBooking ? (
                          <NodeChip tone="muted">
                            {booking.linkedChildBooking.resourceName}
                          </NodeChip>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span className="font-mono text-foreground/85 tabular-nums">{period}</span>
                        <span className="inline-flex items-center gap-1.5">
                          <PersonAvatar
                            name={booking.holder.displayName}
                            avatarUrl={booking.holder.avatarUrl}
                            className="size-4 shrink-0"
                          />
                          <span>{withoutPatronymic(booking.holder.displayName)}</span>
                        </span>
                      </div>

                      {!booking.detailsHidden && booking.comment ? (
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {booking.comment}
                        </p>
                      ) : null}
                    </button>

                    {isRejecting ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          autoFocus
                          aria-label={cardText.rejectReasonPlaceholder}
                          placeholder={cardText.rejectReasonPlaceholder}
                          value={rejectDraft.reason}
                          maxLength={500}
                          className="h-8 min-w-40 flex-1 bg-card"
                          onChange={(e) =>
                            setRejectDraft((cur) =>
                              cur?.id === booking.id
                                ? { id: booking.id, reason: e.target.value }
                                : cur,
                            )
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !decide.isPending) {
                              e.preventDefault();
                              void handleDecide(booking, 'reject', rejectDraft.reason);
                            }
                          }}
                        />
                        <Button type="button" variant="ghost" onClick={() => setRejectDraft(null)}>
                          {ui.common.cancel}
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          disabled={decide.isPending}
                          onClick={() => void handleDecide(booking, 'reject', rejectDraft.reason)}
                        >
                          {t.rejectSubmit}
                        </Button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          disabled={decide.isPending}
                          onClick={() => void handleDecide(booking, 'approve')}
                        >
                          <Check data-icon="inline-start" />
                          {t.approve}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={decide.isPending}
                          onClick={() => setRejectDraft({ id: booking.id, reason: '' })}
                        >
                          <X data-icon="inline-start" />
                          {t.reject}
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
