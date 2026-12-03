import { mergeAttributes, Node } from '@tiptap/react';
import type { KbCalloutKind } from '@nodus/contracts';

/** Допустимые виды выносок в редакторе и Markdown (GitHub Alerts). */
const VALID_KINDS = new Set<KbCalloutKind>(['note', 'tip', 'important', 'warning']);

/** Нормализует тип выноски к одному из 4 поддерживаемых значений. */
function normalizeCalloutKind(raw: unknown): KbCalloutKind {
  const lower = String(raw ?? 'note').toLowerCase() as KbCalloutKind;
  return VALID_KINDS.has(lower) ? lower : 'note';
}

declare module '@tiptap/react' {
  interface Commands<ReturnType> {
    kbCallout: {
      /** Вставляет или оборачивает выделенный блок в выноску-подсказку указанного вида. */
      setKbCallout: (kind?: KbCalloutKind) => ReturnType;
      /** Снимает обёртку выноски, оставляя внутренние абзацы. */
      unsetKbCallout: () => ReturnType;
    };
  }
}

/**
 * Кастомный блок выноски-подсказки `KbCallout` для Tiptap v3 (#1208).
 * Двусторонне парсит и сериализует синтаксис GitHub Alerts (`> [!NOTE|TIP|IMPORTANT|WARNING]`).
 */
export const KbCallout = Node.create({
  name: 'kbCallout',
  group: 'block',
  content: 'block+',
  defining: true,
  priority: 120,

  addAttributes() {
    return {
      kind: {
        default: 'note' as KbCalloutKind,
        parseHTML: (element) => normalizeCalloutKind(element.getAttribute('data-callout-kind')),
        renderHTML: (attrs) => ({ 'data-callout-kind': normalizeCalloutKind(attrs.kind) }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-kb-callout]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-kb-callout': 'true' }), 0];
  },

  addCommands() {
    return {
      setKbCallout:
        (kind = 'note') =>
        ({ commands }) =>
          commands.wrapIn(this.name, { kind: normalizeCalloutKind(kind) }),
      unsetKbCallout:
        () =>
        ({ commands }) =>
          commands.lift(this.name),
    };
  },

  markdownTokenName: 'kbCallout',

  markdownTokenizer: {
    name: 'kbCallout',
    level: 'block',
    start(src: string) {
      const match = /^>[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING)\]/im.exec(src);
      return match ? match.index : -1;
    },
    tokenize(src: string, _tokens, lexer) {
      const headerMatch = /^>[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING)\][ \t]*\r?\n?/i.exec(src);
      if (!headerMatch) return undefined;

      const kind = normalizeCalloutKind(headerMatch[1]);
      const rest = src.slice(headerMatch[0].length);
      const lines = rest.split(/\r?\n/);
      const bodyLines: string[] = [];
      let consumedLength = headerMatch[0].length;

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]!;
        const quoteMatch = /^>[ \t]?(.*)$/.exec(line);
        if (!quoteMatch) break;
        bodyLines.push(quoteMatch[1] ?? '');
        consumedLength += line.length + (i < lines.length - 1 ? 1 : 0);
      }

      const innerMarkdown = bodyLines.join('\n').trim() || ' ';
      return {
        type: 'kbCallout',
        raw: src.slice(0, consumedLength),
        kind,
        tokens: lexer.blockTokens(innerMarkdown),
      };
    },
  },

  parseMarkdown(token, helpers) {
    const kind = normalizeCalloutKind((token as { kind?: unknown }).kind);
    const children = helpers.parseChildren(token.tokens ?? []);
    return helpers.createNode(
      'kbCallout',
      { kind },
      children.length > 0 ? children : [helpers.createNode('paragraph', {}, [])],
    );
  },

  renderMarkdown(node, helpers) {
    const kind = normalizeCalloutKind(node.attrs?.kind).toUpperCase();
    const inner = helpers.renderChildren(node.content ?? [], '\n\n').trim();
    const quoted = inner
      .split('\n')
      .map((line) => (line.length > 0 ? `> ${line}` : '>'))
      .join('\n');
    return `> [!${kind}]\n${quoted}`;
  },
});
