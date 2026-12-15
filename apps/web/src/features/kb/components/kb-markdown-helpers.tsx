import {
  cloneElement,
  isValidElement,
  useCallback,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AlertTriangle, Check, Copy, Info, Lightbulb } from 'lucide-react';
import { ui, type KbCalloutKind } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

const t = ui.kb;

/** Результат разбора ссылки в статье БЗ: нормализованный href и тип внутреннего перехода (#1543). */
export interface KbMarkdownLinkInfo {
  normalizedHref: string;
  kbPage: { pageId: string; headingSlug?: string } | null;
  kbSpaceId: string | null;
  cardRef: { kind: string; id: string } | null;
  isInternal: boolean;
}

/**
 * Нормализует легаси-ссылки `/kb/pages|spaces/<uuid>` к `/company/kb/...` (#1543)
 * и определяет, должна ли ссылка открываться внутри портала или в новой вкладке.
 */
export function resolveKbMarkdownLink(href: string): KbMarkdownLinkInfo {
  const normalizedHref =
    /^\/kb\/(?:pages|spaces)\/[0-9a-f-]{36}(?:#[a-z0-9]+(?:-[a-z0-9]+)*)?$/i.test(href)
      ? `/company${href.toLowerCase()}`
      : href;
  const pageMatch = /^\/company\/kb\/pages\/([0-9a-f-]{36})(?:#([a-z0-9]+(?:-[a-z0-9]+)*))?$/i.exec(
    normalizedHref,
  );
  const spaceMatch = /^\/company\/kb\/spaces\/([0-9a-f-]{36})$/i.exec(normalizedHref);
  const cardMatch = /^\?cards=(task|letter|project|employee|messenger):([0-9a-f-]{36})$/i.exec(
    href,
  );
  const isAnchor = href.startsWith('#');
  return {
    normalizedHref,
    kbPage: pageMatch ? { pageId: pageMatch[1]!, headingSlug: pageMatch[2]?.toLowerCase() } : null,
    kbSpaceId: spaceMatch ? spaceMatch[1]! : null,
    cardRef: cardMatch ? { kind: cardMatch[1]!, id: cardMatch[2]! } : null,
    isInternal: Boolean(pageMatch) || Boolean(spaceMatch) || Boolean(cardMatch) || isAnchor,
  };
}

/**
 * Хелперы рендерера `KbMarkdownView`: разбор текста заголовков, выноски GitHub Alerts
 * и блок кода с кнопкой копирования (#1208). Вынесены по правилу I5 (≤ 300 строк).
 */

/** Извлекает плоский текст из React-дерева узла (для генерации якоря заголовка и выносок). */
export function extractMarkdownNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractMarkdownNodeText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractMarkdownNodeText(node.props.children);
  }
  return '';
}

/** Удаляет префикс `[!KIND]` из начала первого текстового потомка параграфа выноски. */
export function stripKbCalloutMarker(node: ReactNode): ReactNode {
  if (typeof node === 'string') {
    return node.replace(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING)\]\s*/i, '');
  }
  if (Array.isArray(node)) {
    let stripped = false;
    return node.map((child) => {
      if (stripped) return child;
      const text = extractMarkdownNodeText(child);
      if (/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING)\]/i.test(text)) {
        stripped = true;
        return stripKbCalloutMarker(child);
      }
      return child;
    });
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return cloneElement(node as ReactElement<{ children?: ReactNode }>, {
      children: stripKbCalloutMarker(node.props.children),
    });
  }
  return node;
}

/** Оформление и подписи 4 типов выносок GitHub Alerts через токены темы «Инструмент». */
export const KB_CALLOUT_STYLES: Record<
  KbCalloutKind,
  { border: string; bg: string; iconColor: string; label: string; Icon: typeof Info }
> = {
  note: {
    border: 'border-l-info',
    bg: 'bg-info-soft',
    iconColor: 'text-info',
    label: t.callout.note,
    Icon: Info,
  },
  tip: {
    border: 'border-l-success',
    bg: 'bg-success-soft',
    iconColor: 'text-success',
    label: t.callout.tip,
    Icon: Lightbulb,
  },
  important: {
    border: 'border-l-primary',
    bg: 'bg-accent',
    iconColor: 'text-primary',
    label: t.callout.important,
    Icon: Info,
  },
  warning: {
    border: 'border-l-warning',
    bg: 'bg-warning-soft',
    iconColor: 'text-warning',
    label: t.callout.warning,
    Icon: AlertTriangle,
  },
};

/** Блок кода с кнопкой «Копировать» (доступна по ховеру и с клавиатуры). */
export function KbCodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    const text = event.currentTarget.parentElement?.querySelector('pre')?.textContent ?? '';
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  }, []);

  return (
    <div className="group/code relative my-3 min-w-0">
      <pre className="overflow-x-auto rounded-lg border border-border bg-muted px-3.5 py-3 font-mono text-xs leading-relaxed">
        {children}
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label={ui.assistant.markdownCopy}
        title={ui.assistant.markdownCopy}
        className={cn(
          'absolute top-2 right-2 flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground',
          'opacity-0 transition-opacity group-hover/code:opacity-100 focus-visible:opacity-100 hover:bg-accent hover:text-foreground',
        )}
      >
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
        {copied ? ui.assistant.markdownCopied : null}
      </button>
    </div>
  );
}
