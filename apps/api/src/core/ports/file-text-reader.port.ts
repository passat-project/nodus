/**
 * Read-порт извлечённого текста вложений (#1246, #1251, I3/I6/ADR-0012).
 *
 * Модули-потребители (`correspondence`, `chat`, `kb`, `search`) получают:
 * - короткую выжимку первых страниц (`excerpts`) для `search_documents.body`;
 * - полный список готовых страниц вложения (`readyPages`) для постраничного чанкинга
 *   в единой таблице `search_chunks` (#1251), не читая напрямую таблицы модуля `files`.
 */

export const FILE_TEXT_READER = Symbol('FILE_TEXT_READER');

/** Краткий срез текста вложения для подмешивания в `search_documents.body`. */
export interface FileTextExcerpt {
  fileId: string;
  /** Склеенный текст первых страниц (нативный + OCR), обрезанный до maxChars. */
  excerpt: string;
}

/** Одна готовая страница извлечённого/распознанного текста вложения. */
export interface FileTextReadyPage {
  page: number;
  text: string;
}

/** Метаданные и готовые страницы одного вложения для постраничного чанкинга (#1251). */
export interface FileTextReadyFile {
  fileId: string;
  fileName: string;
  /** pdf | docx | image | other */
  kind: string;
  totalPages: number | null;
  pages: FileTextReadyPage[];
}

/** Read-порт модуля `files` для получения текста вложений батчем без N+1. */
export interface FileTextReader {
  /** Возвращает текстовые выжимки для запрошенных файлов (батчем, без N+1). */
  excerpts(fileIds: readonly string[], maxCharsPerFile?: number): Promise<FileTextExcerpt[]>;

  /**
   * Возвращает все готовые (`ocr_status = 'ready'`) страницы запрошенных файлов
   * с именем файла и его типом (`pdf`/`docx`/`image`) для чанкинга `search_chunks` (#1251).
   */
  readyPages?(fileIds: readonly string[]): Promise<FileTextReadyFile[]>;
}
