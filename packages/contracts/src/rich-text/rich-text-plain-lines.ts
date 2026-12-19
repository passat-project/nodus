import { stripMentionsFixedPoint } from './rich-text-plain.js';
import { stripRichTextExtensions } from './rich-text-strip-ext.js';

/** Экранируемые в расширенном Markdown символы Nodus. */
const ESCAPED_MD_CHAR_RE = /\\([\\*_~`[\]+={}\-.>#|()!])/g;
/** Временный разделитель для плейсхолдеров (символ Private Use Area; предварительно удаляется). */
const TOKEN_PREFIX = '\uE000';
const TOKEN_RE = /\uE000(\d+)\uE000/g;
/** Служебные заголовки GitHub Alerts, пропускаемые при очистке. */
const ALERT_LINE_RE = /^\s*>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
/** Внутренние токены файлов KB, удаляемые из текста. */
const FILE_TOKEN_RE = /nodus-file:\/\/[0-9a-f-]+/giu;
/** Разрешённые схемы/форматы для URL в скобках Markdown-ссылки. */
const LINK_URL_RE = /^(?:https?:\/\/|mailto:|tel:|\/|\?cards=|portal:\/\/|nodus-file:\/\/|#)/i;

/** Снимает парный маркер (`**`, `__`, `~~`, `*`, `_`) за линейное время O(N). */
function stripPairedInlineMark(line: string, mark: string): string {
  if (!line.includes(mark)) return line;
  const len = mark.length;
  const closers: number[] = [];
  let scan = line.indexOf(mark, len);
  while (scan !== -1) {
    const prev = line[scan - 1];
    if (prev !== undefined && !/\s/.test(prev)) {
      // Для одиночных `*`/`_` не цепляем границу `**`/`__` и середину слова для `_`.
      const isDoubleEdge = len === 1 && (line[scan - 1] === mark || line[scan + 1] === mark);
      const next = line[scan + 1];
      const isInnerWordUnderscore =
        mark === '_' &&
        prev !== undefined &&
        next !== undefined &&
        /\p{L}|\p{N}/u.test(prev) &&
        /\p{L}|\p{N}/u.test(next);
      if (!isDoubleEdge && !isInnerWordUnderscore) {
        closers.push(scan);
      }
    }
    scan = line.indexOf(mark, scan + len);
  }
  if (closers.length === 0) return line;

  let out = '';
  let i = 0;
  let cIdx = 0;
  while (i < line.length) {
    if (line.startsWith(mark, i) && i + len < line.length) {
      const prev = i > 0 ? line[i - 1] : undefined;
      const next = line[i + len]!;
      const isDoubleEdge = len === 1 && (prev === mark || next === mark);
      const isInnerWordUnderscore =
        mark === '_' &&
        prev !== undefined &&
        /\p{L}|\p{N}/u.test(prev) &&
        /\p{L}|\p{N}/u.test(next);
      if (!isDoubleEdge && !isInnerWordUnderscore && !/\s/.test(next)) {
        while (cIdx < closers.length && closers[cIdx]! <= i + len) cIdx += 1;
        if (cIdx < closers.length) {
          const close = closers[cIdx]!;
          out += line.slice(i + len, close);
          i = close + len;
          cIdx += 1;
          continue;
        }
      }
    }
    out += line[i]!;
    i += 1;
  }
  return out;
}

/** Превращает Markdown-ссылки `[текст](url)` в `текст` за строго линейное время O(N) (без ReDoS).
 *  Индекс последней `[` обновляется одним монотонным указателем `scan` слева от `](`,
 *  а `[`/`]` внутри `label` запрещены, поэтому пометки вида `[П-1]` перед ссылкой не склеиваются. */
function unwrapMarkdownLinks(line: string): string {
  if (!line.includes('](')) return line;
  let out = '';
  let i = 0;
  let scan = 0;
  let lastOpen = -1;
  while (i < line.length) {
    const mid = line.indexOf('](', i);
    if (mid === -1) {
      out += line.slice(i);
      break;
    }
    const close = line.indexOf(')', mid + 2);
    if (close === -1) {
      out += line.slice(i);
      break;
    }
    if (scan < i) {
      scan = i;
      lastOpen = -1;
    }
    while (scan < mid) {
      if (line[scan] === '[') lastOpen = scan;
      scan += 1;
    }
    if (lastOpen < i) {
      out += line.slice(i, mid + 2);
      i = mid + 2;
      continue;
    }
    const open = lastOpen;
    const label = line.slice(open + 1, mid);
    const url = line.slice(mid + 2, close).trim();
    if (
      !label.includes('\n') &&
      !label.includes('[') &&
      !label.includes(']') &&
      !url.includes(' ') &&
      LINK_URL_RE.test(url)
    ) {
      out += line.slice(i, open);
      // Для неразвёрнутой ссылки вида `[](url)` оставляем URL (кроме внутренних file-токенов).
      out += label.trim().length > 0 ? label : url.startsWith('nodus-file://') ? '' : url;
      i = close + 1;
      lastOpen = -1;
      continue;
    }
    out += line.slice(i, mid + 2);
    i = mid + 2;
    lastOpen = -1;
  }
  return out;
}

/** Срезает хвостовые `#` ATX-заголовка за линейное время O(N) без квадратичного backtracking. */
function trimTrailingHeadingHashes(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end -= 1;
  const beforeHashes = end;
  while (end > 0 && line[end - 1] === '#') end -= 1;
  if (end < beforeHashes && end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) {
    while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end -= 1;
    return line.slice(0, end);
  }
  return line;
}

/** Очищает одну обычную строку Markdown (вне fenced code block) с сохранением смысла. */
function cleanMarkdownLine(rawLine: string): string {
  const tokens: string[] = [];
  const stash = (value: string): string => {
    const id = tokens.length;
    tokens.push(value);
    return `${TOKEN_PREFIX}${id}${TOKEN_PREFIX}`;
  };

  // 1. Сначала изолируем инлайн-код (`...`) — внутри него обратные слэши буквальны.
  let withCode = '';
  let pos = 0;
  while (pos < rawLine.length) {
    const tick = rawLine.indexOf('`', pos);
    if (tick === -1) {
      withCode += rawLine.slice(pos);
      break;
    }
    const closeTick = rawLine.indexOf('`', tick + 1);
    if (closeTick === -1) {
      withCode += rawLine.slice(pos);
      break;
    }
    withCode += rawLine.slice(pos, tick);
    withCode += stash(rawLine.slice(tick + 1, closeTick));
    pos = closeTick + 1;
  }

  // 2. Вне инлайн-кода защищаем экранированные символы (`\-` -> `-`, `\*` -> `*`, `\.` -> `.`).
  let line = withCode.replace(ESCAPED_MD_CHAR_RE, (_match, ch: string) => stash(ch));

  // 3. Снимаем блочные префиксы (заголовок, цитата, маркер неупорядоченного списка).
  const isHeading = /^\s*#{1,6}\s+/.test(line);
  line = line.replace(/^(\s*)#{1,6}\s+/, '$1');
  if (isHeading) {
    line = trimTrailingHeadingHashes(line);
  }
  line = line.replace(/^(\s*)>\s?/, '$1');
  line = line.replace(/^(\s*)[*+]\s+/, '$1- ');

  // 4. Сначала разворачиваем ссылки (в т. ч. `[файл](nodus-file://...)`), затем чистим голые file-токены.
  line = unwrapMarkdownLinks(line).replace(FILE_TOKEN_RE, '');
  for (const mark of ['**', '__', '~~', '*', '_']) {
    line = stripPairedInlineMark(line, mark);
  }

  // 5. Восстанавливаем защищённые символы и содержимое инлайн-кода.
  return line.replace(TOKEN_RE, (_match, idx: string) => tokens[Number(idx)] ?? '');
}

/**
 * Превращает расширенный Markdown Nodus в чистый человекочитаемый текст
 * **с сохранением переносов строк** — для копирования в буфер обмена (#1699).
 *
 * В отличие от `stripRichTextToPlain` (который схлопывает всё в одну строку для
 * превью, пин-бара и поиска), эта функция сохраняет абзацы, списки и строки
 * блоков кода, но полностью убирает `**`, `==`, `++`, `{c:...}`, `\-`, `\.`,
 * `\*`, токены `@[Имя](user:uuid)` и прочие артефакты разметки.
 */
export function stripRichTextKeepLines(text: string): string {
  if (!text) return '';
  const sanitized = text.replace(/\uE000/g, '').replace(/\r\n/gu, '\n');
  const lines = sanitized.split('\n');
  const out: string[] = [];
  let inFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trimStart();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      // Внутри fenced code block содержимое сохраняется буквально (в т. ч. `@[...](user:...)`).
      out.push(rawLine);
      continue;
    }
    if (ALERT_LINE_RE.test(rawLine)) continue;
    const withoutMentions = stripMentionsFixedPoint(rawLine);
    const withoutExt = stripRichTextExtensions(withoutMentions);
    const cleaned = cleanMarkdownLine(withoutExt).trimEnd();
    out.push(stripMentionsFixedPoint(cleaned));
  }

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
