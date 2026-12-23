import { MoreHorizontal } from 'lucide-react';
import type { ConversationListItem, ConversationMember } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../lib/format.js';
import { UserPresenceDot } from '../socket/presence-dot.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { isDeactivatedUser, UserDeactivatedBadge } from '../ui/user-deactivated-badge.js';
import { canManageSettings, canRemoveMembers } from './conversations.js';
import { employeeCardTabForConversation, openEmployeeCardFromChat } from './employee-card-nav.js';
import { useRemoveMember, useUpdateMemberRole } from './manage-api.js';

/**
 * Строка участника беседы (#186): аватар + имя с ролью и меню «⋯»; вынесена
 * из панели (I5). С #728 строка — переход в карточку сотрудника (стек поверх
 * мессенджера, rect — сама строка): личный диалог живёт в карточке; из
 * групповых бесед/каналов/задач открывается вкладкой «Чат», чтобы сразу
 * написать участнику лично (#1618). Своя строка — пассивная (свой профиль
 * открывается из топбара), меню действий остаётся сиблингом кнопки —
 * вложенных интерактивов нет.
 */

/** Роль под фамилией (#1084): владелец/модератор; участник — без строки.
 *  Чип справа съедал ширину строки и спорил с меню «⋯». */
function roleLabel(role: ConversationMember['role']): string | null {
  if (role === 'owner') return ui.chat.roleChipOwner;
  if (role === 'admin') return ui.chat.roleChipAdmin;
  return null;
}

/** Пункты меню строки участника — чистая функция (unit-тест): права матрицы
 *  + иерархия (актёр строго старше цели), своя строка — без действий. */
export function memberRowActions(params: {
  conversation: ConversationListItem;
  member: ConversationMember;
  meId: string | null | undefined;
}): { makeAdmin: boolean; demoteAdmin: boolean; remove: boolean } {
  const { conversation, member, meId } = params;
  // Чат задачи/письма: состав и роли ведёт сущность (#252) — без команд.
  // Для уволенного участника в скрытой секции роли и исключение не показываются (#1686).
  if (
    member.user.id === meId ||
    member.role === 'owner' ||
    isDeactivatedUser(member.user) ||
    conversation.type === 'task' ||
    conversation.type === 'letter'
  ) {
    return { makeAdmin: false, demoteAdmin: false, remove: false };
  }
  const rank: Record<ConversationMember['role'], number> = { owner: 2, admin: 1, member: 0 };
  const myRank = rank[conversation.myRole];
  const targetRank = rank[member.role];
  return {
    makeAdmin: canManageSettings(conversation) && member.role === 'member',
    demoteAdmin: canManageSettings(conversation) && member.role === 'admin',
    remove: canRemoveMembers(conversation) && myRank > targetRank,
  };
}

export function MemberRow({
  conversation,
  member,
  meId,
}: {
  conversation: ConversationListItem;
  member: ConversationMember;
  meId: string | null | undefined;
}) {
  const updateRole = useUpdateMemberRole(conversation.id);
  const removeMember = useRemoveMember(conversation.id);
  const actions = memberRowActions({ conversation, member, meId });
  const hasMenu = actions.makeAdmin || actions.demoteAdmin || actions.remove;
  const self = member.user.id === meId;
  const role = roleLabel(member.role);
  const deactivated = isDeactivatedUser(member.user);
  // Единая геометрия строки: пилюля-переход с полями px-2 py-2 внутри
  // строки px-2 pr-4 — высота (48px) и отступы (16px слева/справа) прежние,
  // но пилюля получила свою подложку и фокус-рамку.
  const personClass = 'flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-2 text-left';
  const person = (
    <>
      <span className="relative inline-flex shrink-0">
        <PersonAvatar
          name={member.user.displayName}
          avatarUrl={member.user.avatarUrl}
          decorative
          className={cn('size-8 shrink-0', deactivated && 'opacity-60')}
          // Подсказку несёт кнопка строки — второй title не нужен.
          title=""
        />
        {!deactivated ? <UserPresenceDot userId={member.user.id} size="md" ring="card" /> : null}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn('truncate text-sm font-medium', deactivated && 'text-muted-foreground')}
          >
            {withoutPatronymic(member.user.displayName)}
            {self ? (
              <span className="font-normal text-muted-foreground"> ({ui.common.you})</span>
            ) : null}
          </span>
          <UserDeactivatedBadge user={member.user} />
        </div>
        {role && !deactivated ? (
          <div className="truncate text-xs text-muted-foreground">{role}</div>
        ) : null}
      </div>
    </>
  );

  return (
    <div className="flex items-center gap-2.5 px-2 pr-4">
      {self ? (
        <div data-slot="member-person" className={personClass}>
          {person}
        </div>
      ) : (
        <button
          type="button"
          data-slot="member-person"
          // Скринридер: имя человека + действие (действие — из i18n).
          aria-label={`${member.user.displayName}, ${ui.chat.openEmployeeCard}`}
          // Подсказка при наведении — имя участника, не название действия.
          title={member.user.displayName}
          onClick={(event) =>
            openEmployeeCardFromChat(
              member.user.id,
              event.currentTarget.getBoundingClientRect(),
              employeeCardTabForConversation(conversation.type),
            )
          }
          className={cn(
            personClass,
            // Канон фокуса кнопок (packages/ui/.../button.tsx): тонкая рамка,
            // толстые ринги запрещены (nodus-ui-style/references/tokens.md).
            'cursor-pointer outline-none transition-colors hover:bg-accent/60',
            'focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/40',
          )}
        >
          {person}
        </button>
      )}
      {hasMenu ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0 text-muted-foreground"
              aria-label={ui.chat.memberMenu}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {actions.makeAdmin ? (
              <DropdownMenuItem
                onClick={() => updateRole.mutate({ userId: member.user.id, role: 'admin' })}
              >
                {ui.chat.memberMakeAdmin}
              </DropdownMenuItem>
            ) : null}
            {actions.demoteAdmin ? (
              <DropdownMenuItem
                onClick={() => updateRole.mutate({ userId: member.user.id, role: 'member' })}
              >
                {ui.chat.memberDemoteAdmin}
              </DropdownMenuItem>
            ) : null}
            {actions.remove ? (
              <DropdownMenuItem
                variant="destructive"
                onClick={() => removeMember.mutate(member.user.id)}
              >
                {ui.chat.memberRemove}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
