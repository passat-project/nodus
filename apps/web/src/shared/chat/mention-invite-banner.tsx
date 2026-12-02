import { useQueryClient } from '@tanstack/react-query';
import { ErrorCode, ui, type MessageMentionInvite, type UserRef } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Info, UserPlus, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { api, ApiError } from '../api-client.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { chatKeys } from './chat-keys.js';
import { useMentionInviteStore } from './mention-invite-store.js';

/** Человекочитаемое перечисление упомянутых не-участников («Иванов И.» или «Иванов И. и ещё 2»). */
function formatMentionNames(users: readonly UserRef[]): string {
  const first = users[0]?.displayName ?? '';
  if (users.length <= 1) return first;
  if (users.length === 2) {
    return `${first} ${ui.chat.andConjunction} ${users[1]!.displayName}`;
  }
  return `${first} ${ui.chat.andConjunction} ${ui.chat.andMore} ${users.length - 1}`;
}

/** Текст причины отказа при добавлении наблюдателя (#440, #496, секретный проект). */
function inviteErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === ErrorCode.FIELD_LOCKED) return ui.chat.mentionInvite.lockedError;
    if (error.code === ErrorCode.PROJECT_TASK_MEMBERS_INVALID) {
      return ui.chat.mentionInvite.secretProjectError;
    }
  }
  return ui.chat.mentionInvite.partialError;
}

/**
 * Компактная плашка над строкой ввода композера после @/+ упоминания
 * не-участника в чате задачи или письма (#440):
 * - при наличии права (`canInvite = true`) предлагает «Добавить … в наблюдатели? [Добавить] [Нет]»;
 * - без права показывает однострочную подсказку, кого попросить добавить сотрудника.
 */
export function MentionInviteBanner({
  scope,
  conversationId,
}: {
  scope: string;
  conversationId?: string;
}) {
  const queryClient = useQueryClient();
  const invite = useMentionInviteStore((s) => s.invites[scope] ?? null);
  const clear = useMentionInviteStore((s) => s.clear);
  const setInvite = useMentionInviteStore((s) => s.set);
  const [pending, setPending] = useState(false);

  if (!invite || invite.users.length === 0) return null;

  const names = formatMentionNames(invite.users);

  async function handleConfirm(current: MessageMentionInvite) {
    setPending(true);
    try {
      if (current.entityType === 'letter') {
        await api(`/letters/${current.entityId}/participants`, {
          method: 'POST',
          body: { userIds: current.users.map((u) => u.id), role: 'observer' },
        });
        toast.success(ui.chat.mentionInvite.addedToast);
        void queryClient.invalidateQueries({ queryKey: ['letters', 'detail', current.entityId] });
        if (conversationId) {
          void queryClient.invalidateQueries({ queryKey: chatKeys.members(conversationId) });
        }
        clear(scope);
        return;
      }

      // Задача: POST /tasks/:id/participants принимает по одному сотруднику.
      const results = await Promise.allSettled(
        current.users.map((user) =>
          api(`/tasks/${current.entityId}/participants`, {
            method: 'POST',
            body: { userId: user.id, role: 'observer' },
          }),
        ),
      );
      const failedUsers: UserRef[] = [];
      let firstError: unknown = null;
      let succeededCount = 0;
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          succeededCount += 1;
        } else {
          // 409 (уже участник) считаем безвредным идемпотентным исходом.
          if (res.reason instanceof ApiError && res.reason.status === 409) {
            succeededCount += 1;
          } else {
            failedUsers.push(current.users[idx]!);
            firstError ??= res.reason;
          }
        }
      });

      if (succeededCount > 0) {
        void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(current.entityId) });
        if (conversationId) {
          void queryClient.invalidateQueries({ queryKey: chatKeys.members(conversationId) });
        }
      }
      if (failedUsers.length === 0) {
        toast.success(ui.chat.mentionInvite.addedToast);
        clear(scope);
      } else {
        toast.error(inviteErrorMessage(firstError));
        setInvite(scope, { ...current, users: failedUsers });
      }
    } catch (error) {
      toast.error(inviteErrorMessage(error));
    } finally {
      setPending(false);
    }
  }

  if (!invite.canInvite) {
    const hint =
      invite.entityType === 'task'
        ? ui.chat.mentionInvite.noRightsTask
        : ui.chat.mentionInvite.noRightsLetter;
    return (
      <div
        role="status"
        data-slot="mention-invite-banner"
        className="flex items-center gap-2 rounded-lg bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground"
      >
        <Info className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate">
          {hint} ({names})
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={ui.chat.mentionInvite.close}
          onClick={() => clear(scope)}
        >
          <X className="size-3.5" strokeWidth={1.75} />
        </Button>
      </div>
    );
  }

  return (
    <div
      role="status"
      data-slot="mention-invite-banner"
      className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-foreground"
    >
      <UserPlus className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate">
        {ui.chat.mentionInvite.prefix} <span className="font-medium">{names}</span>{' '}
        {ui.chat.mentionInvite.suffix}
      </span>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="default"
          size="xs"
          disabled={pending}
          onClick={() => void handleConfirm(invite)}
        >
          <span className="leading-none pt-px">{ui.chat.mentionInvite.add}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={pending}
          onClick={() => clear(scope)}
        >
          <span className="leading-none pt-px">{ui.chat.mentionInvite.dismiss}</span>
        </Button>
      </div>
    </div>
  );
}
