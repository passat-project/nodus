import type { FileTextKind } from '@nodus/contracts';

/**
 * Умный гибридный triage страниц PDF и определение форматов для локального OCR (#1246).
 *
 * Построен на анализе реальных писем и чертежей проектной компании, где текстовый
 * слой PDF бывает испорчен тремя способами:
 * 1. Пустой или почти пустой слой (< 30 осмысленных букв/цифр — скан со штампом/номером);
 * 2. Сломанный ToUnicode / CID CMap (шрифты AutoCAD SHX и белорусских бланков дают
 *    символы Latin Extended-B / IPA `ȺȾɄɊɕɌȺȿ`, `ǸǷǯǩǹǷǻ`, PUA или `\uFFFD`);
 * 3. Бракованный встроенный English-OCR офисного сканера поверх русского документа
 *    (`AOf OBOP IIOCT,43KU`, `O6i{a{ c.?or4Mocr6`, `HoMep fioroaopa`).
 *
 * Все три класса отправляются в `nodus_ocr`; чистые цифровые русские/белорусские/
 * английские страницы и таблицы/ГОСТ-шифры проходят как `digital` без затрат OCR.
 */

export type PageTriageReason = 'digital' | 'empty' | 'too_short' | 'broken_cmap' | 'garbled_ocr';

export interface PageTriageResult {
  /** Нужен ли локальный OCR для этой страницы. */
  needsOcr: boolean;
  /** Причина решения (для метрик и отладки, без текста документа). */
  reason: PageTriageReason;
  /** Количество осмысленных букв и цифр (кириллица, базовая латиница, 0-9). */
  alnumCount: number;
}

/** Минимальное число осмысленных букв/цифр, чтобы считать страницу цифровой. */
const MIN_DIGITAL_ALNUM = 30;
/** Порог доли экзотических/битых символов CMap (8%). */
const MAX_BROKEN_CMAP_RATIO = 0.08;
/** Порог доли «мусорных» токенов при псевдолатинском OCR сканера (32%). */
const MAX_GARBLED_TOKEN_RATIO = 0.32;

const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
]);

const IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/bmp',
  'image/x-ms-bmp',
  'image/tiff',
  'image/heic',
  'image/heif',
]);

/** Определяет вид файла для фонового OCR и текстового слоя (`pdf` | `docx` | `image` | `null`). */
export function detectOcrFileKind(name: string, mime: string): FileTextKind | null {
  const lowerName = name.toLowerCase();
  const lowerMime = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) return 'pdf';
  if (
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerName.endsWith('.docx')
  ) {
    return 'docx';
  }
  if (IMAGE_MIMES.has(lowerMime)) return 'image';
  const dot = lowerName.lastIndexOf('.');
  if (dot >= 0 && IMAGE_EXTENSIONS.has(lowerName.slice(dot))) return 'image';
  return null;
}

/** Проверяет magic-байты поддерживаемых растровых изображений (защита от переименования). */
export function magicMatchesImage(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return true;
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return true;
  }
  // BMP: BM
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) return true;
  // TIFF: II*\0 (little-endian) или MM\0* (big-endian)
  if (
    (buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2a && buffer[3] === 0x00) ||
    (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0x00 && buffer[3] === 0x2a)
  ) {
    return true;
  }
  // HEIC / HEIF (ISO BMFF): ....ftyp(heic|heix|hevc|hevx|mif1|msf1)
  if (buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('latin1').toLowerCase();
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return true;
  }
  return false;
}

/** Проверяет, является ли код символа кириллицей (включая белорусские `І`/`і`/`Ў`/`ў`). */
function isCyrillic(code: number): boolean {
  return (
    (code >= 0x0410 && code <= 0x044f) ||
    code === 0x0401 ||
    code === 0x0451 ||
    code === 0x0406 ||
    code === 0x0456 ||
    code === 0x040e ||
    code === 0x045e ||
    code === 0x0404 ||
    code === 0x0454 ||
    code === 0x0407 ||
    code === 0x0457
  );
}

/** Базовая ASCII-латиница. */
function isBasicLatin(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

/** Арабская цифра 0-9. */
function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

/** Символ, характерный для сломанного CMap / AutoCAD SHX / PUA / управляющих кодов. */
function isBrokenCmapCode(code: number): boolean {
  if (code === 0xfffd) return true;
  // Управляющие символы C0/C1 кроме \t \n \r
  if (
    (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
    (code >= 0x7f && code <= 0x9f)
  ) {
    return true;
  }
  // Private Use Area (часто используется сломанными PDF-шрифтами)
  if (code >= 0xe000 && code <= 0xf8ff) return true;
  // Latin Extended-A/B и IPA Extensions (именно туда уезжает кириллица при сдвинутом CMap)
  if (code >= 0x0100 && code <= 0x02af) return true;
  // Редкая диакритика Latin-1 Supplement (кроме стандартных знаков `«»°±²³µ·№§×÷`)
  if (code >= 0x00c0 && code <= 0x00ff && code !== 0x00d7 && code !== 0x00f7) return true;
  return false;
}

/** Проверяет, похож ли токен на артефакт бракованного English-OCR поверх кириллицы. */
function isGarbledOcrToken(token: string): boolean {
  // Обрезаем внешнюю нормальную пунктуацию по краям токена.
  const core = token.replace(/^[([«"„']+|[.,;:!?)»"“']+$/g, '');
  if (core.length < 3) return false;
  // Чистые числа, даты, ГОСТ-шифры и обычные номера документов не считаем мусором.
  if (/^[0-9.,/№#-]+$/.test(core)) return false;
  if (/^[A-ZА-ЯЁІЎ]{1,5}[-./][0-9A-ZА-ЯЁІЎ-]+$/.test(core)) return false;
  // Email / URL — легальный текст.
  if (core.includes('@') || /^https?:\/\//i.test(core)) return false;

  // Внутренняя мусорная пунктуация посреди слова (`c.?or4Mocr6`, `O6i{a{`, `r{&cJlo`).
  if (/[{}*~|^$&?#]/.test(core)) return true;
  if (/[A-Za-z][.,'":;!?{}()[\]<>][A-Za-z]/.test(core)) return true;

  // Перемешивание букв и цифр внутри «обычного» слова (`O6crasre`, `rpn6lrrax`, `IIOCT,43KU`).
  const hasLower = /[a-z]/.test(core);
  const hasUpper = /[A-Z]/.test(core);
  const hasDigit = /[0-9]/.test(core);
  if (hasDigit && hasLower && core.length >= 4 && !/^\d+[a-z]{1,2}$/.test(core)) return true;

  // Странный смешанный регистр внутри слова (`HoMep`, `AoroBopa`, `IIOCT`, `cocrff`).
  if (hasLower && hasUpper) {
    // Разрешаем обычное Capitalized (`Word`) и нормальный CamelCase из 1 перехода (`iPhone`, `AutoCAD`).
    const upperAfterFirst = (core.slice(1).match(/[A-Z]/g) ?? []).length;
    const transitions = (core.match(/[a-z][A-Z]|[A-Z][a-z]/g) ?? []).length;
    if (upperAfterFirst >= 2 || transitions >= 3) return true;
    // Заглавная в конце строчного слова (`c.rryxae`, `rpn6lrraX`) или 2+ заглавных в начале + строчные (`AOf`, `DOgovor`).
    if (/^[A-Z]{2,}[a-z]/.test(core) && core.length <= 6) return true;
    if (/[a-z][A-Z]$/.test(core)) return true;
  }

  // Длинные слова без гласных или с 5+ латинскими согласными подряд (`cocrff`, `llrofi`, `rpn6lrrax`).
  if (/^[A-Za-z]{4,}$/.test(core)) {
    if (!/[aeiouyAEIOUY]/.test(core)) return true;
    if (/[bcdfghjklmnpqrstvwxzBCDFGHJKLMNPQRSTVWXZ]{5,}/.test(core)) return true;
  }

  return false;
}

/**
 * Оценивает качество нативного текстового слоя одной страницы PDF и решает,
 * нужно ли отправлять страницу в локальный OCR (`needsOcr`).
 */
export function triagePageText(rawText: string): PageTriageResult {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return { needsOcr: true, reason: 'empty', alnumCount: 0 };
  }

  let nonSpace = 0;
  let cyrillic = 0;
  let latin = 0;
  let digits = 0;
  let brokenCmap = 0;
  let weirdPunct = 0;

  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09) continue;
    nonSpace += 1;
    if (isCyrillic(code)) {
      cyrillic += 1;
    } else if (isBasicLatin(code)) {
      latin += 1;
    } else if (isDigit(code)) {
      digits += 1;
    } else if (isBrokenCmapCode(code)) {
      brokenCmap += 1;
    } else if ('{}*~|^$&#'.includes(trimmed[i] ?? '')) {
      weirdPunct += 1;
    }
  }

  const alnumCount = cyrillic + latin + digits;

  // Сначала проверяем сломанный CMap (даже если символов мало или много).
  if (nonSpace > 0 && brokenCmap / nonSpace > MAX_BROKEN_CMAP_RATIO) {
    return { needsOcr: true, reason: 'broken_cmap', alnumCount };
  }

  // Пустая или почти пустая страница (штамп/номер поверх скана).
  if (alnumCount < MIN_DIGITAL_ALNUM) {
    return { needsOcr: true, reason: 'too_short', alnumCount };
  }

  // Проверка бракованного English-OCR поверх русского документа:
  // срабатывает, когда кириллицы почти нет, а латиницы много.
  const totalLetters = cyrillic + latin;
  if (latin >= 25 && totalLetters > 0 && cyrillic / totalLetters < 0.15) {
    if (nonSpace > 0 && weirdPunct / nonSpace > 0.025) {
      return { needsOcr: true, reason: 'garbled_ocr', alnumCount };
    }
    const tokens = trimmed.split(/\s+/).filter((t) => t.length >= 3);
    if (tokens.length >= 6) {
      let garbled = 0;
      for (const token of tokens) {
        if (isGarbledOcrToken(token)) garbled += 1;
      }
      if (garbled / tokens.length >= MAX_GARBLED_TOKEN_RATIO) {
        return { needsOcr: true, reason: 'garbled_ocr', alnumCount };
      }
    }
  }

  return { needsOcr: false, reason: 'digital', alnumCount };
}
