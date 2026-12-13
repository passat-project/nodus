import { CalendarCheck2, Check, Pencil, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ui, type ResourceBookingScope, type ResourceBookingStatus } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Input } from '@nodus/ui/components/input';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { useReadEntityNotifications } from '../../../../shared/api/read-entity-notifications.js';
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
import { BookingCardDetails } from './booking-card-details.js';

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

/** Экран 5 (§4c): карточка бронирования в слайдере (`CardKind = 'booking'`, #470). */
export function BookingCard({ bookingId }: { bookingId: string }) {
  const t = ui.calendar.bookingCard;
  useReadEntityNotifications('resource_booking', bookingId);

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

  // Сбрасываем локальные состояния при переключении карточки в стеке без размонтирования.
  useEffect(() => {
    setRejectReason('');
    setRejectMode(false);
    setEditOpen(false);
  }, [bookingId]);

  if (isLoading && !booking) {
    return (
      <div className="flex flex-1 flex-col gap-3 p-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (isError || !booking) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
        {t.notFound}
      </div>
    );
  }

  // Во время переключения `bookingId` в стеке (placeholderData) блокируем мутации, чтобы не задеть предыдущую бронь.
  const isStaleBooking = isPlaceholderData || booking.id !== bookingId;

  /** Утверждает или отклоняет заявку на бронирование. */
  const handleDecide = async (decision: 'approve' | 'reject') => {
    if (isStaleBooking) return;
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
    if (isStaleBooking) return;
    try {
      await returnBooking.mutateAsync(booking.id);
      toast.success(t.returnedSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    }
  };

  /** Отменяет бронь (одиночную или выбранный охват серии). */
  const handleCancel = async (scope: ResourceBookingScope = 'this') => {
    if (isStaleBooking) return;
    try {
      await cancelBooking.mutateAsync({ id: booking.id, body: { scope } });
      toast.success(t.cancelledSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    }
  };

  const hasActions =
    booking.permissions.canReturn || booking.permissions.canEdit || booking.permissions.canCancel;

  return (
    <div className="flex h-full min-h-0 flex-col bg-card" data-booking-card={booking.id}>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-4">
        <CalendarCheck2 className="size-4 text-muted-foreground" />
        <span
          className={cn('rounded-md px-2 py-0.5 text-xs font-medium', statusTone(booking.status))}
        >
          {t.statuses[booking.status]}
        </span>
        {booking.linkedParentBooking ? (
          <span className="text-xs text-muted-foreground">{t.linkedManagedHint}</span>
        ) : null}
      </div>

      {booking.status === 'pending' && booking.permissions.canDecide ? (
        <div className="flex flex-col gap-2 border-b border-border bg-warning/10 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="default"
              disabled={isStaleBooking || decide.isPending}
              onClick={() => void handleDecide('approve')}
            >
              <Check className="size-4" />
              <span>{t.approve}</span>
            </Button>
            {rejectMode ? (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Input
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder={t.rejectReasonPlaceholder}
                  className="h-8 bg-card"
                />
                <Button
                  type="button"
                  variant="destructive"
                  size="default"
                  disabled={isStaleBooking || decide.isPending}
                  onClick={() => void handleDecide('reject')}
                >
                  {t.reject}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setRejectMode(false)}
                >
                  <X className="size-4" />
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="default"
                disabled={isStaleBooking}
                onClick={() => setRejectMode(true)}
              >
                <X className="size-4" />
                <span>{t.reject}</span>
              </Button>
            )}
          </div>
        </div>
      ) : null}

      <BookingCardDetails booking={booking} definitions={definitions} />

      {hasActions ? (
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-t border-border px-6">
          <div className="flex items-center gap-2">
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
            ) : null}
            {booking.permissions.canEdit ? (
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
          </div>

          {booking.permissions.canCancel ? (
            booking.seriesId ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="default"
                    disabled={isStaleBooking || cancelBooking.isPending}
                  >
                    <Trash2 className="size-4" />
                    <span>{t.cancelAction}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto min-w-52">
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
                disabled={isStaleBooking || cancelBooking.isPending}
                onClick={() => void handleCancel('this')}
              >
                <Trash2 className="size-4" />
                <span>{t.cancelAction}</span>
              </Button>
            )
          ) : null}
        </div>
      ) : null}

      <BookingFormDialog
        open={editOpen}
        booking={booking}
        types={types}
        resources={resources}
        onClose={() => setEditOpen(false)}
      />
    </div>
  );
}
