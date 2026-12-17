import type { ReactElement, ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { shortPersonName } from '../lib/format.js';
import { personTone } from '../ui/person-tone.js';
import {
  composerKeysForConversation,
  insertMentionIntoComposer,
} from './composer-insert-registry.js';

/**
 * Верхняя строка пузыря с именем автора (#96): имя кликабельно — вставляет
 * упоминание автора в композер беседы/треда через реестр вставки (#1560,
 * канон Битрикс). Ключи реестра — тред → беседа → лента канала (приоритет
 * композера, канон composer-focus).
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
      <button
        type="button"
        title={ui.chat.mentionAuthorHint}
        aria-label={`${ui.chat.mentionAuthorHint}: ${message.author.displayName}`}
        onClick={() => {
          for (const key of composerKeysForConversation(
            message.conversationId,
            message.threadRootId,
          )) {
            if (
              insertMentionIntoComposer(key, {
                id: message.author.id,
                label: message.author.displayName,
              })
            ) {
              break;
            }
          }
        }}
        className="truncate transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/40"
      >
        {shortPersonName(message.author.displayName)}
      </button>
      {nameSuffix}
    </span>
  );
}
