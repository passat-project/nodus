import { isRichTextColor, type RichTextColor } from '@nodus/contracts';

/** Минимальный тип MDAST-узла, достаточный для линейного обхода дерева без лишних зависимостей. */
interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, string>;
  };
}

export interface NodusRichTextRemarkOptions {
  /** Распознавать `@[Имя](user:uuid|all)` в упоминания-чипы (для чата). */
  enableMentions?: boolean;
  /** Превращать одиночный `\n` внутри абзацев в `<br>` (удобно для чата и описаний). */
  breaks?: boolean;
}

const MENTION_URL_RE = /^user:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|all)$/i;
const INLINE_TOKEN_RE = /(\{(?:c|bg):([a-z]+)\}|\{\/(?:c|bg)\}|\+\+|==)/g;

/** Типы контейнеров, внутри которых нельзя разбирать inline-разметку. */
const SKIP_TYPES = new Set(['code', 'inlineCode', 'html']);
/** Phrasing-контейнеры, в которых `<br>` / `<br />` безопасно превращается в MDAST `break` (#1917). */
const PHRASING_PARENTS = new Set([
  'paragraph',
  'tableCell',
  'heading',
  'emphasis',
  'strong',
  'delete',
  'link',
  'linkReference',
]);
/** Строгий шаблон безопасного HTML-переноса строки без атрибутов (исключает XSS). */
const SAFE_HTML_BR_RE = /^<br\s*\/?>$/i;

type InlinePiece =
  | { kind: 'node'; node: MdastNode }
  | { kind: 'open'; tag: 'c' | 'bg'; tone: RichTextColor; raw: string }
  | { kind: 'close'; tag: 'c' | 'bg'; raw: string }
  | { kind: 'delim'; delim: '++' | '=='; raw: string };

/**
 * Безопасный remark-плагин расширенного Markdown Nodus (ADR-0063, #720).
 * Работает строго на уровне MDAST (без `rehype-raw` и `dangerouslySetInnerHTML`):
 * 1. Склеивает `@` + `[Имя](user:uuid|all)` в безопасный узел `span[data-rt-mention-*]`.
 * 2. Поддерживает вложенные `{c:tone}...{/c}`, `{bg:tone}...{/bg}`, `++...++` и `==...==`
 *    с закрытым белым списком 7 семантических цветов (`isRichTextColor`).
 * 3. Опционально превращает одиночные `\n` в `break`-узлы (`breaks: true`).
 *
 * Гарантирует линейное время O(N) и полное отсутствие XSS: незакрытые теги и
 * неизвестные цвета остаются обычным текстом.
 */
export function remarkNodusRichText(options: NodusRichTextRemarkOptions = {}) {
  const { enableMentions = false, breaks = false } = options;

  return function transform(tree: MdastNode): void {
    visitContainer(tree, enableMentions, breaks);
  };
}

/** Рекурсивно преобразует дочерние узлы контейнера, не заходя в блоки кода. */
function visitContainer(node: MdastNode, enableMentions: boolean, breaks: boolean): void {
  if (!node.children || SKIP_TYPES.has(node.type)) return;

  // Сначала обрабатываем вложенные контейнеры снизу вверх.
  for (const child of node.children) {
    visitContainer(child, enableMentions, breaks);
  }

  // Шаг 0: безопасная конвертация `<br>` / `<br />` (из многострочных ячеек GFM-таблиц и абзацев)
  // в MDAST-узел `break` без включения `rehype-raw` (#1917).
  let children = PHRASING_PARENTS.has(node.type) ? convertHtmlBreaks(node.children) : node.children;

  // Шаг 1: склеиваем `@` + link(`user:uuid|all`) в узел упоминания.
  children = enableMentions ? mergeMentionNodes(children) : children;

  // Шаг 2: разбираем `{c:tone}...{/c}`, `{bg:tone}...{/bg}`, `++...++`, `==...==`.
  children = parseInlineFormatting(children);

  // Шаг 3: мягкие переносы `\n` → `<br>` в текстовых узлах (если включено).
  if (breaks) {
    children = expandSoftBreaks(children);
  }

  node.children = children;
}

/** Заменяет безопасные HTML-узлы `<br>` / `<br />` (без атрибутов) на MDAST-узлы `break` (#1917). */
function convertHtmlBreaks(children: MdastNode[]): MdastNode[] {
  let changed = false;
  const out: MdastNode[] = [];
  for (const child of children) {
    if (
      child.type === 'html' &&
      typeof child.value === 'string' &&
      SAFE_HTML_BR_RE.test(child.value.trim())
    ) {
      out.push({ type: 'break' });
      changed = true;
    } else {
      out.push(child);
    }
  }
  return changed ? out : children;
}

/** Извлекает плоский текст из дочерних узлов ссылки для label упоминания. */
function flattenText(nodes: MdastNode[] | undefined): string {
  if (!nodes) return '';
  let out = '';
  for (const child of nodes) {
    if (typeof child.value === 'string') out += child.value;
    else if (child.children) out += flattenText(child.children);
  }
  return out;
}

/** Склеивает пару `text("...@") + link(url="user:uuid|all")` в безопасный mention-узел. */
function mergeMentionNodes(children: MdastNode[]): MdastNode[] {
  const out: MdastNode[] = [];
  for (let i = 0; i < children.length; i += 1) {
    const current = children[i]!;
    const next = children[i + 1];
    if (
      current.type === 'text' &&
      typeof current.value === 'string' &&
      current.value.endsWith('@') &&
      next?.type === 'link' &&
      typeof next.url === 'string'
    ) {
      const match = MENTION_URL_RE.exec(next.url);
      if (match) {
        const prefix = current.value.slice(0, -1);
        if (prefix.length > 0) {
          out.push({ type: 'text', value: prefix });
        }
        const id = match[1]!.toLowerCase();
        const label = flattenText(next.children);
        out.push({
          type: 'nodusMention',
          data: {
            hName: 'span',
            hProperties: {
              dataRtMentionId: id,
              dataRtMentionLabel: label,
            },
          },
          children: [{ type: 'text', value: label || '@' }],
        });
        i += 1;
        continue;
      }
    }
    out.push(current);
  }
  return out;
}

/** Разбивает массив дочерних узлов на поток токенов разметки и неизменных узлов. */
function tokenizeChildren(children: MdastNode[]): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  for (const child of children) {
    if (child.type !== 'text' || typeof child.value !== 'string') {
      pieces.push({ kind: 'node', node: child });
      continue;
    }
    const value = child.value;
    if (!value.includes('{') && !value.includes('++') && !value.includes('==')) {
      pieces.push({ kind: 'node', node: child });
      continue;
    }
    let last = 0;
    INLINE_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = INLINE_TOKEN_RE.exec(value)) !== null) {
      const idx = match.index;
      if (idx > last) {
        pieces.push({ kind: 'node', node: { type: 'text', value: value.slice(last, idx) } });
      }
      const raw = match[0];
      if (raw === '++' || raw === '==') {
        pieces.push({ kind: 'delim', delim: raw, raw });
      } else if (raw === '{/c}') {
        pieces.push({ kind: 'close', tag: 'c', raw });
      } else if (raw === '{/bg}') {
        pieces.push({ kind: 'close', tag: 'bg', raw });
      } else {
        const tag: 'c' | 'bg' = raw.startsWith('{bg:') ? 'bg' : 'c';
        const tone = match[2] ?? '';
        if (isRichTextColor(tone)) {
          pieces.push({ kind: 'open', tag, tone, raw });
        } else {
          pieces.push({ kind: 'node', node: { type: 'text', value: raw } });
        }
      }
      last = idx + raw.length;
    }
    if (last < value.length) {
      pieces.push({ kind: 'node', node: { type: 'text', value: value.slice(last) } });
    }
  }
  return pieces;
}

/** Проверяет, начинается ли первый элемент диапазона с пробела (для `++`/`==`). */
function startsWithSpace(piece: InlinePiece | undefined): boolean {
  if (!piece || piece.kind !== 'node' || piece.node.type !== 'text') return false;
  return /^\s/.test(piece.node.value ?? '');
}

/** Проверяет, оканчивается ли последний элемент диапазона на пробел (для `++`/`==`). */
function endsWithSpace(piece: InlinePiece | undefined): boolean {
  if (!piece || piece.kind !== 'node' || piece.node.type !== 'text') return false;
  return /\s$/.test(piece.node.value ?? '');
}

/** Максимальная глубина вложенных форматирующих тегов (защита от stack/DOM DoS). */
const MAX_NESTING_DEPTH = 8;

/** Оборачивает разобранный фрагмент в MDAST-узел цвета, маркера или подчёркивания. */
function wrapFormattedNode(piece: InlinePiece, children: MdastNode[]): MdastNode {
  if (piece.kind === 'open') {
    return piece.tag === 'c'
      ? {
          type: 'nodusColor',
          data: { hName: 'span', hProperties: { dataRtColor: piece.tone } },
          children,
        }
      : {
          type: 'nodusHighlight',
          data: { hName: 'mark', hProperties: { dataRtBg: piece.tone } },
          children,
        };
  }
  return piece.kind === 'delim' && piece.delim === '++'
    ? {
        type: 'nodusUnderline',
        data: { hName: 'u', hProperties: { dataRtU: '' } },
        children,
      }
    : {
        type: 'nodusHighlight',
        data: { hName: 'mark', hProperties: { dataRtBg: 'yellow' } },
        children,
      };
}

/**
 * За один линейный проход O(N) находит пары (open → close) для `{c:}`, `{bg:}`, `++`, `==`.
 * Делимитеры `++`/`==` не пересекают перенос строки и проверяют отсутствие пробела у границ.
 */
function computeMatchMap(pieces: InlinePiece[]): Int32Array {
  const matchClose = new Int32Array(pieces.length).fill(-1);
  const openC: number[] = [];
  const openBg: number[] = [];
  let openPlus = -1;
  let openEq = -1;

  for (let i = 0; i < pieces.length; i += 1) {
    const piece = pieces[i]!;
    if (piece.kind === 'node') {
      if (piece.node.type === 'text' && piece.node.value?.includes('\n')) {
        openPlus = -1;
        openEq = -1;
      }
      continue;
    }
    if (piece.kind === 'open') {
      (piece.tag === 'c' ? openC : openBg).push(i);
      continue;
    }
    if (piece.kind === 'close') {
      const stack = piece.tag === 'c' ? openC : openBg;
      if (stack.length > 0) matchClose[stack.pop()!] = i;
      continue;
    }
    // Делимитеры `++` / `==`: закрываем активный слот, если внутри есть контент без пробела у края.
    const isPlus = piece.delim === '++';
    const opened = isPlus ? openPlus : openEq;
    if (opened !== -1 && i > opened + 1 && !endsWithSpace(pieces[i - 1])) {
      matchClose[opened] = i;
      if (isPlus) openPlus = -1;
      else openEq = -1;
    } else if (i + 1 < pieces.length && !startsWithSpace(pieces[i + 1])) {
      if (isPlus) openPlus = i;
      else openEq = i;
    }
  }
  return matchClose;
}

/**
 * Собирает вложенные узлы цвета, маркера и подчёркивания из потока `InlinePiece`
 * итеративным стековым проходом O(N) без рекурсии и с жёстким потолком глубины `MAX_NESTING_DEPTH`.
 */
function parseInlineFormatting(children: MdastNode[]): MdastNode[] {
  const pieces = tokenizeChildren(children);
  const matchClose = computeMatchMap(pieces);

  const frames: Array<{ closeIdx: number; piece: InlinePiece | null; children: MdastNode[] }> = [
    { closeIdx: pieces.length, piece: null, children: [] },
  ];

  for (let i = 0; i < pieces.length; i += 1) {
    const top = frames[frames.length - 1]!;
    if (frames.length > 1 && i === top.closeIdx) {
      frames.pop();
      frames[frames.length - 1]!.children.push(wrapFormattedNode(top.piece!, top.children));
      continue;
    }

    const piece = pieces[i]!;
    if (piece.kind === 'node') {
      top.children.push(piece.node);
      continue;
    }

    const closeIdx = matchClose[i]!;
    if (
      (piece.kind === 'open' || piece.kind === 'delim') &&
      closeIdx !== -1 &&
      closeIdx < top.closeIdx &&
      frames.length <= MAX_NESTING_DEPTH
    ) {
      frames.push({ closeIdx, piece, children: [] });
      continue;
    }

    // Непарный, перехлёстнувшийся или превысивший лимит глубины тег остаётся текстом.
    top.children.push({ type: 'text', value: piece.raw });
  }

  return frames[0]!.children;
}

/** Преобразует одиночные `\n` в текстовых узлах в `break`-узлы (`<br>`). */
function expandSoftBreaks(children: MdastNode[]): MdastNode[] {
  const out: MdastNode[] = [];
  for (const child of children) {
    if (child.type !== 'text' || typeof child.value !== 'string' || !child.value.includes('\n')) {
      out.push(child);
      continue;
    }
    const parts = child.value.split('\n');
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i]!.length > 0) {
        out.push({ type: 'text', value: parts[i]! });
      }
      if (i < parts.length - 1) {
        out.push({ type: 'break' });
      }
    }
  }
  return out;
}
