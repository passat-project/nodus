import { ui } from '@nodus/contracts';

import { sourceTaskDescription } from '../tasks/task-source.js';

/**
 * Описание задачи, созданной из сообщения чата (#863): шапка «Задача создана
 * на основе сообщения» и цитата текста. Ссылка-связка в поле НЕ кладётся —
 * она добавляется при отправке (`buildCreateBody`), а в окне показывается
 * компактной строкой «Открыть сообщение в чате» (общая механика — `task-source.ts`).
 */
export function messageTaskDescription(text: string, sourceMessageUrl: string): string {
  return sourceTaskDescription(ui.chat.toTaskDescriptionHeader, text, {
    kind: 'message',
    url: sourceMessageUrl,
  });
}
