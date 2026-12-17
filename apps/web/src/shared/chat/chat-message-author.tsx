import type { ReactElement } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { shortPersonName } from '../lib/format.js';
import {
  composerKeysForConversation,
  insertMentionIntoComposer,
} from './composer-insert-registry.js';

/**
 * Имя автора пузыря как кнопка: клик вставляет упоминание автора в композер
 * беседы/треда через реестр вставки (#1560, канон Битрикс). Ключи реестра —
 * тред → беседа → лента канала (приоритет композера, канон composer-focus).
 */
export function AuthorMentionButton({ message }: { message: ChatMessage }): ReactElement {
  return (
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
  );
}
