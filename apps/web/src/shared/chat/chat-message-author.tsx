import { createContext, useContext, type ReactElement, type ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { shortPersonName } from '../lib/format.js';
import { personTone } from '../ui/person-tone.js';
import { isDeactivatedUser, UserDeactivatedBadge } from '../ui/user-deactivated-badge.js';
import { insertMentionIntoComposer } from './composer-insert-registry.js';

/**
 * Целевой композер для клика по имени автора (#1560): хост ленты (беседа,
 * тред, канал) передаёт свой `focusId`; хосты без композера (витрина
 * «Избранного», окна-источники, readOnly) ничего не предоставляют — кнопка
 * имени не рендерится вовсе (ложный интерактив и утечка фокуса в чужой
 * композер исключены — ревью #1656).
 */
const MentionTargetContext = createContext<string | null>(null);

export function MentionTargetProvider({
  focusId,
  children,
}: {
  focusId: string | null;
  children: ReactNode;
}) {
  return <MentionTargetContext.Provider value={focusId}>{children}</MentionTargetContext.Provider>;
}

/**
 * Имя автора пузыря/поста как кнопка: клик вставляет упоминание автора в
 * композер хоста ленты (#1560, канон Битрикс). Вне провайдера (нет композера)
 * рендерится обычным span'ом — интерактив не притворяется.
 */
export function AuthorMentionButton({
  message,
  className,
}: {
  message: ChatMessage;
  className?: string;
}): ReactElement {
  const focusId = useContext(MentionTargetContext);
  // Уволенного автора нельзя упоминать — клик не вставляет @упоминание в композер (#1873).
  if (!focusId || isDeactivatedUser(message.author)) {
    return <span className={className}>{shortPersonName(message.author.displayName)}</span>;
  }
  return (
    <button
      type="button"
      title={ui.chat.mentionAuthorHint}
      aria-label={`${ui.chat.mentionAuthorHint}: ${message.author.displayName}`}
      onClick={() => {
        insertMentionIntoComposer(focusId, {
          id: message.author.id,
          label: message.author.displayName,
        });
      }}
      className={cn(
        'cursor-pointer text-left transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/40',
        className,
      )}
    >
      {shortPersonName(message.author.displayName)}
    </button>
  );
}

/**
 * Верхняя строка пузыря с именем автора (#96): персональный цвет (#180),
 * имя кликабельно (#1560), суффикс (бейджи/кто-ещё) — рядом.
 */
export function AuthorNameRow({
  message,
  nameSuffix,
}: {
  message: ChatMessage;
  nameSuffix?: ReactNode;
}): ReactElement {
  return (
    <span
      className={cn(
        '-mt-[3px] flex min-w-0 items-baseline gap-1 text-sm leading-[19px] font-semibold',
        personTone(message.author.id),
      )}
    >
      <AuthorMentionButton message={message} className="truncate" />
      <UserDeactivatedBadge user={message.author} />
      {nameSuffix}
    </span>
  );
}
