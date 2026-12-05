import { Children, memo, useCallback, useEffect, useMemo, type ReactNode } from 'react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import {
  KB_FILE_TOKEN_PREFIX,
  KB_HEADING_SLUG_MAX,
  slugifyKbText,
  type KbCalloutKind,
  type KbPageAttachment,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import {
  extractMarkdownNodeText as extractText,
  KB_CALLOUT_STYLES as CALLOUT_STYLES,
  KbCodeBlock,
  stripKbCalloutMarker as stripCalloutMarker,
} from './kb-markdown-helpers.js';

interface KbMarkdownViewProps {
  markdown: string;
  attachments?: readonly KbPageAttachment[];
  onNavigatePage?: (pageId: string) => void;
}

/**
 * Безопасный рендерер статей БЗ (`react-markdown` + `remark-gfm` + `rehype-sanitize`, без `rehype-raw`) (#1208).
 * - Отображает только подтверждённые `nodus-file://<uuid>` из `attachments[]`; внешние картинки блокируются.
 * - Строит детерминированные `id` у H1–H3 через `slugifyKbText` (совпадают с `extractMarkdownToc`).
 * - Поддерживает выноски GitHub Alerts (`> [!NOTE|TIP|IMPORTANT|WARNING]`) и копирование кода.
 */
export const KbMarkdownView = memo(function KbMarkdownView({
  markdown,
  attachments = [],
  onNavigatePage,
}: KbMarkdownViewProps) {
  const attachmentByToken = useMemo(
    () => new Map(attachments.map((item) => [item.token, item])),
    [attachments],
  );
  const attachmentByUrl = useMemo(
    () => new Map(attachments.map((item) => [item.url, item])),
    [attachments],
  );

  // Переход из Ctrl+K по якорной ссылке `/company/kb/pages/:id#<headingSlug>` (#1253):
  // в SPA статья догружается асинхронно, поэтому прокручиваем к главе после рендера markdown.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.location.hash) return;
    let slug = '';
    try {
      slug = decodeURIComponent(window.location.hash.slice(1));
    } catch {
      slug = window.location.hash.slice(1);
    }
    if (!slug) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(slug)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [markdown]);

  // Подменяем ТОЛЬКО подтверждённые токены `nodus-file://<id>` до парсера/санитайзера:
  // чужие токены остаются с неизвестной схемой и отбрасываются rehype-sanitize.
  const preparedMarkdown = useMemo(() => {
    if (!markdown || attachmentByToken.size === 0) return markdown;
    return markdown.replace(/nodus-file:\/\/[0-9a-f-]{36}/gi, (token) => {
      const found = attachmentByToken.get(token);
      return found ? found.url : token;
    });
  }, [attachmentByToken, markdown]);

  const urlTransform = useCallback(
    (rawUrl: string): string => {
      const trimmed = rawUrl.trim();
      if (trimmed.startsWith(KB_FILE_TOKEN_PREFIX)) {
        return attachmentByToken.get(trimmed)?.url ?? '';
      }
      if (trimmed.startsWith('//')) {
        return '';
      }
      if (trimmed.startsWith('/') || trimmed.startsWith('?cards=') || trimmed.startsWith('#')) {
        return trimmed;
      }
      return defaultUrlTransform(trimmed);
    },
    [attachmentByToken],
  );

  // Счётчик дублей заголовков пересоздаётся на каждый проход рендера статьи,
  // чтобы `id` на H1–H3 1-в-1 совпадали с `extractMarkdownToc`.
  const headingCounts = new Map<string, number>();
  const nextHeadingId = (children: ReactNode): string => {
    const base = slugifyKbText(extractText(children), KB_HEADING_SLUG_MAX, 'section');
    const count = (headingCounts.get(base) ?? 0) + 1;
    headingCounts.set(base, count);
    return count === 1 ? base : `${base}-${count}`;
  };

  return (
    <div className="min-w-0 text-[15px] leading-[1.68] break-words text-foreground">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        urlTransform={urlTransform}
        components={{
          h1: ({ children }) => {
            const id = nextHeadingId(children);
            return (
              <h1 id={id} className="mt-6 mb-3 scroll-mt-6 text-2xl font-semibold first:mt-0">
                {children}
              </h1>
            );
          },
          h2: ({ children }) => {
            const id = nextHeadingId(children);
            return (
              <h2
                id={id}
                className="mt-6 mb-2.5 scroll-mt-6 border-b border-border pb-1.5 text-xl font-semibold first:mt-0"
              >
                {children}
              </h2>
            );
          },
          h3: ({ children }) => {
            const id = nextHeadingId(children);
            return (
              <h3 id={id} className="mt-5 mb-2 scroll-mt-6 text-base font-semibold">
                {children}
              </h3>
            );
          },
          p: ({ children }) => <p className="my-2.5 first:mt-0 last:mb-0">{children}</p>,
          ul: ({ children, className }) => (
            <ul
              className={cn(
                'my-2.5 space-y-1',
                className?.includes('contains-task-list') ? 'list-none pl-0' : 'list-disc pl-6',
              )}
            >
              {children}
            </ul>
          ),
          ol: ({ children }) => <ol className="my-2.5 list-decimal space-y-1 pl-6">{children}</ol>,
          li: ({ children, className }) => (
            <li
              className={cn(
                'leading-6',
                className?.includes('task-list-item') && 'flex items-start gap-2',
              )}
            >
              {children}
            </li>
          ),
          input: ({ type, checked }) =>
            type === 'checkbox' ? (
              <span className="inline-flex h-6 shrink-0 items-center">
                <input
                  type="checkbox"
                  checked={Boolean(checked)}
                  readOnly
                  className="size-4 accent-primary"
                />
              </span>
            ) : null,
          blockquote: ({ children }) => {
            const text = extractText(children).trimStart();
            const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING)\]/i.exec(text);
            if (match) {
              const kind = match[1]!.toLowerCase() as KbCalloutKind;
              const style = CALLOUT_STYLES[kind];
              const Icon = style.Icon;
              const cleaned = Children.map(children, (child) => stripCalloutMarker(child));
              return (
                <div
                  data-kb-callout-view={kind}
                  className={cn(
                    'my-3.5 rounded-lg border border-border border-l-[3px] px-4 py-3',
                    style.border,
                    style.bg,
                  )}
                >
                  <div
                    className={cn(
                      'mb-1 flex items-center gap-1.5 text-xs font-semibold',
                      style.iconColor,
                    )}
                  >
                    <Icon className="size-3.5 shrink-0" />
                    <span>{style.label}</span>
                  </div>
                  <div className="text-sm text-foreground">{cleaned}</div>
                </div>
              );
            }
            return (
              <blockquote className="my-3 border-l-[3px] border-border pl-4 text-muted-foreground">
                {children}
              </blockquote>
            );
          },
          table: ({ children }) => (
            <div className="my-4 min-w-0 overflow-x-auto rounded-lg border border-border">
              <table className="w-full border-collapse text-sm">{children}</table>
            </div>
          ),
          th: ({ children }) => (
            <th className="border-b border-border bg-muted px-2.5 py-2 text-left text-xs font-semibold break-words text-foreground">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border-t border-border px-2.5 py-2 align-top break-words">{children}</td>
          ),
          pre: ({ children }) => <KbCodeBlock>{children}</KbCodeBlock>,
          code: ({ children, className }) =>
            className ? (
              <code className="font-mono text-xs">{children}</code>
            ) : (
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.88em]">
                {children}
              </code>
            ),
          hr: () => <hr className="my-5 border-border" />,
          a: ({ href, children }) => {
            if (!href) return <span>{children}</span>;
            const kbPageMatch = /^\/company\/kb\/pages\/([0-9a-f-]{36})$/i.exec(href);
            const isCardLink =
              /^\?cards=(task|letter|project|employee|messenger):[0-9a-f-]{36}$/i.test(href);
            const isAnchor = href.startsWith('#');
            const isInternal = Boolean(kbPageMatch) || isCardLink || isAnchor;
            return (
              <a
                href={href}
                target={isInternal ? undefined : '_blank'}
                rel={isInternal ? undefined : 'noopener noreferrer'}
                className="text-info underline underline-offset-2 hover:opacity-85"
                onClick={(event) => {
                  if (kbPageMatch && onNavigatePage) {
                    event.preventDefault();
                    onNavigatePage(kbPageMatch[1]!);
                    return;
                  }
                  if (isCardLink) {
                    event.preventDefault();
                    const [kind, id] = href.replace('?cards=', '').split(':');
                    if (kind && id) openCardViaBridge({ kind: kind as 'task', id });
                  }
                }}
              >
                {children}
              </a>
            );
          },
          img: ({ src, alt }) => {
            // Защита от трекинга и IDOR: рендерим ТОЛЬКО подтверждённые файлы этой статьи.
            if (!src || !attachmentByUrl.has(src)) return null;
            return (
              <img
                src={src}
                alt={alt ?? ''}
                loading="lazy"
                className="my-3 max-h-[32rem] max-w-full rounded-lg border border-border object-contain"
              />
            );
          },
        }}
      >
        {preparedMarkdown}
      </Markdown>
    </div>
  );
});
