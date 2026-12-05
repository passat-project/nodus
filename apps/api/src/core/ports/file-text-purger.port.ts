/**
 * Write-порт очистки извлечённого текста вложений (#1250, ADR-0050, I3/I6).
 *
 * Позволяет модулям-владельцам контекстов (например, `chat` при переводе письма
 * в режим «Конфиденциально») синхронно удалить `file_text_pages` и
 * `file_text_extracts` для своих вложений без прямого доступа к таблицам `files`.
 */

export const FILE_TEXT_PURGER = Symbol('FILE_TEXT_PURGER');

/** Порт удаления кэша и постраничного OCR-индекса вложений по списку `fileId`. */
export interface FileTextPurger {
  /** Удаляет все строки `file_text_pages` и `file_text_extracts` для указанных файлов. */
  purgeByFileIds(fileIds: readonly string[]): Promise<number>;
}
