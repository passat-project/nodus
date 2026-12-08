import { errorMessages, ErrorCode, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError } from '../api-client.js';
import { isNumberConfirmCancelled, numberingErrorText } from '../custom-fields/number-confirm.js';

/**
 * Форматирует ошибки создания состава папок и лимитов структуры (#468 п.7):
 * подставляет точные числа лимита (`current`, `requested`, `limit`) и имя
 * проблемной папки (`details.folderName`), чтобы сотрудник видел причину отката.
 */
export function compositionErrorText(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const c = ui.projectScheme.forms.composition;
  const details = error.details;
  if (error.code === ErrorCode.PROJECT_NODE_LIMIT_REACHED && details) {
    const kind = details.kind;
    const limit = typeof details.limit === 'number' ? String(details.limit) : null;
    const current = typeof details.current === 'number' ? String(details.current) : null;
    const requested = typeof details.requested === 'number' ? String(details.requested) : null;
    let text: string | null = null;
    if (kind === 'nodes_per_project' && current && requested && limit) {
      text = c.errorLimitTotal
        .replace('{current}', current)
        .replace('{requested}', requested)
        .replace('{limit}', limit);
    } else if (kind === 'children_per_parent' && current && limit) {
      text = c.errorLimitChildren.replace('{current}', current).replace('{limit}', limit);
    } else if (kind === 'depth' && current && limit) {
      text = c.errorLimitDepth.replace('{current}', current).replace('{limit}', limit);
    }
    if (text) {
      const folderName = typeof details.folderName === 'string' ? details.folderName : null;
      return folderName
        ? c.errorFolderPrefix.replace('{name}', folderName).replace('{message}', text)
        : text;
    }
  }
  const folderName = typeof details?.folderName === 'string' ? details.folderName : null;
  if (folderName) {
    const base = errorMessages[error.code as ErrorCode] ?? ui.common.sendError;
    return c.errorFolderPrefix.replace('{name}', folderName).replace('{message}', base);
  }
  return null;
}

/** Тост ошибки мутации: русская строка по коду ошибки из словаря (I15:
 * `message` в ответе — английский технический, пользователю — строка по
 * `code`), фолбэк — общая строка «не удалось». Отказ выдачи номера (#630)
 * — с причиной («не лежит в папке вида «Комплект»»); «Вернуться и
 * заполнить» в окне пустого поля номера — без тоста. */
export function toastApiError(error: unknown): void {
  if (isNumberConfirmCancelled(error)) return;
  const code = error instanceof ApiError ? error.code : undefined;
  const message =
    numberingErrorText(error) ??
    compositionErrorText(error) ??
    (code ? errorMessages[code as ErrorCode] : undefined);
  toast.error(message ?? ui.common.sendError);
}
