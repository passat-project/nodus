import { CalendarCheck2, Check, CircleHelp, Lock, MapPin, X } from 'lucide-react';
import { useState } from 'react';
import { ui, type CalendarInvitationItem, type RespondMeetingBody } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { openCardViaBridge } from '../../../../shared/lib/card-bridge.js';
import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { useCalendarInvitations } from '../../api/calendar-queues.js';
import { useMeetingMutation } from '../../api/meeting-mutations.js';
import { meetingWhen } from '../../lib/meeting-calendar.js';
import { ScopeButton } from '../planner/scope-button.js';

const t = ui.calendar.meetings;
type ReplyScope = RespondMeetingBody['scope'];
const REPLY_SCOPES: readonly ReplyScope[] = ['this', 'all'];
const CHOICES = [
  { status: 'accepted', Icon: Check },
  { status: 'tentative', Icon: CircleHelp },
  { status: 'declined', Icon: X },
] as const;

/**
 * Модальное окно «Приглашения на встречи» (#1495):
 * показывает все будущие неотвеченные личные приглашения (1 строка на повторяющуюся серию,
 * без событий компании и прошедших встреч) с быстрым ответом прямо в строке и переходом к карточке.
 */
export function InvitationsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, isLoading, isError, refetch } = useCalendarInvitations(open);
  const respond = useMeetingMutation();
  const [declineDraft, setDeclineDraft] = useState<{ key: string; reason: string } | null>(null);

  const items = data?.items ?? [];
  const hasUrgent = items.some((item) => item.urgent);
  const hasVisibleDraft =
    declineDraft !== null &&
    items.some((item) => `${item.eventId}:${item.occurrenceStart}` === declineDraft.key);

  const handleClose = () => {
    setDeclineDraft(null);
    onClose();
  };

  const submitAnswer = (
    item: CalendarInvitationItem,
    status: RespondMeetingBody['status'],
    scope: ReplyScope,
    comment?: string,
  ) => {
    const rowKey = `${item.eventId}:${item.occurrenceStart}`;
    respond.mutate(
      {
        kind: 'rsvp',
        id: item.eventId,
        body: {
          status,
          occurrenceStart: item.occurrenceStart,
          scope,
          ...(status === 'declined' && comment?.trim() ? { comment: comment.trim() } : {}),
        },
      },
      {
        onSuccess: () => {
          setDeclineDraft((cur) => (cur?.key === rowKey ? null : cur));
        },
      },
    );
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
            setDeclineDraft(null);
          }
        }}
        className="flex max-h-[82vh] max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        data-calendar-invitations-dialog
      >
        <DialogHeader className="shrink-0 flex-row items-center justify-between gap-2 px-5 pt-4 pb-3">
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="text-base font-semibold">{t.invitationsTitle}</DialogTitle>
            {items.length > 0 ? (
              <CountBadge count={items.length} tone={hasUrgent ? 'danger' : 'muted'} size="sm" />
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t.close}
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
              <p className="text-sm text-muted-foreground">{t.invitationsLoadError}</p>
              <Button type="button" variant="ghost" onClick={() => void refetch()}>
                {t.retry}
              </Button>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-1.5 py-10 text-center">
              <CalendarCheck2 className="size-8 text-muted-foreground/60" strokeWidth={1.5} />
              <p className="text-sm font-medium text-foreground">{t.invitationsEmpty}</p>
              <p className="text-xs text-muted-foreground">{t.invitationsEmptyHint}</p>
            </div>
          ) : (
            <ul className="flex flex-col gap-2.5" data-invitations-list>
              {items.map((item) => {
                const rowKey = `${item.eventId}:${item.occurrenceStart}`;
                const isDeclining = declineDraft?.key === rowKey;
                return (
                  <li
                    key={rowKey}
                    data-invitation-row={item.eventId}
                    className="flex flex-col gap-2.5 rounded-lg bg-muted/45 p-3"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleClose();
                        openCardViaBridge({
                          kind: 'meeting',
                          id: item.eventId,
                          occurrenceStart: item.occurrenceStart,
                        });
                      }}
                      className="flex w-full flex-col gap-1.5 rounded-md text-left transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.visibility === 'private' ? (
                          <Lock className="size-[0.8rem] shrink-0 text-muted-foreground" />
                        ) : null}
                        <span className="text-sm font-semibold break-words text-foreground">
                          {item.title}
                        </span>
                        {item.urgent ? (
                          <NodeChip tone="danger">{t.invitationsUrgent}</NodeChip>
                        ) : null}
                        {item.repeating ? (
                          <NodeChip tone="muted">
                            {item.recurrence ? t.frequency[item.recurrence.frequency] : t.repeats}
                          </NodeChip>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span className="font-mono text-foreground/85 tabular-nums">
                          {meetingWhen(item)}
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <PersonAvatar
                            name={item.organizer.displayName}
                            avatarUrl={item.organizer.avatarUrl}
                            className="size-4 shrink-0"
                          />
                          <span>{withoutPatronymic(item.organizer.displayName)}</span>
                        </span>
                        {item.resourceNames.length > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="size-[0.75rem] shrink-0" />
                            <span>{item.resourceNames.join(', ')}</span>
                          </span>
                        ) : null}
                      </div>
                    </button>

                    {isDeclining ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          autoFocus
                          aria-label={t.declineReason}
                          placeholder={t.declineReason}
                          value={declineDraft.reason}
                          maxLength={300}
                          className="h-8 min-w-40 flex-1 bg-card"
                          onChange={(e) =>
                            setDeclineDraft((cur) =>
                              cur?.key === rowKey ? { key: rowKey, reason: e.target.value } : cur,
                            )
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !item.repeating && !respond.isPending) {
                              e.preventDefault();
                              submitAnswer(item, 'declined', 'this', declineDraft.reason);
                            }
                          }}
                        />
                        <Button type="button" variant="ghost" onClick={() => setDeclineDraft(null)}>
                          {t.cancel}
                        </Button>
                        <ScopeButton
                          variant="destructive"
                          disabled={respond.isPending}
                          repeating={item.repeating}
                          question={t.seriesReply}
                          scopes={REPLY_SCOPES}
                          onPick={(scope) =>
                            submitAnswer(item, 'declined', scope, declineDraft.reason)
                          }
                        >
                          {t.reply}
                        </ScopeButton>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {CHOICES.map(({ status, Icon }) => (
                          <ScopeButton
                            key={status}
                            variant={status === 'accepted' ? 'default' : 'ghost'}
                            disabled={respond.isPending}
                            repeating={item.repeating && status !== 'declined'}
                            question={t.seriesReply}
                            scopes={REPLY_SCOPES}
                            onPick={(scope) => {
                              if (status === 'declined') {
                                setDeclineDraft({ key: rowKey, reason: '' });
                              } else {
                                submitAnswer(item, status, scope);
                              }
                            }}
                          >
                            <Icon data-icon="inline-start" />
                            {t.answer[status]}
                          </ScopeButton>
                        ))}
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
