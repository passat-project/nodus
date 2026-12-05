/**
 * Read-порт извлечённого текста вложений (#1246, I3/I6/ADR-0012).
 *
 * Модули-потребители (например `correspondence` в `LetterSearchSourceProvider`)
 * получают короткую выжимку текста первых страниц вложений через этот порт,
 * не импортируя напрямую таблицы и репозиторий модуля `files`.
 */

export const FILE_TEXT_READER = Symbol('FILE_TEXT_READER');

/** Краткий срез текста вложения для подмешивания в `search_documents.body`. */
export interface FileTextExcerpt {
  fileId: string;
  /** Склеенный текст первых страниц (нативный + OCR), обрезанный до maxChars. */
  excerpt: string;
}

/** Read-порт модуля `files` для получения превью извлечённого текста по списку fileId. */
export interface FileTextReader {
  /** Возвращает текстовые выжимки для запрошенных файлов (батчем, без N+1). */
  excerpts(fileIds: readonly string[], maxCharsPerFile?: number): Promise<FileTextExcerpt[]>;
}
