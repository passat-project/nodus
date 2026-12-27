import { CalendarX2, ListPlus, Lock, MessagesSquare, Pencil, X } from 'lucide-react';
import { useState } from 'react';
import { Permission, ui, type Meeting } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useModuleEnabled } from '../../../../shared/api/module-available.js';
import { useReadEntityNotifications } from '../../../../shared/api/read-entity-notifications.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import { openTaskCreate } from '../../../../shared/tasks/task-create-store.js';
import { meetingTaskPrefill, openMeetingChat, useMeetingChat } from '../../api/meeting-chat.js';
import { useMeetingMutation } from '../../api/meeting-mutations.js';
import { useMeeting } from '../../api/meeting-queries.js';
import { MeetingFormDialog } from '../planner/meeting-form-dialog.js';
import { ScopeButton } from '../planner/scope-button.js';
import { MeetingDetails, MeetingWhen } from './meeting-details.js';
import { MeetingResponse } from './meeting-response.js';

const t = ui.calendar.meetings;

export function MeetingCard({
  id,
  occurrenceStart,
  open,
  onClose,
}: {
  id: string;
  occurrenceStart?: string;
  open: boolean;
  onClose: () => void;
}) {
  const { data, isError } = useMeeting(id, occurrenceStart, open);
  const [edit, setEdit] = useState<Meeting | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const cancel = useMeetingMutation();
  const chat = useMeetingChat();
  const me = useAuthStore((s) => s.user);
  const tasks = useModuleEnabled('tasks', 'tasks');
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const canCreate = tasks && me?.permissions.includes(Permission.TASK_CREATE);
  // Гасим уведомления встречи даже при 404/isError (например, после удаления или потери доступа, #1918),
  // чтобы красный бейдж колокольчика не зависал навсегда.
  useReadEntityNotifications('calendar_event', open && (Boolean(data) || isError) ? id : '');
  const meeting = data && !isError && !data.opaqueBusy ? data : null;
  const canCancel = data?.opaqueBusy ? data.canAdminCancel : meeting?.canEdit;
  const canAnswer =
    meeting &&
    !meeting.isOrganizer &&
    (meeting.rsvpStatus || meeting.isCompanyEvent) &&
    Date.parse(meeting.endsAt) > Date.now();
  // Обсуждать встречу могут её активные (не отказавшиеся) участники при включённом модуле чата (I10).
  const canDiscuss =
    chatEnabled &&
    meeting?.attendees.some((a) => a.user.id === me?.id && a.status !== 'declined') &&
    meeting.attendees.some((a) => a.user.id !== me?.id);
  if (!open) return null;
  // Сохранение закрывает и форму, и карточку: правка закончена, результат виден в календаре.
  // Отказ от правки возвращает в карточку, откуда форму открыли.
  if (edit)
    return (
      <MeetingFormDialog
        meeting={edit}
        interval={edit}
        onClose={() => setEdit(null)}
        onSaved={onClose}
      />
    );

  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        data-card-surface=""
        mobileSheet={false}
        data-meeting-card={id}
        className="flex max-w-lg flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"
        onInteractOutside={writing || reason !== null ? (e) => e.preventDefault() : undefined}
      >
        <DialogHeader className="shrink-0 flex-row items-center justify-between gap-2 px-5 pt-4">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {meeting?.visibility === 'private' || data?.opaqueBusy ? (
              <Lock className="size-4 text-muted-foreground" />
            ) : null}
            <DialogTitle className="min-w-0 text-left text-base font-semibold break-words">
              {isError
                ? t.missing
                : data?.opaqueBusy
                  ? t.privatePlaceholder
                  : (meeting?.title ?? t.event)}
            </DialogTitle>
            {meeting?.isCompanyEvent ? <NodeChip tone="teal">{t.companyEvent}</NodeChip> : null}
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label={t.close} onClick={onClose}>
            <X />
          </Button>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4 [&>*]:shrink-0">
          {!data && !isError ? <Skeleton className="h-16 w-full" /> : null}
          {data && !isError ? <MeetingWhen meeting={data} /> : null}
          {meeting?.cancelledAt ? (
            <p role="status" className="rounded-lg bg-danger/10 p-2 text-sm text-danger">
              {t.cancelled}
              {meeting.cancellationReason ? ` · ${meeting.cancellationReason}` : ''}
            </p>
          ) : meeting && canAnswer && reason === null ? (
            <MeetingResponse meeting={meeting} onWriting={setWriting} />
          ) : null}
          {meeting && reason === null ? <MeetingDetails meeting={meeting} /> : null}
          {meeting &&
          !meeting.cancelledAt &&
          !writing &&
          reason === null &&
          (canDiscuss || canCreate) ? (
            <div className="flex flex-wrap items-center gap-1">
              {canDiscuss ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={chat.isPending}
                  onClick={() =>
                    chat.mutate(meeting, {
                      onSuccess: (conversation) => openMeetingChat(conversation, meeting),
                    })
                  }
                >
                  <MessagesSquare data-icon="inline-start" />
                  {t.discuss}
                </Button>
              ) : null}
              {canCreate ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    onClose();
                    openTaskCreate(meetingTaskPrefill(meeting));
                  }}
                >
                  <ListPlus data-icon="inline-start" />
                  {t.createTask}
                </Button>
              ) : null}
            </div>
          ) : null}
          {reason !== null ? (
            <>
              <p className="text-sm font-semibold">{t.confirmCancel}</p>
              <Input
                className="h-8"
                placeholder={t.cancelReason}
                aria-label={t.cancelReason}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={500}
              />
            </>
          ) : null}
        </div>
        {data && !isError && !meeting?.cancelledAt && !writing && canCancel ? (
          <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end gap-1 px-4 pb-4">
            {reason !== null ? (
              <>
                <Button type="button" variant="ghost" onClick={() => setReason(null)}>
                  {t.keepMeeting}
                </Button>
                <ScopeButton
                  variant="destructive"
                  disabled={cancel.isPending || !canCancel}
                  repeating={Boolean(meeting?.repeating || (data.opaqueBusy && data.repeating))}
                  question={t.seriesCancel}
                  onPick={(scope) =>
                    cancel.mutate(
                      {
                        kind: 'cancel',
                        id,
                        body: {
                          reason,
                          scope,
                          occurrenceStart: data.occurrenceStart ?? occurrenceStart ?? data.startsAt,
                        },
                      },
                      { onSuccess: onClose },
                    )
                  }
                >
                  {t.cancelMeeting}
                </ScopeButton>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  className="mr-auto text-danger hover:text-danger"
                  onClick={() => setReason('')}
                >
                  <CalendarX2 data-icon="inline-start" />
                  {t.cancelMeeting}
                </Button>
                {meeting?.canEdit ? (
                  <Button
                    type="button"
                    variant={canAnswer ? 'ghost' : 'default'}
                    onClick={() => setEdit(meeting)}
                  >
                    <Pencil data-icon="inline-start" />
                    {t.edit}
                  </Button>
                ) : null}
              </>
            )}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
