import sharp from 'sharp';

import { normalizeOcrText } from '../text/file-text.normalize.js';
import type { UpsertFileTextPageInput } from '../text/file-text-pages.repository.js';

/**
 * Двухступенчатая фильтрация картинок и скриншотов из чатов (#1250):
 * - Ступень 1 (`prefilterChatImage`): отсекает до OCR стикеры/GIF/анимации, мелкие
 *   изображения (`< 320px` по меньшей стороне или `< 15 КБ`) и экстремальные полоски (`> 8:1`);
 * - Ступень 2 (`evaluateChatImageQuality`): проверяет качество распознанного текста
 *   (`≥ 25` alnum, `≥ 3` слов ≥ 3 букв, `confidence ≥ 0.68`, доля alnum `≥ 55%`) с ослабленным
 *   порогом для строительных штампов, шифров и нормативов (`≥ 12` alnum, `≥ 1` слова).
 */

/** Порог минимального размера растрового файла чата (15 КБ). */
export const CHAT_IMAGE_MIN_BYTES = 15 * 1024;
/** Порог минимальной стороны растра чата в пикселях (отсекает иконки/аватарки). */
export const CHAT_IMAGE_MIN_SIDE_PX = 320;
/** Максимально допустимое соотношение сторон (отсекает декоративные полосы/баннеры). */
export const CHAT_IMAGE_MAX_ASPECT_RATIO = 8;
/** Потолок пикселей при чтении метаданных sharp (согласован с `infra/ocr`). */
const SHARP_METADATA_MAX_PIXELS = 45_000_000;

/** Пороги структурного Quality Gate после OCR для `chat_image`. */
const QUALITY_MIN_ALNUM = 25;
const QUALITY_MIN_WORDS3 = 3;
const QUALITY_STAMP_MIN_ALNUM = 12;
const QUALITY_STAMP_MIN_WORDS2 = 1;
const QUALITY_MIN_CONFIDENCE = 0.68;
const QUALITY_MIN_ALNUM_RATIO = 0.55;

/** Паттерн строительных штампов, шифров, нормативов и реквизитов (особый порог).
 *  Для разделителей используется линейный `\d{2}[-/.]\d{2}` вместо `\d{2,}[-/.]\d{2,}`
 *  (математически эквивалентно для `.test()`, но исключает квадратичный ReDoS на длинных числах). */
const ENGINEERING_STAMP_RE =
  /(?:№|(?<![А-Яа-яЁёІіЎўA-Za-z])(?:ГОСТ|ТКП|УНП|шифр)(?![А-Яа-яЁёІіЎўA-Za-z])|(?<![А-Яа-яЁёІіЎўA-Za-z])СН\s|\d{2}[-/.]\d{2})/i;

/** Итог Ступени 1 (префильтр метаданных растра до OCR). */
export interface ChatImagePrefilterResult {
  pass: boolean;
  reason:
    | 'ok'
    | 'gif_or_animation'
    | 'too_small_bytes'
    | 'too_small_dimensions'
    | 'extreme_aspect'
    | 'invalid_image';
}

/** Итог Ступени 2 (структурный Quality Gate распознанного текста). */
export interface ChatImageQualityResult {
  pass: boolean;
  reason:
    | 'ok'
    | 'ok_engineering_stamp'
    | 'low_confidence'
    | 'low_alnum_ratio'
    | 'too_short'
    | 'too_few_words';
  alnumCount: number;
  wordCount: number;
  alnumRatio: number;
  isEngineeringStamp: boolean;
}

/**
 * Ступень 1: быстрый префильтр картинки из чата ДО отправки в `nodus_ocr`.
 * Читает заголовки файла через `sharp().metadata()` без полного декодирования пикселей.
 */
export async function prefilterChatImage(
  buffer: Buffer,
  fileName: string,
  mime: string,
  sizeBytes: number = buffer.length,
): Promise<ChatImagePrefilterResult> {
  const lowerMime = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  const lowerName = fileName.toLowerCase();
  if (lowerMime === 'image/gif' || lowerName.endsWith('.gif')) {
    return { pass: false, reason: 'gif_or_animation' };
  }
  if (sizeBytes < CHAT_IMAGE_MIN_BYTES) {
    return { pass: false, reason: 'too_small_bytes' };
  }

  let width: number | undefined;
  let height: number | undefined;
  let format: string | undefined;
  let pages: number | undefined;
  try {
    const meta = await sharp(buffer, { limitInputPixels: SHARP_METADATA_MAX_PIXELS }).metadata();
    width = meta.width;
    height = meta.height;
    format = meta.format;
    pages = meta.pages;
  } catch {
    return { pass: false, reason: 'invalid_image' };
  }

  if (format === 'gif' || (typeof pages === 'number' && pages > 1 && format === 'webp')) {
    return { pass: false, reason: 'gif_or_animation' };
  }
  if (!width || !height || width <= 0 || height <= 0) {
    return { pass: false, reason: 'invalid_image' };
  }
  const minSide = Math.min(width, height);
  const maxSide = Math.max(width, height);
  if (minSide < CHAT_IMAGE_MIN_SIDE_PX) {
    return { pass: false, reason: 'too_small_dimensions' };
  }
  if (maxSide / minSide > CHAT_IMAGE_MAX_ASPECT_RATIO) {
    return { pass: false, reason: 'extreme_aspect' };
  }
  return { pass: true, reason: 'ok' };
}

/**
 * Ступень 2: структурный Quality Gate распознанного текста картинки чата (`sourceKind === 'chat_image'`).
 * Отсекает случайный шум OCR на текстурах/фото стройки и сохраняет скриншоты документов и штампов.
 */
export function evaluateChatImageQuality(
  rawText: string,
  confidence: number | null,
): ChatImageQualityResult {
  const text = normalizeOcrText(rawText).trim();
  const nonSpaceCount = text.replace(/\s+/g, '').length;
  const alnumMatches = text.match(/[А-Яа-яЁёІіЎўA-Za-z0-9]/g) ?? [];
  const alnumCount = alnumMatches.length;
  const alnumRatio = nonSpaceCount > 0 ? alnumCount / nonSpaceCount : 0;
  const words3Count = (text.match(/[А-Яа-яЁёІіЎўA-Za-z]{3,}/g) ?? []).length;
  const words2Count = (text.match(/[А-Яа-яЁёІіЎўA-Za-z]{2,}/g) ?? []).length;
  const isEngineeringStamp = ENGINEERING_STAMP_RE.test(text);

  const conf = typeof confidence === 'number' && Number.isFinite(confidence) ? confidence : 0;
  if (conf < QUALITY_MIN_CONFIDENCE) {
    return {
      pass: false,
      reason: 'low_confidence',
      alnumCount,
      wordCount: words3Count,
      alnumRatio,
      isEngineeringStamp,
    };
  }
  if (alnumRatio < QUALITY_MIN_ALNUM_RATIO) {
    return {
      pass: false,
      reason: 'low_alnum_ratio',
      alnumCount,
      wordCount: words3Count,
      alnumRatio,
      isEngineeringStamp,
    };
  }

  if (isEngineeringStamp) {
    if (alnumCount < QUALITY_STAMP_MIN_ALNUM) {
      return {
        pass: false,
        reason: 'too_short',
        alnumCount,
        wordCount: words2Count,
        alnumRatio,
        isEngineeringStamp,
      };
    }
    if (words2Count < QUALITY_STAMP_MIN_WORDS2) {
      return {
        pass: false,
        reason: 'too_few_words',
        alnumCount,
        wordCount: words2Count,
        alnumRatio,
        isEngineeringStamp,
      };
    }
    return {
      pass: true,
      reason: 'ok_engineering_stamp',
      alnumCount,
      wordCount: words2Count,
      alnumRatio,
      isEngineeringStamp,
    };
  }

  if (alnumCount < QUALITY_MIN_ALNUM) {
    return {
      pass: false,
      reason: 'too_short',
      alnumCount,
      wordCount: words3Count,
      alnumRatio,
      isEngineeringStamp,
    };
  }
  if (words3Count < QUALITY_MIN_WORDS3) {
    return {
      pass: false,
      reason: 'too_few_words',
      alnumCount,
      wordCount: words3Count,
      alnumRatio,
      isEngineeringStamp,
    };
  }
  return {
    pass: true,
    reason: 'ok',
    alnumCount,
    wordCount: words3Count,
    alnumRatio,
    isEngineeringStamp,
  };
}

/** Применяет Ступень 2 (Quality Gate) к распознанным страницам `chat_image`: брак → `skipped` и `text: ''`. */
export function applyChatImageQualityGate(
  pages: readonly UpsertFileTextPageInput[],
): UpsertFileTextPageInput[] {
  return pages.map((page) => {
    if (page.ocrStatus !== 'ready') return page;
    const verdict = evaluateChatImageQuality(page.text, page.confidence);
    if (verdict.pass) return page;
    return {
      page: page.page,
      text: '',
      source: 'ocr',
      confidence: null,
      ocrStatus: 'skipped',
    };
  });
}
