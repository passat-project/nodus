import { useState } from 'react';
import { ui, type ChatMessage } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';

import { shortPersonName } from '../lib/format.js';
import { openEmployeeCardFromChat, useChatEmployeeCardStartTab } from './employee-card-nav.js';
import { useReactionToggle } from './reaction-mutations.js';
import { ReactionGlyph } from './reaction-glyph.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { UserDeactivatedBadge } from '../ui/user-deactivated-badge.js';

/** Реакции сообщения: плоские моно-чипы на токенах. Чип — кнопка
 *  (#124, канон Telegram): клик toggle'ит свою реакцию оптимистично. Ховер по
 *  чипу — тултип «кто поставил»: аватар+ФИО списком (вердикт 27.09 п.4; один
 *  поставивший — одна строка); клик по строке списка — карточка сотрудника
 *  (тот же механизм и стартовая вкладка, что у аватара автора/упоминания).
 *  users — опционально на рендере: api без поля (например, собран из main при
 *  деве с новым фронт-деревом) не роняет ленту, тултип просто не показывается.
 *  Key включает count/mine: смена реакции перемонтирует чип и проигрывает
 *  pop-анимацию (reaction-pop, globals).
 *  Тон — по поверхности (#127): на залитом своём пузыре чипы в акценте пузыря
 *  (зелёный/светло-синий), на чужом пузыре и постах канала — info/нейтраль.
 *  Файл отдельный от chat-message.tsx: потребитель стикер-сообщения
 *  (#143) не должен закольцовывать импорты (I5, одна ответственность). */
export function MessageReactions({
  message,
  onFilled = false,
}: {
  message: ChatMessage;
  /** Чипы на залитом своём пузыре — акцент пузыря вместо info. */
  onFilled?: boolean;
}) {
  const toggle = useReactionToggle(message.conversationId);
  const startTab = useChatEmployeeCardStartTab();
  // Открытый тултип «кто поставил»: после выбора сотрудника гасим его
  // контролируемо — иначе Radix держит портал открытым под курсором поверх
  // карточки сотрудника до ухода мыши (#1822).
  const [openReaction, setOpenReaction] = useState<string | null>(null);
  if (message.reactions.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {message.reactions.map((reaction) => {
        const users = reaction.users ?? [];
        const reactionKey = `${reaction.emoji}:${reaction.count}:${reaction.mine}`;
        const chip = (
          <button
            type="button"
            aria-pressed={reaction.mine}
            aria-label={`${reaction.emoji} ${reaction.count}`}
            onClick={() =>
              toggle.mutate({
                messageId: message.id,
                emoji: reaction.emoji,
                remove: reaction.mine,
              })
            }
            className={cn(
              'reaction-pop inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-label-sm tabular-nums transition-colors',
              onFilled
                ? cn(
                    // Текст чипа на залитом пузыре — foreground поверхности
                    // (акцент на тёмной заливке не дотягивал AA, валидатор
                    // #127); hue реакции несут бордюр и подложка.
                    reaction.mine
                      ? 'border-bubble-out-accent/50 bg-bubble-out-accent/20 text-bubble-out-foreground'
                      : 'border-bubble-out-accent/30 bg-transparent text-bubble-out-foreground/80 hover:bg-bubble-out-accent/10',
                  )
                : reaction.mine
                  ? 'border-info/40 bg-info-soft/60 text-info'
                  : 'border-border bg-accent/40 text-muted-foreground hover:border-foreground/40',
            )}
          >
            <ReactionGlyph emoji={reaction.emoji} className="size-4" />
            {reaction.count}
          </button>
        );
        if (users.length === 0) {
          return <span key={reactionKey}>{chip}</span>;
        }
        return (
          <Tooltip
            key={reactionKey}
            open={openReaction === reactionKey}
            onOpenChange={(open) =>
              setOpenReaction((current) =>
                open ? reactionKey : current === reactionKey ? null : current,
              )
            }
          >
            <TooltipTrigger asChild>{chip}</TooltipTrigger>
            <TooltipContent side="top" className="p-1">
              <span className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
                {users.map((user) => (
                  <button
                    key={user.id}
                    type="button"
                    data-slot="reaction-user"
                    aria-label={`${user.displayName}, ${ui.chat.openEmployeeCard}`}
                    title={user.displayName}
                    onClick={(event) => {
                      event.stopPropagation();
                      setOpenReaction(null);
                      openEmployeeCardFromChat(
                        user.id,
                        event.currentTarget.getBoundingClientRect(),
                        startTab,
                      );
                    }}
                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-left outline-none transition-colors hover:bg-background/10 focus-visible:ring-1 focus-visible:ring-background/60"
                  >
                    <PersonAvatar
                      name={user.displayName}
                      avatarUrl={user.avatarUrl}
                      decorative
                      className="size-5 shrink-0"
                    />
                    <span className="text-xs">{shortPersonName(user.displayName)}</span>
                    <UserDeactivatedBadge user={user} />
                  </button>
                ))}
              </span>
            </TooltipContent>
          </Tooltip>
        );
      })}
    </span>
  );
}
