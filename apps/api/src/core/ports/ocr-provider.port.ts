/**
 * Порт локального провайдера распознавания текста (OCR, #1246, I10/I13).
 *
 * Реализация (`HttpRapidOcrProvider` поверх локального `nodus_ocr` или
 * `NoopOcrProvider` при `OCR_ENABLED=false`) подставляется через `OcrModule`.
 * Смена движка (например на GPU/VLM-сервис при апгрейде видеокарты) не затрагивает
 * очередь `file-ocr`, хранение `file_text_pages`, поиск и инструменты ИИ-агента.
 */

export const OCR_PROVIDER = Symbol('OCR_PROVIDER');

/** Вход для распознавания растрового изображения (включая многостраничный TIFF/HEIC). */
export interface OcrImageInput {
  /** Сырые байты файла в памяти (без временных файлов на диске). */
  buffer: Buffer;
  /** Имя файла с расширением для multipart/form-data. */
  filename: string;
  /** MIME-тип изображения. */
  mime: string;
  /** Сигнал отмены (например при обрыве HTTP-запроса клиента или коротком таймауте). */
  signal?: AbortSignal;
  /** Быстрый det-only префильтр на стороне `nodus_ocr` для картинок чатов (#1250). */
  prefilter?: boolean;
}

/** Вход для распознавания выбранных страниц PDF-документа (`buffer` или потоковый `filePath`, #1899). */
export interface OcrPdfPagesInput {
  /** Сырые байты PDF-файла (для обычных файлов ≤ 50 МБ). */
  buffer?: Buffer;
  /** Путь к локальному временному файлу на диске (для тяжёлых PDF > 50 МБ без нагрузки на RAM). */
  filePath?: string;
  /** Имя файла. */
  filename: string;
  /** Номера страниц (1-based) для рендера и OCR в текущей пачке. */
  pages: readonly number[];
  /** Опциональное переопределение DPI рендера. */
  dpi?: number;
  /** Сигнал отмены запроса. */
  signal?: AbortSignal;
}

/** Вход для быстрого подсчёта числа страниц PDF на стороне OCR-сервиса (`pypdfium2`). */
export interface OcrPdfInfoInput {
  /** Сырые байты PDF-файла. */
  buffer?: Buffer;
  /** Путь к временному файлу на диске для потоковой отправки без загрузки в RAM (#1899). */
  filePath?: string;
  /** Имя файла для multipart/form-data. */
  fileName: string;
  /** Сигнал отмены запроса. */
  signal?: AbortSignal;
}

/** Вход для потокового извлечения нативного текстового слоя PDF через `pypdfium2` (#1899). */
export interface OcrPdfNativeTextInput {
  /** Сырые байты PDF-файла. */
  buffer?: Buffer;
  /** Путь к временному файлу на диске. */
  filePath?: string;
  /** Имя файла для multipart/form-data. */
  fileName: string;
  /** Максимум страниц для извлечения нативного текста. */
  maxPages?: number;
  /** Сигнал отмены запроса. */
  signal?: AbortSignal;
}

/** Результат нативного извлечения текста PDF через `/v1/ocr/pdf-text` (#1899). */
export interface OcrPdfNativeTextResult {
  /** Общее число страниц в PDF. */
  totalPages: number;
  /** Извлечённый нативный текст по страницам (1-based). */
  pages: { page: number; text: string }[];
  /** Время разбора на стороне OCR-сервиса (мс). */
  elapsedMs: number;
}

/** Результат OCR одной страницы. */
export interface OcrRecognizedPage {
  /** Номер страницы (1-based). */
  page: number;
  /** Распознанный текст страницы. */
  text: string;
  /** Средняя уверенность распознавания (0..1). */
  confidence: number;
  /** Применённый автоповорот в градусах (0 | 90 | 180 | 270). */
  rotation: number;
  /** Причина сбоя на конкретной странице, если её не удалось распознать. */
  error?: string | null;
  /** Страница отсечена быстрым префильтром (недостаточно текстовых боксов, #1250). */
  skipped?: boolean;
}

/** Итог одного вызова OCR-сервиса. */
export interface OcrResult {
  /** Общее число страниц в документе/изображении. */
  totalPages: number;
  /** Распознанные страницы в пачке. */
  pages: OcrRecognizedPage[];
  /** Время обработки на стороне OCR-сервиса (мс). */
  elapsedMs: number;
  /** true, если все страницы изображения отсечены префильтром без запуска `rec` (#1250). */
  skipped?: boolean;
}

/** Абстракция локального OCR-движка (I13). */
export interface OcrProvider {
  /** Возвращает `true`, если локальный OCR включён и готов принимать запросы. */
  isAvailable(): boolean;
  /** Распознаёт растровое изображение (JPG/PNG/WEBP/BMP/TIFF/HEIC). */
  recognizeImage(input: OcrImageInput): Promise<OcrResult>;
  /** Распознаёт указанные страницы PDF-документа. */
  recognizePdfPages(input: OcrPdfPagesInput): Promise<OcrResult>;
  /** Быстро определяет общее число страниц PDF через `pypdfium2` (fallback при сбое/таймауте PDF.js). */
  inspectPdfPages?(input: OcrPdfInfoInput): Promise<number>;
  /** Постранично извлекает нативный текстовый слой PDF через `pypdfium2` прямо с диска (#1899). */
  extractPdfText?(input: OcrPdfNativeTextInput): Promise<OcrPdfNativeTextResult>;
}
