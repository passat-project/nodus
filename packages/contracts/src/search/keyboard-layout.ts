/**
 * Общее ядро автопереключения раскладки клавиатуры (`QWERTY ↔ ЙЦУКЕН`, #1807).
 *
 * Чистая грамматика без состояния и I/O — используется синхронно в `@nodus/api`
 * (глобальный поиск и серверные списки модулей) и в `@nodus/web` (клиентские
 * пикеры, фильтры и локальные поиски), чтобы конвертация совпадала байт-в-байт.
 */

/** Направление принудительной конвертации или автоопределение по алфавиту строки. */
export type KeyboardLayoutDirection = 'auto' | 'en-to-ru' | 'ru-to-en';

/** Базовая таблица клавиш `QWERTY → ЙЦУКЕН` (буквы + буквенные клавиши пунктуации). */
const EN_TO_RU_MAP: Readonly<Record<string, string>> = {
  '`': 'ё',
  '~': 'Ё',
  q: 'й',
  w: 'ц',
  e: 'у',
  r: 'к',
  t: 'е',
  y: 'н',
  u: 'г',
  i: 'ш',
  o: 'щ',
  p: 'з',
  '[': 'х',
  ']': 'ъ',
  a: 'ф',
  s: 'ы',
  d: 'в',
  f: 'а',
  g: 'п',
  h: 'р',
  j: 'о',
  k: 'л',
  l: 'д',
  ';': 'ж',
  "'": 'э',
  z: 'я',
  x: 'ч',
  c: 'с',
  v: 'м',
  b: 'и',
  n: 'т',
  m: 'ь',
  ',': 'б',
  '.': 'ю',
  Q: 'Й',
  W: 'Ц',
  E: 'У',
  R: 'К',
  T: 'Е',
  Y: 'Н',
  U: 'Г',
  I: 'Ш',
  O: 'Щ',
  P: 'З',
  '{': 'Х',
  '}': 'Ъ',
  A: 'Ф',
  S: 'Ы',
  D: 'В',
  F: 'А',
  G: 'П',
  H: 'Р',
  J: 'О',
  K: 'Л',
  L: 'Д',
  ':': 'Ж',
  '"': 'Э',
  Z: 'Я',
  X: 'Ч',
  C: 'С',
  V: 'М',
  B: 'И',
  N: 'Т',
  M: 'Ь',
  '<': 'Б',
  '>': 'Ю',
};

/**
 * Таблица клавиш `ЙЦУКЕН → QWERTY`.
 *
 * Заглавные буквы на клавишах пунктуации (`Ё Х Ъ Ж Э Б Ю`) переводятся в базовые
 * знаки (`` ` [ ] ; ' , . ``), а не в Shift-символы (`~ { } : " < >`): при включённом
 * Caps Lock в русской раскладке набор `a.puz` даёт `ФЮЗГЯ`, и для поиска нужен `A.PUZ`.
 */
const RU_TO_EN_MAP: Readonly<Record<string, string>> = {
  ё: '`',
  й: 'q',
  ц: 'w',
  у: 'e',
  к: 'r',
  е: 't',
  н: 'y',
  г: 'u',
  ш: 'i',
  щ: 'o',
  з: 'p',
  х: '[',
  ъ: ']',
  ф: 'a',
  ы: 's',
  в: 'd',
  а: 'f',
  п: 'g',
  р: 'h',
  о: 'j',
  л: 'k',
  д: 'l',
  ж: ';',
  э: "'",
  я: 'z',
  ч: 'x',
  с: 'c',
  м: 'v',
  и: 'b',
  т: 'n',
  ь: 'm',
  б: ',',
  ю: '.',
  Ё: '`',
  Й: 'Q',
  Ц: 'W',
  У: 'E',
  К: 'R',
  Е: 'T',
  Н: 'Y',
  Г: 'U',
  Ш: 'I',
  Щ: 'O',
  З: 'P',
  Х: '[',
  Ъ: ']',
  Ф: 'A',
  Ы: 'S',
  В: 'D',
  А: 'F',
  П: 'G',
  Р: 'H',
  О: 'J',
  Л: 'K',
  Д: 'L',
  Ж: ';',
  Э: "'",
  Я: 'Z',
  Ч: 'X',
  С: 'C',
  М: 'V',
  И: 'B',
  Т: 'N',
  Ь: 'M',
  Б: ',',
  Ю: '.',
};

/** Проверка наличия латинских букв в строке. */
const HAS_LATIN_RE = /[A-Za-z]/;
/** Проверка наличия кириллических букв в строке. */
const HAS_CYRILLIC_RE = /[А-Яа-яЁё]/;
/** Проверка цифры для защиты десятичных разделителей и номеров (`1.2`, `1,5`). */
const DIGIT_RE = /[0-9]/;

/**
 * Определяет, являются ли двойные кавычки в строке парными операторными кавычками
 * точной фразы (например, `"ghbdtn vbh"`): парные кавычки сохраняются как оператор,
 * а одиночная/непарная кавычка в `EN → RU` (например, `"rcgthnbpf`) переводится в `Э`.
 */
function hasBalancedQuotes(input: string): boolean {
  let count = 0;
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === '"') count += 1;
  }
  return count >= 2 && count % 2 === 0;
}

/**
 * Проверяет, стоит ли разделитель (`.` или `,`) строго между двумя цифрами (`1.2`, `12.05.2026`, `1,5`).
 * В таком положении символ — часть числа/даты и не должен превращаться в `ю`/`б`.
 */
function isBetweenDigits(input: string, index: number): boolean {
  const prev = index > 0 ? input[index - 1] : '';
  const next = index + 1 < input.length ? input[index + 1] : '';
  return Boolean(prev && next && DIGIT_RE.test(prev) && DIGIT_RE.test(next));
}

/** Переводит строку строго из `QWERTY` в `ЙЦУКЕН` с сохранением чисел и парных кавычек. */
function convertEnToRu(input: string): string {
  const preserveQuotes = hasBalancedQuotes(input);
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === '"' && preserveQuotes) {
      out += ch;
      continue;
    }
    if ((ch === '.' || ch === ',') && isBetweenDigits(input, i)) {
      out += ch;
      continue;
    }
    out += EN_TO_RU_MAP[ch] ?? ch;
  }
  return out;
}

/** Переводит строку строго из `ЙЦУКЕН` в `QWERTY`. */
function convertRuToEn(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    out += RU_TO_EN_MAP[ch] ?? ch;
  }
  return out;
}

/**
 * Переводит строку смешанного алфавита: меняет раскладку только у самих букв,
 * не трогая нейтральные знаки пунктуации, чтобы не повредить точки/запятые.
 */
function convertMixed(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (HAS_CYRILLIC_RE.test(ch)) {
      out += RU_TO_EN_MAP[ch] ?? ch;
    } else if (HAS_LATIN_RE.test(ch)) {
      out += EN_TO_RU_MAP[ch] ?? ch;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Переключает раскладку клавиатуры `QWERTY ↔ ЙЦУКЕН` для поискового запроса.
 *
 * В режиме `auto`:
 * - если в строке только кириллица → `RU → EN` (`фюзгя` → `a.puz`, `тщв` → `nod`);
 * - если в строке только латиница → `EN → RU` (`ghbdtn` → `привет`, `k.,jdm` → `любовь`, `D[-2026` → `Вх-2026`);
 * - если присутствуют оба алфавита → посимвольный обмен букв без искажения пунктуации;
 * - если букв нет (цифры, даты, знаки) → строка возвращается без изменений.
 */
export function flipKeyboardLayout(
  input: string,
  direction: KeyboardLayoutDirection = 'auto',
): string {
  if (!input) return input;
  if (direction === 'en-to-ru') return convertEnToRu(input);
  if (direction === 'ru-to-en') return convertRuToEn(input);

  const hasLatin = HAS_LATIN_RE.test(input);
  const hasCyrillic = HAS_CYRILLIC_RE.test(input);
  if (hasCyrillic && !hasLatin) return convertRuToEn(input);
  if (hasLatin && !hasCyrillic) return convertEnToRu(input);
  if (hasLatin && hasCyrillic) return convertMixed(input);
  return input;
}

/**
 * Возвращает осмысленный альтернативный запрос в переключённой раскладке,
 * либо `null`, если fallback не имеет смысла (пустая строка, только цифры/даты/знаки,
 * либо результат не отличается от исходного запроса).
 */
export function getLayoutFallbackQuery(query: string): string | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  if (!HAS_LATIN_RE.test(trimmed) && !HAS_CYRILLIC_RE.test(trimmed)) return null;

  const flipped = flipKeyboardLayout(trimmed).trim();
  if (!flipped || flipped.toLowerCase() === trimmed.toLowerCase()) return null;
  return flipped;
}

/**
 * Возвращает варианты поискового запроса: исходный (если не пуст) и,
 * при наличии осмысленной альтернативы, вариант в переключённой раскладке.
 */
export function searchLayoutVariants(query: string): readonly string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const fallback = getLayoutFallbackQuery(trimmed);
  return fallback ? [trimmed, fallback] : [trimmed];
}

/**
 * Проверяет подстрочное совпадение (без учёта регистра) с поддержкой смены раскладки.
 * Используется в одиночных предикатах фильтрации, где нет доступа ко всему списку.
 */
export function matchesWithLayout(text: string, query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return true;
  const hay = text.toLowerCase();
  if (hay.includes(trimmed.toLowerCase())) return true;
  const fallback = getLayoutFallbackQuery(trimmed);
  return fallback !== null && hay.includes(fallback.toLowerCase());
}

/**
 * Фильтрует массив с fallback по раскладке клавиатуры только при пустой выдаче (`0` совпадений).
 *
 * Гарантирует отсутствие ложных срабатываний и лишней работы на обычных успешных запросах:
 * сначала выполняется фильтрация по исходному запросу, и только если она вернула `0` элементов,
 * выполняется повторная фильтрация по переключённой раскладке.
 */
export function filterWithLayoutFallback<T>(
  items: readonly T[],
  query: string,
  matcher: (item: T, normalizedQuery: string) => boolean,
): T[] {
  const trimmed = query.trim();
  if (!trimmed) return [...items];

  const direct = items.filter((item) => matcher(item, trimmed.toLowerCase()));
  if (direct.length > 0) return direct;

  const fallback = getLayoutFallbackQuery(trimmed);
  if (!fallback) return direct;

  const fallbackLower = fallback.toLowerCase();
  return items.filter((item) => matcher(item, fallbackLower));
}

/** Приводит строку к нижнему регистру и уравнивает `ё` → `е` для клиентского поиска (#1939). */
function normalizeSearchText(value: string): string {
  return value.toLowerCase().replaceAll('ё', 'е');
}

/** Удаляет дефисы, слэши, точки, кавычки и прочие разделители из уже нормализованной строки. */
function stripSearchSeparators(normalized: string): string {
  return normalized.replace(/[^\p{L}\p{N}]+/gu, '');
}

interface PreparedSmartQuery {
  readonly normalized: string;
  readonly tokens: readonly { readonly raw: string; readonly compact: string }[];
}

/** Предварительно разбирает запрос один раз до цикла фильтрации, избегая повторных аллокаций (#1939). */
function prepareSmartQuery(query: string): PreparedSmartQuery | null {
  const normalized = normalizeSearchText(query).trim();
  if (!normalized) return null;
  const tokens = normalized
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => ({ raw, compact: stripSearchSeparators(raw) }));
  return { normalized, tokens };
}

/** Сопоставляет `haystack` с уже разобранным запросом `PreparedSmartQuery`. */
function matchesPreparedSmartQuery(haystack: string, prepared: PreparedSmartQuery): boolean {
  const normalizedHaystack = normalizeSearchText(haystack);
  if (normalizedHaystack.includes(prepared.normalized)) return true;

  // Если в запросе есть хоть одна буква/цифра, одиночные токены-разделители вроде «—» пропускаем,
  // чтобы копирование «08-25 — Название» находило проект; чисто пунктуационный запрос («---») даёт false.
  const hasAlnumToken = prepared.tokens.some((t) => t.compact.length > 0);
  if (!hasAlnumToken) return false;

  let compactedHaystack: string | null = null;
  for (const { raw, compact } of prepared.tokens) {
    if (!compact) continue;
    if (normalizedHaystack.includes(raw)) continue;
    if (compactedHaystack === null) {
      compactedHaystack = stripSearchSeparators(normalizedHaystack);
    }
    if (!compactedHaystack.includes(compact)) return false;
  }

  return true;
}

/**
 * Умное сопоставление текста со строкой поиска в пикерах и выпадающих списках (#1939):
 * - не чувствительно к регистру и `ё/е`;
 * - поддерживает многословный поиск (токены через пробел в любом порядке: `5023 западный`);
 * - игнорирует дефисы/слэши/точки/кавычки в шифрах (`5023` находит `50-23`, `50/23`, `50.23`),
 *   а также одиночные разделители вроде `—` при копировании названия с шифром.
 * Для автосмены раскладки используйте `filterSmartSearch`.
 */
export function matchesSmartSearch(haystack: string, query: string): boolean {
  const prepared = prepareSmartQuery(query);
  if (!prepared) return true;
  return matchesPreparedSmartQuery(haystack, prepared);
}

/**
 * Фильтрует массив умным поиском (`matchesSmartSearch`) с fallback по раскладке клавиатуры:
 * находит проекты/сущности без дефисов (`5023` → `50-23`), по нескольким словам в любом порядке
 * (`3923 14` → `39-23 ... 14 квартал`) и при забытой раскладке (`ctdthy` → `Северный`).
 */
export function filterSmartSearch<T>(
  items: readonly T[],
  query: string,
  getText: (item: T) => string,
): T[] {
  const trimmed = query.trim();
  if (!trimmed) return [...items];

  const directPrepared = prepareSmartQuery(trimmed);
  if (!directPrepared) return [...items];

  const direct = items.filter((item) => matchesPreparedSmartQuery(getText(item), directPrepared));
  if (direct.length > 0) return direct;

  const fallback = getLayoutFallbackQuery(trimmed);
  if (!fallback) return direct;

  const fallbackPrepared = prepareSmartQuery(fallback);
  if (!fallbackPrepared) return direct;

  return items.filter((item) => matchesPreparedSmartQuery(getText(item), fallbackPrepared));
}
