/**
 * Защита от типичных ошибок локального OCR (#1250):
 * 1. Очистка управляющих символов C0 (включая NUL и маркеры сниппета `\u0001`/`\u0002`);
 * 2. Склейка разорванных переносов строк (`проектирова-\nние` → `проектирование`);
 * 3. Нормализация латинских омоглифов внутри кириллических слов (`Дoгoвop` → `Договор`)
 *    без искажения чистой латиницы, URL, email и инженерных кодов/шифров.
 */

/** Карта латинских букв-двойников (омоглифов), которые OCR часто путает с кириллицей. */
const LATIN_TO_CYRILLIC_HOMOGLYPHS: Readonly<Record<string, string>> = {
  a: 'а',
  c: 'с',
  e: 'е',
  k: 'к',
  o: 'о',
  p: 'р',
  x: 'х',
  y: 'у',
  A: 'А',
  B: 'В',
  C: 'С',
  E: 'Е',
  H: 'Н',
  K: 'К',
  M: 'М',
  O: 'О',
  P: 'Р',
  T: 'Т',
  X: 'Х',
};

/** Проверка принадлежности символа к кириллице (включая белорусские `І`/`і`/`Ў`/`ў`). */
const CYRILLIC_RE = /[А-Яа-яЁёІіЎў]/;
/** Проверка принадлежности символа к базовой латинице. */
const LATIN_RE = /[A-Za-z]/;
/** Проверка наличия URL или адреса электронной почты в пробельном фрагменте. */
const URL_OR_EMAIL_RE = /(?:https?:\/\/|www\.|@)/i;

/** Вырезает C0-управляющие символы (включая NUL `\u0000` и маркеры сниппета `\u0001`/`\u0002`). */
export function stripControlChars(text: string): string {
  // eslint-disable-next-line no-control-regex -- целенаправленная очистка C0 (security #1246, поиск Р8)
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/** Склеивает перенос слова дефисом в конце строки, если продолжение начинается со строчной буквы. */
export function joinHyphenatedLineBreaks(text: string): string {
  return text.replace(/([А-Яа-яЁёІіЎўA-Za-z])-\r?\n([а-яёіўa-z])/g, '$1$2');
}

/** Нормализует смешанное слово с кириллицей и латинскими омоглифами. */
function normalizeMixedWord(word: string): string {
  if (!CYRILLIC_RE.test(word) || !LATIN_RE.test(word)) return word;

  const chars = [...word];
  const allLatinAreHomoglyphs = chars.every(
    (ch) => !LATIN_RE.test(ch) || Object.hasOwn(LATIN_TO_CYRILLIC_HOMOGLYPHS, ch),
  );

  if (allLatinAreHomoglyphs) {
    return chars.map((ch) => LATIN_TO_CYRILLIC_HOMOGLYPHS[ch] ?? ch).join('');
  }

  // Если в слове есть не-омоглифная латиница, меняем только омоглифы, строго окружённые кириллицей.
  return chars
    .map((ch, idx) => {
      const replacement = LATIN_TO_CYRILLIC_HOMOGLYPHS[ch];
      if (!replacement) return ch;
      const prev = chars[idx - 1] ?? '';
      const next = chars[idx + 1] ?? '';
      return CYRILLIC_RE.test(prev) && CYRILLIC_RE.test(next) ? replacement : ch;
    })
    .join('');
}

/** Нормализует омоглифы во всём тексте, не затрагивая URL, email, чистую латиницу и цифровые коды. */
export function normalizeCyrillicHomoglyphs(text: string): string {
  if (!CYRILLIC_RE.test(text) || !LATIN_RE.test(text)) return text;

  return text
    .split(/(\s+)/)
    .map((token) => {
      if (!token || /^\s+$/.test(token) || URL_OR_EMAIL_RE.test(token)) return token;
      // Буквенные слова, не примыкающие к цифрам (защищает инженерные шифры и артикулы).
      return token.replace(/(?<![0-9])[A-Za-zА-Яа-яЁёІіЎў]+(?![0-9])/g, normalizeMixedWord);
    })
    .join('');
}

/**
 * Полный конвейер нормализации текста, полученного от локального OCR (#1250):
 * C0-очистка → склейка переносов строк → замена латинских омоглифов в кириллических словах.
 */
export function normalizeOcrText(text: string): string {
  const cleaned = stripControlChars(text);
  const joined = joinHyphenatedLineBreaks(cleaned);
  return normalizeCyrillicHomoglyphs(joined);
}
