import type { OcrSourceKind } from '@nodus/contracts';

/**
 * Конфигурация фонового конвейера OCR (`file-ocr`, #1246, #1250).
 *
 * Все лимиты и приоритеты очередей BullMQ управляются через `process.env.OCR_*`:
 * письма всегда идут с высшим приоритетом (`priority: 1`), документы БЗ — (`5`),
 * PDF/DOCX чатов — (`8`), хвост многостраничных сканов — (`10`), скриншоты чатов — (`20`),
 * чтобы свежие письма никогда не стояли за архивными PDF и картинками чата.
 */

export type { OcrSourceKind };

export interface FileOcrConfig {
  /** Параллелизм BullMQ-воркера `file-ocr` (по умолчанию 1). */
  concurrency: number;
  /** Макс. число страниц PDF в фоновом конвейере (по умолчанию 100). */
  maxPages: number;
  /** Макс. размер PDF в байтах (по умолчанию 500 МБ под тяжёлые каталоги и чертежи, #1899). */
  maxFileBytes: number;
  /** Макс. размер не-PDF файла (`image`/`docx`) для буферизации в RAM V8 (по умолчанию 120 МБ, защита от OOM, #1899). */
  maxInMemoryFileBytes: number;
  /** Порог размера файла (байт), выше которого PDF стримится через временный файл без загрузки в RAM V8 (по умолчанию 50 МБ, #1899). */
  streamThresholdBytes: number;
  /** Число страниц в одной пачке хвоста многостраничного PDF (по умолчанию 6). */
  chunkSize: number;
  /** Сколько первых страниц скана идут в Fast-Track с высшим приоритетом (по умолчанию 2). */
  fastTrackPages: number;
  /** Включён ли фоновый OCR для вложений чатов (`OCR_CHAT_ENABLED`, по умолчанию `true`). */
  chatEnabled: boolean;
  /** Гибкие приоритеты BullMQ (меньшее число = выше приоритет). */
  priorities: {
    letter: number;
    document: number;
    chatDoc: number;
    tail: number;
    chatImage: number;
  };
}

export const FILE_OCR_CONFIG = Symbol('FILE_OCR_CONFIG');

/** Читает целочисленную переменную окружения с ограничением диапазона. */
function parseIntClamped(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

/** Читает булеву переменную окружения со значением по умолчанию. */
function parseBoolFlag(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

/** Читает параметры конвейера `file-ocr` из окружения с безопасными дефолтами. */
export function getFileOcrConfig(env: NodeJS.ProcessEnv = process.env): FileOcrConfig {
  const maxFileBytes = parseIntClamped(
    env.OCR_MAX_FILE_BYTES,
    500 * 1024 * 1024,
    1_048_576,
    600 * 1024 * 1024,
  );
  const maxInMemoryFileBytes = Math.min(
    maxFileBytes,
    parseIntClamped(
      env.OCR_MAX_IN_MEMORY_FILE_BYTES,
      120 * 1024 * 1024,
      1_048_576,
      150 * 1024 * 1024,
    ),
  );
  return {
    concurrency: parseIntClamped(env.OCR_CONCURRENCY, 1, 1, 4),
    maxPages: parseIntClamped(env.OCR_MAX_PAGES, 100, 1, 500),
    maxFileBytes,
    maxInMemoryFileBytes,
    streamThresholdBytes: Math.min(
      maxInMemoryFileBytes,
      parseIntClamped(
        env.OCR_STREAM_THRESHOLD_BYTES,
        50 * 1024 * 1024,
        1_048_576,
        200 * 1024 * 1024,
      ),
    ),
    chunkSize: parseIntClamped(env.OCR_CHUNK_SIZE, 6, 1, 20),
    fastTrackPages: parseIntClamped(env.OCR_FAST_TRACK_PAGES, 2, 1, 10),
    chatEnabled: parseBoolFlag(env.OCR_CHAT_ENABLED, true),
    priorities: {
      letter: parseIntClamped(env.OCR_PRIORITY_LETTER, 1, 1, 100),
      document: parseIntClamped(env.OCR_PRIORITY_DOCUMENT, 5, 1, 100),
      chatDoc: parseIntClamped(env.OCR_PRIORITY_CHAT_DOC, 8, 1, 100),
      tail: parseIntClamped(env.OCR_PRIORITY_TAIL, 10, 1, 100),
      chatImage: parseIntClamped(env.OCR_PRIORITY_CHAT_IMAGE, 20, 1, 100),
    },
  };
}

/** Вычисляет приоритет BullMQ по типу сущности-источника. */
export function priorityForSource(config: FileOcrConfig, sourceKind: OcrSourceKind): number {
  switch (sourceKind) {
    case 'letter':
      return config.priorities.letter;
    case 'document':
      return config.priorities.document;
    case 'chat_doc':
      return config.priorities.chatDoc;
    case 'chat_image':
      return config.priorities.chatImage;
  }
}
