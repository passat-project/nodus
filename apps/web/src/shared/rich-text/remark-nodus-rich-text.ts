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

  // Шаг 1: склеиваем `@` + link(`user:uuid|all`) в узел упоминания.
  let children = enableMentions ? mergeMentionNodes(node.children) : node.children;

  // Шаг 2: разбираем `{c:tone}...{/c}`, `{bg:tone}...{/bg}`, `++...++`, `==...==`.
  children = parseInlineFormatting(children);

  // Шаг 3: мягкие переносы `\n` → `<br>` в текстовых узлах (если включено).
  if (breaks) {
    children = expandSoftBreaks(children);
  }

  node.children = children;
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

/** Собирает вложенные узлы цвета, маркера и подчёркивания из потока InlinePiece. */
function parseInlineFormatting(children: MdastNode[]): MdastNode[] {
  const pieces = tokenizeChildren(children);
  return resolveRange(pieces, 0, pieces.length);
}

/** Разбирает диапазон `[from, to)` в массив MDAST-узлов (линейно с ограничением глубины). */
function resolveRange(pieces: InlinePiece[], from: number, to: number): MdastNode[] {
  const out: MdastNode[] = [];
  let i = from;

  while (i < to) {
    const piece = pieces[i]!;
    if (piece.kind === 'node') {
      out.push(piece.node);
      i += 1;
      continue;
    }

    if (piece.kind === 'open') {
      const closeIdx = findMatchingCloseTag(pieces, i + 1, to, piece.tag);
      if (closeIdx !== -1) {
        const inner = resolveRange(pieces, i + 1, closeIdx);
        out.push(
          piece.tag === 'c'
            ? {
                type: 'nodusColor',
                data: {
                  hName: 'span',
                  hProperties: { dataRtColor: piece.tone },
                },
                children: inner,
              }
            : {
                type: 'nodusHighlight',
                data: {
                  hName: 'mark',
                  hProperties: { dataRtBg: piece.tone },
                },
                children: inner,
              },
        );
        i = closeIdx + 1;
        continue;
      }
      out.push({ type: 'text', value: piece.raw });
      i += 1;
      continue;
    }

    if (piece.kind === 'delim') {
      const closeIdx = findMatchingDelim(pieces, i + 1, to, piece.delim);
      if (
        closeIdx !== -1 &&
        !startsWithSpace(pieces[i + 1]) &&
        !endsWithSpace(pieces[closeIdx - 1])
      ) {
        const inner = resolveRange(pieces, i + 1, closeIdx);
        out.push(
          piece.delim === '++'
            ? {
                type: 'nodusUnderline',
                data: { hName: 'u', hProperties: { dataRtU: '' } },
                children: inner,
              }
            : {
                type: 'nodusHighlight',
                data: { hName: 'mark', hProperties: { dataRtBg: 'yellow' } },
                children: inner,
              },
        );
        i = closeIdx + 1;
        continue;
      }
      out.push({ type: 'text', value: piece.raw });
      i += 1;
      continue;
    }

    // Непарный закрывающий тег остаётся обычным текстом.
    out.push({ type: 'text', value: piece.raw });
    i += 1;
  }

  return out;
}

/** Находит парный закрывающий `{/c}` или `{/bg}` с учётом вложенности того же тега. */
function findMatchingCloseTag(
  pieces: InlinePiece[],
  from: number,
  to: number,
  tag: 'c' | 'bg',
): number {
  let depth = 1;
  for (let i = from; i < to; i += 1) {
    const p = pieces[i]!;
    if (p.kind === 'open' && p.tag === tag) depth += 1;
    else if (p.kind === 'close' && p.tag === tag) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Находит парный делимитер `++` или `==` в пределах одной строки (без `\n`). */
function findMatchingDelim(
  pieces: InlinePiece[],
  from: number,
  to: number,
  delim: '++' | '==',
): number {
  for (let i = from; i < to; i += 1) {
    const p = pieces[i]!;
    if (p.kind === 'node' && p.node.type === 'text' && p.node.value?.includes('\n')) {
      return -1;
    }
    if (p.kind === 'delim' && p.delim === delim && i > from) {
      return i;
    }
  }
  return -1;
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
