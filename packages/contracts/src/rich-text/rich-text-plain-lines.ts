import { stripMentionTokens } from '../chat/mention-tokens.js';
import { stripRichTextExtensions } from './rich-text-strip-ext.js';

/** Снимает токены `@[label](user:id)` до неподвижной точки (защита от склейки). */
function stripMentionsFixedPoint(text: string): string {
  let out = text;
  for (let i = 0; i < 8; i += 1) {
    const next = stripMentionTokens(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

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
const LINK_URL_RE = /^(?:https?:\/\/|mailto:|tel:|\/|\?cards=|portal:\/\/|#)/i;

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

/** Превращает Markdown-ссылки `[текст](url)` в `текст` за линейное время (без ReDoS). */
function unwrapMarkdownLinks(line: string): string {
  if (!line.includes('](')) return line;
  let out = '';
  let i = 0;
  while (i < line.length) {
    const open = line.indexOf('[', i);
    if (open === -1) {
      out += line.slice(i);
      break;
    }
    const mid = line.indexOf('](', open + 1);
    if (mid === -1) {
      out += line.slice(i);
      break;
    }
    const close = line.indexOf(')', mid + 2);
    if (close === -1) {
      out += line.slice(i);
      break;
    }
    const label = line.slice(open + 1, mid);
    const url = line.slice(mid + 2, close).trim();
    if (!label.includes('\n') && !url.includes(' ') && LINK_URL_RE.test(url)) {
      out += line.slice(i, open);
      // Для неразвёрнутой ссылки вида `[](url)` оставляем URL.
      out += label.trim().length > 0 ? label : url;
      i = close + 1;
      continue;
    }
    out += line.slice(i, open + 1);
    i = open + 1;
  }
  return out;
}

/** Очищает одну обычную строку Markdown (вне fenced code block) с сохранением смысла. */
function cleanMarkdownLine(rawLine: string): string {
  const tokens: string[] = [];
  const stash = (value: string): string => {
    const id = tokens.length;
    tokens.push(value);
    return `${TOKEN_PREFIX}${id}${TOKEN_PREFIX}`;
  };

  // 1. Защищаем экранированные символы (`\-` -> `-`, `\*` -> `*`, `\.` -> `.` и т. д.).
  let line = rawLine.replace(ESCAPED_MD_CHAR_RE, (_match, ch: string) => stash(ch));

  // 2. Защищаем инлайн-код (снимая обратные кавычки, но не трогая символы внутри).
  let withCode = '';
  let pos = 0;
  while (pos < line.length) {
    const tick = line.indexOf('`', pos);
    if (tick === -1) {
      withCode += line.slice(pos);
      break;
    }
    const closeTick = line.indexOf('`', tick + 1);
    if (closeTick === -1) {
      withCode += line.slice(pos);
      break;
    }
    withCode += line.slice(pos, tick);
    withCode += stash(line.slice(tick + 1, closeTick));
    pos = closeTick + 1;
  }
  line = withCode;

  // 3. Снимаем блочные префиксы (заголовок, цитата, маркер неупорядоченного списка).
  line = line.replace(/^(\s*)#{1,6}\s+/, '$1');
  line = line.replace(/\s+#+\s*$/, '');
  line = line.replace(/^(\s*)>\s?/, '$1');
  line = line.replace(/^(\s*)[*+]\s+/, '$1- ');
  line = line.replace(FILE_TOKEN_RE, '');

  // 4. Разворачиваем ссылки и парные inline-маркеры форматирования.
  line = unwrapMarkdownLinks(line);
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
  const withoutMentions = stripMentionsFixedPoint(sanitized);
  const withoutExt = stripRichTextExtensions(withoutMentions);
  const lines = withoutExt.split('\n');
  const out: string[] = [];
  let inFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trimStart();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      out.push(rawLine);
      continue;
    }
    if (ALERT_LINE_RE.test(rawLine)) continue;
    out.push(cleanMarkdownLine(rawLine).trimEnd());
  }

  return stripMentionsFixedPoint(out.join('\n'))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
