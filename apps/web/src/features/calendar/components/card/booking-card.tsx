import { CalendarDays, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ui, type ResourceBookingScope, type ResourceBookingStatus } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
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
import {
  BookingCardDetails,
  BookingCardFooter,
  BookingDecisionBar,
} from './booking-card-details.js';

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
  const busyRef = useRef(false);
  const bookingIdRef = useRef(bookingId);
  bookingIdRef.current = bookingId;

  // Сбрасываем локальные состояния при переключении `bookingId` без размонтирования.
  useEffect(() => {
    setRejectReason('');
    setRejectMode(false);
    setEditOpen(false);
  }, [bookingId]);

  // Во время переключения `bookingId` (placeholderData) блокируем мутации, чтобы не задеть предыдущую бронь.
  const isStaleBooking = isPlaceholderData || (booking != null && booking.id !== bookingId);
  const isMutating = decide.isPending || returnBooking.isPending || cancelBooking.isPending;
  const actionsDisabled = isStaleBooking || isMutating;

  /** Утверждает или отклоняет заявку на бронирование с общим синхронным замком. */
  const handleDecide = async (decision: 'approve' | 'reject') => {
    if (!booking || actionsDisabled || busyRef.current) return;
    busyRef.current = true;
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
    } finally {
      busyRef.current = false;
    }
  };

  /** Фиксирует досрочный возврат ресурса с общим синхронным замком. */
  const handleReturn = async () => {
    if (!booking || actionsDisabled || busyRef.current) return;
    busyRef.current = true;
    try {
      await returnBooking.mutateAsync(booking.id);
      toast.success(t.returnedSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    } finally {
      busyRef.current = false;
    }
  };

  /** Отменяет бронь (одиночную или выбранный охват серии) и закрывает окно, если карточка не переключилась. */
  const handleCancel = async (scope: ResourceBookingScope = 'this') => {
    if (!booking || actionsDisabled || busyRef.current) return;
    const targetId = booking.id;
    busyRef.current = true;
    try {
      await cancelBooking.mutateAsync({ id: targetId, body: { scope } });
      toast.success(t.cancelledSuccess);
      if (bookingIdRef.current === targetId) onClose?.();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    } finally {
      busyRef.current = false;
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
                  disabled={actionsDisabled}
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

              <BookingCardFooter
                booking={booking}
                disabled={actionsDisabled}
                onCancel={(scope) => void handleCancel(scope)}
                onEdit={() => setEditOpen(true)}
                onReturn={() => void handleReturn()}
                onClose={onClose}
              />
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
