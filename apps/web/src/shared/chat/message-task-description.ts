import { ui } from '@nodus/contracts';

/** Лимит описания задачи — тот же, что в схеме создания (`CreateTaskBody`). */
const DESCRIPTION_LIMIT = 5000;

/**
 * Описание задачи, созданной из сообщения чата (#863): шапка «Задача создана
 * на основе сообщения» и цитата текста. Ссылка-связка в поле НЕ кладётся —
 * длинный URL занимал бы весь textarea; она добавляется при отправке
 * (`buildCreateBody`) и живёт в карточке задачи, а в окне показывается
 * компактной строкой «Открыть сообщение в чате». Цитата обрезается с запасом
 * под эту ссылку, чтобы итоговое описание уложилось в 5000.
 */
export function messageTaskDescription(text: string, sourceMessageUrl: string): string {
  const header = `${ui.chat.toTaskDescriptionHeader}\n\n`;
  const link = `\n\n${ui.chat.toTaskSourceLink} ${sourceMessageUrl}`;
  const quote = quoteText(text);
  if (!quote) return header.trimEnd();
  const available = DESCRIPTION_LIMIT - header.length - link.length;
  if (available <= 0) return header.trimEnd();
  const clipped =
    quote.length > available ? `${quote.slice(0, Math.max(0, available - 1)).trimEnd()}…` : quote;
  return `${header}${clipped}`;
}

/** Цитата как в ответе чата: каждая строка — с «>». */
function quoteText(text: string): string {
  if (!text.trim()) return '';
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
    .trimEnd();
}
