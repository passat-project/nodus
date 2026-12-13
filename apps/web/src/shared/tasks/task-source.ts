import { ui } from '@nodus/contracts';

/** Лимит описания задачи — тот же, что в схеме создания (`CreateTaskBody`). */
const DESCRIPTION_LIMIT = 5000;

/** Откуда создана задача: сообщение чата (#863) или встреча календаря (#471). */
export interface TaskSource {
  kind: 'message' | 'meeting';
  /** Постоянный адрес источника: по нему из задачи возвращаются к сообщению или встрече. */
  url: string;
}

const CAPTIONS = {
  message: { open: ui.taskCreate.openSourceMessage, link: ui.chat.toTaskSourceLink },
  meeting: { open: ui.taskCreate.openSourceMeeting, link: ui.calendar.meetings.taskSource },
} as const;

/** Подпись ссылки в окне создания: «Открыть сообщение в чате», «Открыть встречу». */
export function taskSourceOpenLabel(source: TaskSource): string {
  return CAPTIONS[source.kind].open;
}

/** Строка-связка в описании сохранённой задачи: «Встреча: https://…». */
export function taskSourceLine(source: TaskSource): string {
  return `${CAPTIONS[source.kind].link} ${source.url}`;
}

/**
 * Описание задачи, созданной из источника: шапка «на основе чего» и цитата его текста.
 * Ссылка-связка в поле НЕ кладётся — длинный URL занимал бы весь textarea; она добавляется
 * при отправке (`buildCreateBody`) и живёт в карточке задачи, а в окне показывается
 * компактной строкой. Цитата обрезается с запасом под эту ссылку, чтобы итоговое
 * описание уложилось в лимит.
 */
export function sourceTaskDescription(header: string, text: string, source: TaskSource): string {
  const quote = text.trim()
    ? text
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
        .trimEnd()
    : '';
  if (!quote) return header;
  const available = DESCRIPTION_LIMIT - header.length - taskSourceLine(source).length - 4;
  if (available <= 0) return header;
  const clipped =
    quote.length > available ? `${quote.slice(0, Math.max(0, available - 1)).trimEnd()}…` : quote;
  return `${header}\n\n${clipped}`;
}
