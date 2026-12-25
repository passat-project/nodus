import { Check, Lock, Pencil, RotateCcw, Trash2, X } from 'lucide-react';
import {
  ui,
  type CustomFieldDefinition,
  type ResourceBooking,
  type ResourceBookingScope,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { CustomFieldValueView, refsById } from '../../../../shared/custom-fields/value-view.js';
import { openCardViaBridge } from '../../../../shared/lib/card-bridge.js';
import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../../shared/ui/user-deactivated-badge.js';
import { formatMinskDateTimeShort } from '../../lib/booking-timeline.js';

/** Панель согласования/отклонения для заявки в статусе `pending`. */
export function BookingDecisionBar({
  rejectMode,
  rejectReason,
  disabled,
  onRejectModeChange,
  onRejectReasonChange,
  onDecide,
}: {
  rejectMode: boolean;
  rejectReason: string;
  disabled: boolean;
  onRejectModeChange: (next: boolean) => void;
  onRejectReasonChange: (next: string) => void;
  onDecide: (decision: 'approve' | 'reject') => void;
}) {
  const t = ui.calendar.bookingCard;
  return (
    <div className="mx-5 mt-3 flex items-center gap-2 rounded-lg bg-warning/10 p-3">
      <Button type="button" size="default" disabled={disabled} onClick={() => onDecide('approve')}>
        <Check className="size-4" />
        <span>{t.approve}</span>
      </Button>
      {rejectMode ? (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Input
            value={rejectReason}
            onChange={(e) => onRejectReasonChange(e.target.value)}
            placeholder={t.rejectReasonPlaceholder}
            className="h-8 bg-card"
          />
          <Button
            type="button"
            variant="destructive"
            size="default"
            disabled={disabled}
            onClick={() => onDecide('reject')}
          >
            {t.reject}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.common.cancel}
            onClick={() => onRejectModeChange(false)}
          >
            <X className="size-4" />
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="default"
          disabled={disabled}
          onClick={() => onRejectModeChange(true)}
        >
          <X className="size-4" />
          <span>{t.reject}</span>
        </Button>
      )}
    </div>
  );
}

/**
 * Компактное тело окна просмотра бронирования (#470):
 * повторяет плотность и визуальный ритм `AbsenceDialog` (никаких пустых полотен).
 */
export function BookingCardDetails({
  booking,
  definitions,
}: {
  booking: ResourceBooking;
  definitions: readonly CustomFieldDefinition[];
}) {
  const t = ui.calendar.bookingCard;
  const defById = new Map(definitions.map((d) => [d.id, d]));
  const cfEntries = Object.entries(booking.customFields);
  const refs = refsById(booking.customFieldRefs);

  return (
    <div className="flex max-h-[65vh] flex-col gap-3.5 overflow-y-auto px-5 py-4 text-sm">
      {booking.detailsHidden ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock className="size-4 shrink-0" />
          <span>{t.hiddenPlaceholder}</span>
        </p>
      ) : null}

      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{t.fieldResource}</dt>
          <dd className="min-w-0 truncate font-medium text-foreground">{booking.resourceName}</dd>
        </div>

        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{t.fieldPeriod}</dt>
          <dd className="font-mono text-xs tabular-nums text-foreground">
            {formatMinskDateTimeShort(booking.startsAt)}
            {' — '}
            {booking.endsAt
              ? formatMinskDateTimeShort(booking.endsAt)
              : ui.calendar.resources.openEndedBadge}
          </dd>
        </div>

        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{t.fieldHolder}</dt>
          <dd className="flex items-center">
            <button
              type="button"
              onClick={() => openCardViaBridge({ kind: 'employee', id: booking.holder.id })}
              className="flex min-w-0 items-center gap-2 rounded-md text-left hover:underline"
            >
              <PersonAvatar
                name={booking.holder.displayName}
                avatarUrl={booking.holder.avatarUrl}
                className="size-6 shrink-0"
              />
              <span className="truncate font-medium">
                {withoutPatronymic(booking.holder.displayName)}
              </span>
              <UserDeactivatedBadge user={booking.holder} />
            </button>
          </dd>
        </div>

        {booking.linkedChildBooking ? (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">{t.fieldLinkedChild}</dt>
            <dd className="font-medium text-foreground">
              {booking.linkedChildBooking.resourceName}
            </dd>
          </div>
        ) : null}

        {booking.linkedParentBooking ? (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">{t.fieldLinkedParent}</dt>
            <dd>
              <button
                type="button"
                onClick={() =>
                  openCardViaBridge({ kind: 'booking', id: booking.linkedParentBooking!.id })
                }
                className="font-medium text-primary hover:underline"
              >
                {booking.linkedParentBooking.resourceName}
              </button>
            </dd>
          </div>
        ) : null}

        {booking.returnedAt ? (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">{t.fieldReturnedAt}</dt>
            <dd className="font-mono text-xs tabular-nums">
              {formatMinskDateTimeShort(booking.returnedAt)}
            </dd>
          </div>
        ) : null}
      </dl>

      {!booking.detailsHidden && booking.comment ? (
        <div className="flex flex-col gap-1">
          <NodeLabel label={t.fieldComment} />
          <p className="rounded-lg bg-muted px-3 py-2 text-xs whitespace-pre-wrap text-secondary-foreground">
            {booking.comment}
          </p>
        </div>
      ) : null}

      {!booking.detailsHidden && booking.decisionReason ? (
        <div className="flex flex-col gap-1">
          <NodeLabel label={t.fieldDecisionReason} />
          <p className="rounded-lg bg-muted px-3 py-2 text-xs text-secondary-foreground">
            {booking.decisionReason}
          </p>
        </div>
      ) : null}

      {!booking.detailsHidden && cfEntries.length > 0 ? (
        <div className="flex flex-col gap-2">
          <NodeLabel label={ui.calendar.bookingDialog.attributesSection} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {cfEntries.map(([fieldId, value]) => {
              const def = defById.get(fieldId);
              if (!def) return null;
              return (
                <div key={fieldId} className="flex flex-col gap-0.5 text-sm">
                  <span className="text-xs text-muted-foreground">{def.name}</span>
                  <CustomFieldValueView definition={def} value={value} refs={refs} />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {booking.linkedParentBooking ? (
        <p className="text-xs text-muted-foreground">{t.linkedManagedHint}</p>
      ) : null}
    </div>
  );
}

/** Нижняя панель действий карточки бронирования (отмена, редактирование, возврат). */
export function BookingCardFooter({
  booking,
  disabled,
  onCancel,
  onEdit,
  onReturn,
  onClose,
}: {
  booking: ResourceBooking;
  disabled: boolean;
  onCancel: (scope: ResourceBookingScope) => void;
  onEdit: () => void;
  onReturn: () => void;
  onClose?: () => void;
}) {
  const t = ui.calendar.bookingCard;
  return (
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
                  disabled={disabled}
                >
                  <Trash2 className="size-4" />
                  <span>{t.cancelAction}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-auto min-w-52">
                <DropdownMenuItem disabled={disabled} onClick={() => onCancel('this')}>
                  {t.cancelScopeThis}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={disabled} onClick={() => onCancel('following')}>
                  {t.cancelScopeFollowing}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={disabled} onClick={() => onCancel('all')}>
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
              disabled={disabled}
              onClick={() => onCancel('this')}
            >
              <Trash2 className="size-4" />
              <span>{t.cancelAction}</span>
            </Button>
          )
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        {booking.permissions.canEdit && !booking.eventId ? (
          <Button type="button" variant="ghost" size="default" disabled={disabled} onClick={onEdit}>
            <Pencil className="size-4" />
            <span>{t.editAction}</span>
          </Button>
        ) : null}
        {booking.permissions.canReturn ? (
          <Button type="button" size="default" disabled={disabled} onClick={onReturn}>
            <RotateCcw className="size-4" />
            <span>{t.returnAction}</span>
          </Button>
        ) : !booking.permissions.canEdit && !booking.permissions.canCancel ? (
          <Button type="button" variant="ghost" size="default" onClick={() => onClose?.()}>
            {ui.common.close}
          </Button>
        ) : null}
      </div>
    </DialogFooter>
  );
}
