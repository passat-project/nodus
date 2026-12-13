import { CalendarDays, Pencil, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ui, type ResourceBookingScope, type ResourceBookingStatus } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { useReadEntityNotifications } from '../../../../shared/api/read-entity-notifications.js';
import { openCardViaBridge } from '../../../../shared/lib/card-bridge.js';
import {
  useCancelResourceBooking,
  useDecideResourceBooking,
  useResourceBooking,
  useResources,
  useResourceTypes,
  useReturnResourceBooking,
} from '../../../../shared/calendar/calendar-api.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { BookingFormDialog } from '../dialogs/booking-form-dialog.js';
import { BookingCardDetails, BookingDecisionBar } from './booking-card-details.js';

/** Тон бейджа статуса бронирования на токенах темы. */
function statusTone(status: ResourceBookingStatus): string {
  switch (status) {
    case 'confirmed':
      return 'bg-success/15 text-success';
    case 'pending':
      return 'bg-warning/15 text-warning';
    case 'returned':
      return 'bg-muted text-muted-foreground';
    case 'rejected':
    case 'cancelled':
      return 'bg-danger/15 text-danger';
  }
}

/**
 * Компактное окно просмотра бронирования (`CardKind = 'booking'`, #470):
 * 1-в-1 повторяет габарит и подачу `AbsenceDialog` (`max-w-lg`, высота по содержимому,
 * без полноэкранного пустого слайдера). При клике «Редактировать» открывает `BookingFormDialog`.
 */
export function BookingCard({
  bookingId,
  open = true,
  onClose,
}: {
  bookingId: string;
  /** При открытии карточки сотрудника поверх в стеке (`dormant`) временно скрывается. */
  open?: boolean;
  onClose?: () => void;
}) {
  const t = ui.calendar.bookingCard;
  useReadEntityNotifications('resource_booking', open ? bookingId : '');

  const [rejectReason, setRejectReason] = useState('');
  const [rejectMode, setRejectMode] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  const { data: booking, isLoading, isError, isPlaceholderData } = useResourceBooking(bookingId);
  const { data: types = [] } = useResourceTypes({ includeArchived: true, enabled: editOpen });
  const { data: resources = [] } = useResources({ includeArchived: true }, { enabled: editOpen });
  const { data: definitions = [] } = useCustomFieldDefinitions('resource');

  const decide = useDecideResourceBooking();
  const returnBooking = useReturnResourceBooking();
  const cancelBooking = useCancelResourceBooking();

  // Сбрасываем локальные состояния при переключении `bookingId` без размонтирования.
  useEffect(() => {
    setRejectReason('');
    setRejectMode(false);
    setEditOpen(false);
  }, [bookingId]);

  // Во время переключения `bookingId` (placeholderData) блокируем мутации, чтобы не задеть предыдущую бронь.
  const isStaleBooking = isPlaceholderData || (booking != null && booking.id !== bookingId);

  /** Утверждает или отклоняет заявку на бронирование. */
  const handleDecide = async (decision: 'approve' | 'reject') => {
    if (!booking || isStaleBooking) return;
    try {
      await decide.mutateAsync({
        id: booking.id,
        body: { decision, reason: decision === 'reject' ? rejectReason.trim() || null : null },
      });
      setRejectMode(false);
      setRejectReason('');
      toast.success(decision === 'approve' ? t.approvedSuccess : t.rejectedSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    }
  };

  /** Фиксирует досрочный возврат ресурса. */
  const handleReturn = async () => {
    if (!booking || isStaleBooking) return;
    try {
      await returnBooking.mutateAsync(booking.id);
      toast.success(t.returnedSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    }
  };

  /** Отменяет бронь (одиночную или выбранный охват серии) и закрывает окно. */
  const handleCancel = async (scope: ResourceBookingScope = 'this') => {
    if (!booking || isStaleBooking) return;
    try {
      await cancelBooking.mutateAsync({ id: booking.id, body: { scope } });
      toast.success(t.cancelledSuccess);
      onClose?.();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    }
  };

  const titleText = !booking
    ? t.title
    : booking.detailsHidden
      ? ui.calendar.resources.hiddenBarTitle
      : (booking.title ?? t.title);

  return (
    <>
      <Dialog
        open={open && !editOpen}
        onOpenChange={(next) => {
          if (!next && open && !editOpen) onClose?.();
        }}
      >
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          onInteractOutside={rejectMode ? (e) => e.preventDefault() : undefined}
          className="max-w-lg gap-0 p-0 sm:max-w-lg"
          data-booking-card={booking?.id ?? bookingId}
          data-card-surface=""
        >
          <DialogHeader className="flex-row items-center justify-between gap-2 px-5 pt-4 pb-0">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <DialogTitle className="min-w-0 truncate text-base font-semibold">
                {titleText}
              </DialogTitle>
              {booking ? (
                <span
                  className={cn(
                    'shrink-0 rounded-md px-2 py-0.5 text-xs font-medium',
                    statusTone(booking.status),
                  )}
                >
                  {t.statuses[booking.status]}
                </span>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui.common.close}
              onClick={() => onClose?.()}
              className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
            >
              <X className="size-4" strokeWidth={1.75} />
            </Button>
          </DialogHeader>

          {isLoading && !booking ? (
            <div className="flex flex-col gap-3 px-5 py-4">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : isError || !booking ? (
            <div className="px-5 py-6 text-center text-sm text-muted-foreground">{t.notFound}</div>
          ) : (
            <>
              {booking.status === 'pending' && booking.permissions.canDecide ? (
                <BookingDecisionBar
                  rejectMode={rejectMode}
                  rejectReason={rejectReason}
                  disabled={isStaleBooking || decide.isPending}
                  onRejectModeChange={setRejectMode}
                  onRejectReasonChange={setRejectReason}
                  onDecide={(decision) => void handleDecide(decision)}
                />
              ) : null}

              <BookingCardDetails booking={booking} definitions={definitions} />
              {booking.eventId && !booking.detailsHidden ? (
                <div className="mx-5 mb-3 flex flex-wrap items-center justify-between gap-1 rounded-lg bg-muted px-3 py-1.5 text-xs text-muted-foreground">
                  <span>{ui.calendar.meetings.linkedHint}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={isStaleBooking}
                    onClick={() => openCardViaBridge({ kind: 'meeting', id: booking.eventId! })}
                  >
                    <CalendarDays data-icon="inline-start" />
                    {ui.calendar.meetings.openMeeting}
                  </Button>
                </div>
              ) : null}

              <DialogFooter className="shrink-0 flex-row items-center justify-between gap-2 px-5 pt-1 pb-4">
                <div>
                  {booking.permissions.canCancel ? (
                    booking.seriesId ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="default"
                            className="text-danger hover:text-danger"
                            disabled={isStaleBooking || cancelBooking.isPending}
                          >
                            <Trash2 className="size-4" />
                            <span>{t.cancelAction}</span>
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-auto min-w-52">
                          <DropdownMenuItem onClick={() => void handleCancel('this')}>
                            {t.cancelScopeThis}
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => void handleCancel('following')}>
                            {t.cancelScopeFollowing}
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => void handleCancel('all')}>
                            {t.cancelScopeAll}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="default"
                        className="text-danger hover:text-danger"
                        disabled={isStaleBooking || cancelBooking.isPending}
                        onClick={() => void handleCancel('this')}
                      >
                        <Trash2 className="size-4" />
                        <span>{t.cancelAction}</span>
                      </Button>
                    )
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  {booking.permissions.canEdit && !booking.eventId ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="default"
                      disabled={isStaleBooking}
                      onClick={() => setEditOpen(true)}
                    >
                      <Pencil className="size-4" />
                      <span>{t.editAction}</span>
                    </Button>
                  ) : null}
                  {booking.permissions.canReturn ? (
                    <Button
                      type="button"
                      size="default"
                      disabled={isStaleBooking || returnBooking.isPending}
                      onClick={() => void handleReturn()}
                    >
                      <RotateCcw className="size-4" />
                      <span>{t.returnAction}</span>
                    </Button>
                  ) : !booking.permissions.canEdit && !booking.permissions.canCancel ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="default"
                      onClick={() => onClose?.()}
                    >
                      {ui.common.close}
                    </Button>
                  ) : null}
                </div>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {booking ? (
        <BookingFormDialog
          open={open && editOpen}
          booking={booking}
          types={types}
          resources={resources}
          onClose={() => setEditOpen(false)}
        />
      ) : null}
    </>
  );
}
