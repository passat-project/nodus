/**
 * Разбор составных ASCII-токенов с точкой и `@` для префиксного поиска PostgreSQL FTS (#1801).
 *
 * В конфигурации `russian` парсер PostgreSQL индексирует логины (`a.puzikov`), email
 * (`a.puzikov@passatproekt.by`), домены (`nodus.by`), версии (`1.2.3`) и имена файлов
 * (`file_name.pdf`) как неделимые лексемы в нижнем регистре, а кириллицу с точкой
 * (`И.Иванов`, `г.Минск`) — как раздельные слова со стеммингом.
 *
 * Поэтому префиксный запрос раскладывается на два безопасных канала:
 * - `words` → `to_tsquery('russian', ...)` (обычные слова со стеммингом `russian`);
 * - `literals` → `CAST(... AS tsquery)` с литералами в кавычках `'...':*` (составные ASCII-токены
 *   с `.`/`@`, которые `to_tsquery('russian', ...)` иначе разрывал бы по `@`, `_` и 1-буквенному TLD).
 */

/** Разложенный префиксный `tsquery`: обычные слова для `to_tsquery` и составные литералы для `::tsquery`. */
export interface PrefixTsQueryParts {
  words: string | null;
  literals: string | null;
}

/** Распознанный токен поискового запроса для сборки префиксного `tsquery`. */
interface ParsedPrefixToken {
  kind: 'word' | 'compound';
  value: string;
  /** Число буквенно-цифровых символов (без `.`/`@`/`-`/`_`) для порога `minPrefixLength` (#1774). */
  significantLength: number;
}

/** Максимум токенов в префиксном `tsquery` (защита от перегрузки GIN-планов, #1774). */
const MAX_PREFIX_TOKENS = 4;
/** Максимум суффиксных ключевых слов, добавляемых из составных токенов на один документ (#1801). */
const MAX_DOT_KEYWORDS = 16;
/** Максимальная суммарная длина суффиксных ключевых слов на один документ (#1801). */
const MAX_DOT_KEYWORDS_CHARS = 200;

/** Типовые TLD и файловые расширения, которые не несёт смысла дублировать в `keywords` (#1801). */
const IGNORED_DOT_SUFFIX_LABELS: ReadonlySet<string> = new Set([
  'com',
  'org',
  'net',
  'gov',
  'edu',
  'int',
  'mil',
  'biz',
  'info',
  'name',
  'pro',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'rtf',
  'txt',
  'csv',
  'xml',
  'json',
  'yaml',
  'yml',
  'html',
  'htm',
  'css',
  'jsx',
  'tsx',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'bmp',
  'webp',
  'svg',
  'ico',
  'tif',
  'tiff',
  'heic',
  'zip',
  'rar',
  'tar',
  'gz',
  'dwg',
  'dxf',
  'rvt',
  'ifc',
  'mp3',
  'mp4',
  'ogg',
  'wav',
  'webm',
  'avi',
  'mov',
  'mkv',
  'exe',
  'msi',
  'dmg',
  'deb',
  'rpm',
  'apk',
  'sql',
  'log',
  'bak',
  'tmp',
]);

/** Строгий whitelist символов литерала для `CAST(... AS tsquery)`: исключает `'`, `\`, операторы и пробелы. */
const SAFE_COMPOUND_LITERAL_RE = /^[a-z0-9.@_-]+$/;
/** Недопустимые пары подряд идущих разделителей в составном токене (мусорная пунктуация). */
const INVALID_SEPARATOR_PAIR_RE = /(?:\.\.|@@|\.@|@\.|--|\.-|-\.|-@|@-|_@|@_|\._|_\.)/;
/** Валидный локальный сегмент email (до `@`). */
const EMAIL_LOCAL_RE = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;
/** Валидный доменный префикс email (после `@`). */
const EMAIL_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
/** Валидная не-последняя метка dot-токена (`host`/`file`/`version`). */
const DOT_PREFIX_LABEL_RE = /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/;
/** Валидная последняя метка dot-токена (без `-`/`_`, чтобы `1.03.01-2019` и `foo.bar-baz` делились по `-`). */
const DOT_LAST_LABEL_RE = /^[a-z0-9]+$/;

/** Подсчитывает количество ASCII букв и цифр в строке (без разделителей `.`/`@`/`-`/`_`). */
function countAsciiAlnum(value: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a)
    ) {
      count += 1;
    }
  }
  return count;
}

/**
 * Проверяет и нормализует одиночный кусок текста как составной ASCII-токен (`host`/`email`/`version`).
 * Возвращает строку в нижнем регистре или `null`, если кусок не является валидным составным токеном
 * (например, кириллица `И.Иванов`, мусорная пунктуация `a.`, `.`, `a..b`, `a@`, `a@@b`).
 */
export function parseCompoundToken(raw: string): string | null {
  if (raw.length < 3) return null;
  if (!raw.includes('.') && !raw.includes('@')) return null;
  if (!/^[A-Za-z0-9.@_-]+$/.test(raw)) return null;
  if (INVALID_SEPARATOR_PAIR_RE.test(raw)) return null;

  // Снимаем одиночную хвостовую точку (конец предложения `a.puzikov.`, ввод `nodus.`); `..` уже отсечено выше.
  const stripped = raw.endsWith('.') ? raw.slice(0, -1) : raw;
  const lower = stripped.toLowerCase();

  const atIndex = lower.indexOf('@');
  if (atIndex >= 0) {
    // Больше одного `@` — невалидный email-префикс.
    if (lower.indexOf('@', atIndex + 1) >= 0) return null;
    const local = lower.slice(0, atIndex);
    const domain = lower.slice(atIndex + 1);
    if (!EMAIL_LOCAL_RE.test(local)) return null;
    if (domain === '') {
      // Хвостовой `@` допускаем только при осмысленном префиксе (например `a.puzikov@`, но не `a@`).
      return countAsciiAlnum(local) >= 2 ? lower : null;
    }
    return EMAIL_DOMAIN_RE.test(domain) ? lower : null;
  }

  if (!lower.includes('.')) return null;
  const labels = lower.split('.');
  const lastLabel = labels[labels.length - 1]!;
  if (!DOT_LAST_LABEL_RE.test(lastLabel)) return null;
  let hasHyphenBeforeDot = false;
  for (let i = 0; i < labels.length - 1; i++) {
    const label = labels[i]!;
    if (!DOT_PREFIX_LABEL_RE.test(label)) return null;
    if (label.includes('-')) hasHyphenBeforeDot = true;
  }
  // В PostgreSQL `doc-1.2` разбивается на `'doc'` и `'-1.2'`, а `test-1.by` хранится целиком `'test-1.by'`:
  // при дефисе до точки и чисто числовом хвосте отдаём разбиению по `-`.
  if (hasHyphenBeforeDot && /^\d+$/.test(lastLabel)) return null;
  return SAFE_COMPOUND_LITERAL_RE.test(lower) ? lower : null;
}

/** Добавляет обычные слова (`[\p{L}\p{N}]+` длиной ≥ 2) из фрагмента в список токенов. */
function pushWordTokens(fragment: string, out: ParsedPrefixToken[]): void {
  const words = fragment.match(/[\p{L}\p{N}]+/gu);
  if (!words) return;
  for (const word of words) {
    if (word.length >= 2) {
      out.push({ kind: 'word', value: word, significantLength: word.length });
    }
  }
}

/** Разбивает запрос на упорядоченный список обычных и составных токенов. */
function tokenizePrefixQuery(trimmed: string): ParsedPrefixToken[] {
  const tokens: ParsedPrefixToken[] = [];
  const chunks = trimmed.split(/[^\p{L}\p{N}.@_-]+/u);
  for (const chunk of chunks) {
    if (!chunk) continue;
    const compound = parseCompoundToken(chunk);
    if (compound) {
      tokens.push({
        kind: 'compound',
        value: compound,
        significantLength: countAsciiAlnum(compound),
      });
      continue;
    }
    // Смешанные конструкции с дефисом и точкой (`1.03.01-2019`, `doc-1.2`, `a.b-c`) разбираем по `-`,
    // чтобы сохранить валидные точечные подчасти (`1.03.01`, `1.2`, `a.b`) и не ломать `2053-АР`.
    if (chunk.includes('-') && chunk.includes('.')) {
      for (const sub of chunk.split('-')) {
        if (!sub) continue;
        const subCompound = parseCompoundToken(sub);
        if (subCompound) {
          tokens.push({
            kind: 'compound',
            value: subCompound,
            significantLength: countAsciiAlnum(subCompound),
          });
        } else {
          pushWordTokens(sub, tokens);
        }
      }
      continue;
    }
    pushWordTokens(chunk, tokens);
  }
  return tokens;
}

/**
 * Формирует безопасные части префиксного `tsquery` (`words` + `literals`, #1395, #1774, #1801).
 *
 * - При наличии операторов websearch (`"`, `OR`, ведущий `-`) возвращает `null`.
 * - `minPrefixLength` проверяется по числу буквенно-цифровых символов, поэтому для OCR-вложений
 *   (`minPrefixLength = 3`) 2-буквенные кириллические запросы (`"Ша"`, `"АС КЖ"`) и короткие
 *   числа (`"1.2"`) по-прежнему возвращают `null`, а `"a.pu"` (3 значимых символа) и `"a.puz"` работают.
 */
export function buildPrefixTsQueryParts(
  query: string,
  minPrefixLength = 2,
): PrefixTsQueryParts | null {
  const trimmed = query.trim();
  if (trimmed.length < 2) return null;
  if (trimmed.includes('"') || /\bOR\b/u.test(trimmed) || /(?:^|\s)-/u.test(trimmed)) {
    return null;
  }
  const tokens = tokenizePrefixQuery(trimmed);
  if (tokens.length === 0 || tokens.length > MAX_PREFIX_TOKENS) return null;
  if (!tokens.some((token) => token.significantLength >= minPrefixLength)) return null;

  const wordParts: string[] = [];
  const literalParts: string[] = [];
  for (const token of tokens) {
    const isPrefix = token.significantLength >= minPrefixLength;
    if (token.kind === 'word') {
      wordParts.push(isPrefix ? `${token.value}:*` : token.value);
    } else {
      literalParts.push(isPrefix ? `'${token.value}':*` : `'${token.value}'`);
    }
  }
  return {
    words: wordParts.length > 0 ? wordParts.join(' & ') : null,
    literals: literalParts.length > 0 ? literalParts.join(' & ') : null,
  };
}

/**
 * Извлекает суффиксные сегменты из логинов, email и поддоменов с точкой/`@` для записи в хвост
 * `search_documents.keywords` (вес `C` в `search_tsv`, #1801).
 *
 * Примеры:
 * - `a.puzikov` → `puzikov`
 * - `a.puzikov@passatproekt.by` → `puzikov passatproekt.by`
 * - `sub.nodus.by` → `nodus.by`
 * - `nodus.by`, `report.pdf`, `v1.2.3`, обычный русский текст → `''` (без шума и роста GIN).
 */
export function extractDotTokenKeywords(text: string, existingKeywords = ''): string {
  if (!text.includes('.') && !text.includes('@')) return '';

  // Включаем `@` в разрешённые символы токена, чтобы `user@example.by` в existingKeywords
  // не маскировал отсутствие отдельной лексемы `example.by` в `to_tsvector` (#1801).
  const existing = new Set(
    existingKeywords
      .toLowerCase()
      .split(/[^\p{L}\p{N}.@_-]+/u)
      .filter(Boolean),
  );
  const collected: string[] = [];
  const seen = new Set<string>();
  let totalChars = 0;

  const tryAdd = (candidate: string): void => {
    if (collected.length >= MAX_DOT_KEYWORDS) return;
    if (candidate.length < 3 || !/[a-z]/.test(candidate)) return;
    if (seen.has(candidate) || existing.has(candidate)) return;
    const nextChars = totalChars + (collected.length > 0 ? 1 : 0) + candidate.length;
    if (nextChars > MAX_DOT_KEYWORDS_CHARS) return;
    seen.add(candidate);
    collected.push(candidate);
    totalChars = nextChars;
  };

  for (const chunk of text.split(/[^\p{L}\p{N}.@_-]+/u)) {
    if (!chunk || (!chunk.includes('.') && !chunk.includes('@'))) continue;
    const compound = parseCompoundToken(chunk);
    if (!compound) continue;

    const atIndex = compound.indexOf('@');
    if (atIndex >= 0) {
      const local = compound.slice(0, atIndex);
      const domain = compound.slice(atIndex + 1);
      // Сегменты локальной части после первой точки (`a.puzikov` → `puzikov`).
      const localLabels = local.split('.');
      for (let i = 1; i < localLabels.length; i++) {
        tryAdd(localLabels[i]!);
      }
      if (domain) {
        tryAdd(domain);
        const domainLabels = domain.split('.');
        if (domainLabels.length >= 3) {
          const parentFirst = domainLabels[domainLabels.length - 2]!;
          if (parentFirst.length >= 3 && /[a-z]/.test(parentFirst)) {
            tryAdd(`${parentFirst}.${domainLabels[domainLabels.length - 1]!}`);
          }
        }
      }
      continue;
    }

    const labels = compound.split('.');
    if (labels.length === 2) {
      const right = labels[1]!;
      if (!IGNORED_DOT_SUFFIX_LABELS.has(right)) {
        tryAdd(right);
      }
      continue;
    }
    if (labels.length >= 3) {
      const second = labels[1]!;
      if (second.length >= 3 && /[a-z]/.test(second) && !IGNORED_DOT_SUFFIX_LABELS.has(second)) {
        tryAdd(labels.slice(1).join('.'));
      }
      const last = labels[labels.length - 1]!;
      if (!IGNORED_DOT_SUFFIX_LABELS.has(last)) {
        tryAdd(last);
      }
    }
  }

  return collected.join(' ');
}
