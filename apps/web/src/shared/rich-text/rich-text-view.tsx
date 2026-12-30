import { Children, lazy, memo, Suspense, useCallback, useMemo, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { isRichTextColor, RICH_TEXT_COLORS, type RichTextColor } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../lib/card-bridge.js';
import { handleRichTextCopy } from './rich-text-clipboard.js';
import { escapeRichTextMarkers } from './rich-text-markdown-escape.js';
import { remarkNodusRichText } from './remark-nodus-rich-text.js';
import './rich-text.css';

/** Ленивая обёртка таблиц: не раздувает стартовый чанк для сообщений без таблиц. */
const LazyRichTextTable = lazy(() =>
  import('./rich-text-table.js').then((m) => ({ default: m.RichTextTable })),
);

/**
 * Строгая схема санитайзера rehype-sanitize (ADR-0063, #720):
 * расширяет GitHub defaultSchema ТОЛЬКО безопасными атрибутами наших расширений
 * (`data-rt-color`, `data-rt-bg`, `data-rt-u`, `data-rt-mention-id`, `data-rt-mention-label`).
 * Inline `style`, сырой HTML (`rehype-raw` отсутствует) и опасные URL-схемы заблокированы.
 */
export const NODUS_RICH_TEXT_SANITIZE_SCHEMA: typeof defaultSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'u', 'mark'],
  attributes: {
    ...defaultSchema.attributes,
    span: [
      ...(defaultSchema.attributes?.span ?? []),
      ['dataRtColor', ...RICH_TEXT_COLORS],
      'dataRtMentionId',
      'dataRtMentionLabel',
    ],
    mark: [...(defaultSchema.attributes?.mark ?? []), ['dataRtBg', ...RICH_TEXT_COLORS]],
    u: [...(defaultSchema.attributes?.u ?? []), 'dataRtU'],
  },
};

/** Регулярка внутренней ссылки-карточки в rich-text (`?cards=kind:<uuid>`). */
const CARD_LINK_HREF_RE = /^\?cards=(task|letter|project|employee|messenger):[0-9a-f-]{36}$/i;

export interface RichTextViewProps {
  /** Исходный текст в расширенном безопасном Markdown Nodus. */
  markdown: string;
  /** Плотность типографики: chat (пузырь/пост), card (описание/результат задачи, проекта), article (.md). */
  density?: 'chat' | 'card' | 'article';
  /** Превращать одиночный `\n` в перенос строки (по умолчанию true для chat/card). */
  breaks?: boolean;
  /** Рендерить токены `@[Имя](user:uuid|all)` через `renderMention`. */
  enableMentions?: boolean;
  /** Кастомный рендерер чипа упоминания (например, `MentionChip` в чате). */
  renderMention?: (id: string, label: string) => ReactNode;
  /** Кастомный инлайн-рендерер автоссылок (например, инлайн-ссылка на задачу/письмо в чате). */
  renderAutoLink?: (href: string, label: string) => ReactNode | null;
  /** Дополнительный CSS-класс корневого контейнера. */
  className?: string;
}

/** Строгий белый список допустимых URL-схем и внутренних ссылок Nodus (security-ревью #720). */
const SAFE_URL_RE = /^(?:https?:\/\/|mailto:|tel:|\/(?![/\\]|%5c|%2f)|\?cards=|#)/i;

/** Безопасная проверка и нормализация URL (отсекает irc/xmpp/javascript/data/file/tauri/protocol-relative). */
function safeUrlTransform(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || !SAFE_URL_RE.test(trimmed)) return '';
  return trimmed;
}

/**
 * Единый безопасный рендерер расширенного Markdown Nodus (ADR-0063, #720).
 * Строит React-дерево напрямую без `dangerouslySetInnerHTML` и без `rehype-raw`.
 * Внешние изображения (`<img>`) не автозагружаются (защита от трекинга и эксфильтрации).
 */
export const RichTextView = memo(function RichTextView({
  markdown,
  density = 'card',
  breaks,
  enableMentions = false,
  renderMention,
  renderAutoLink,
  className,
}: RichTextViewProps) {
  const effectiveBreaks = breaks ?? density !== 'article';
  const isChat = density === 'chat';
  const markerProfile = isChat ? 'chat' : density === 'card' ? 'document' : null;
  const renderedMarkdown = useMemo(
    () => (markerProfile ? escapeRichTextMarkers(markdown, markerProfile) : markdown),
    [markdown, markerProfile],
  );

  const remarkPlugins = useMemo(
    () => [
      remarkGfm,
      [remarkNodusRichText, { enableMentions, breaks: effectiveBreaks }] as [
        typeof remarkNodusRichText,
        { enableMentions: boolean; breaks: boolean },
      ],
    ],
    [enableMentions, effectiveBreaks],
  );

  const rehypePlugins = useMemo(
    () => [
      [rehypeSanitize, NODUS_RICH_TEXT_SANITIZE_SCHEMA] as [
        typeof rehypeSanitize,
        typeof NODUS_RICH_TEXT_SANITIZE_SCHEMA,
      ],
    ],
    [],
  );

  const handleLinkClick = useCallback(
    (href: string, event: React.MouseEvent<HTMLAnchorElement>) => {
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      if (CARD_LINK_HREF_RE.test(href)) {
        event.preventDefault();
        const [kind, id] = href.replace('?cards=', '').split(':');
        if (kind && id) openCardViaBridge({ kind: kind as 'task', id });
      }
    },
    [],
  );

  const components = useMemo(
    () => ({
      p: ({ children }: { children?: ReactNode }) => (
        <p className={isChat ? 'my-0 max-w-[38rem] [&+&]:mt-1' : 'my-1.5 first:mt-0 last:mb-0'}>
          {children}
        </p>
      ),
      h1: ({ children }: { children?: ReactNode }) => (
        <h1
          className={
            isChat
              ? 'my-1 text-base font-semibold first:mt-0'
              : 'mt-4 mb-2 text-xl font-semibold first:mt-0'
          }
        >
          {children}
        </h1>
      ),
      h2: ({ children }: { children?: ReactNode }) => (
        <h2
          className={
            isChat
              ? 'my-1 text-[15px] font-semibold first:mt-0'
              : 'mt-3.5 mb-1.5 text-lg font-semibold first:mt-0'
          }
        >
          {children}
        </h2>
      ),
      h3: ({ children }: { children?: ReactNode }) => (
        <h3
          className={
            isChat
              ? 'my-0.5 text-[15px] font-semibold first:mt-0'
              : 'mt-3 mb-1 text-base font-semibold first:mt-0'
          }
        >
          {children}
        </h3>
      ),
      ul: ({ children, className: ulClass }: { children?: ReactNode; className?: string }) => (
        <ul
          className={cn(
            isChat ? 'my-1 max-w-[38rem] space-y-0.5' : 'my-1.5 space-y-1',
            ulClass?.includes('contains-task-list') ? 'list-none pl-0' : 'list-disc pl-5',
          )}
        >
          {children}
        </ul>
      ),
      ol: ({ children, start }: { children?: ReactNode; start?: number }) => (
        <ol
          start={start}
          className={cn(
            'list-decimal pl-5',
            isChat ? 'my-1 max-w-[38rem] space-y-0.5' : 'my-1.5 space-y-1',
          )}
        >
          {children}
        </ol>
      ),
      li: ({ children, className: liClass }: { children?: ReactNode; className?: string }) => (
        <li className={cn(liClass?.includes('task-list-item') && 'flex items-start gap-1.5')}>
          {children}
        </li>
      ),
      input: ({ type, checked }: { type?: string; checked?: boolean }) =>
        type === 'checkbox' ? (
          <span className="mt-0.5 inline-flex shrink-0 items-center">
            <input
              type="checkbox"
              checked={Boolean(checked)}
              readOnly
              className="size-3.5 accent-primary"
            />
          </span>
        ) : null,
      blockquote: ({ children }: { children?: ReactNode }) => (
        <blockquote
          className={cn(
            'border-l-2 border-border pl-2.5 text-muted-foreground',
            'group-data-[variant=default]/bubble:border-bubble-out-accent/50 group-data-[variant=default]/bubble:text-bubble-out-foreground/85',
            isChat ? 'my-1 max-w-[38rem]' : 'my-2 border-l-[3px] pl-3',
          )}
        >
          {children}
        </blockquote>
      ),
      code: ({ children, className: codeClass }: { children?: ReactNode; className?: string }) =>
        codeClass ? (
          <code className="font-mono text-[13px]">{children}</code>
        ) : (
          <code
            className={cn(
              'rounded bg-muted px-1 py-0.5 font-mono text-[0.88em]',
              'group-data-[variant=default]/bubble:bg-bubble-out-accent/15',
            )}
          >
            {children}
          </code>
        ),
      pre: ({ children }: { children?: ReactNode }) => (
        <pre
          className={cn(
            'max-w-full overflow-x-auto rounded-md border border-border bg-muted/75 px-2.5 py-2 text-[13px]',
            'group-data-[variant=default]/bubble:border-bubble-out-accent/25 group-data-[variant=default]/bubble:bg-bubble-out-accent/10',
            isChat ? 'my-1.5' : 'my-2.5',
          )}
        >
          {children}
        </pre>
      ),
      table: ({ children }: { children?: ReactNode }) => (
        <Suspense
          fallback={
            <div
              data-slot="rt-table"
              className={cn('rt-table-frame my-1.5 overflow-x-auto', !isChat && 'my-2.5')}
            >
              <table className="rt-table w-max min-w-full border-collapse text-[13px]">
                {children}
              </table>
            </div>
          }
        >
          <LazyRichTextTable isChat={isChat}>{children}</LazyRichTextTable>
        </Suspense>
      ),
      th: ({ children }: { children?: ReactNode }) => <th className="rt-table-th">{children}</th>,
      td: ({ children }: { children?: ReactNode }) => <td className="rt-table-td">{children}</td>,
      hr: () => <hr className={isChat ? 'my-1.5 border-border' : 'my-3 border-border'} />,
      a: ({ href, children }: { href?: string; children?: ReactNode }) => {
        if (!href) return <span>{children}</span>;
        if (renderAutoLink && typeof children === 'string') {
          const custom = renderAutoLink(href, children);
          if (custom !== null && custom !== undefined) return <>{custom}</>;
        }
        const isInternal =
          href.startsWith('?cards=') || href.startsWith('/') || href.startsWith('#');
        const isCardLink = CARD_LINK_HREF_RE.test(href);
        return (
          <a
            href={href}
            target={isInternal ? undefined : '_blank'}
            rel={isInternal ? undefined : 'noopener noreferrer'}
            data-link-handled={isCardLink ? 'self' : undefined}
            title={href}
            onClick={(event) => handleLinkClick(href, event)}
            className={cn(
              'wrap-anywhere text-info underline underline-offset-2 hover:opacity-85',
              'group-data-[variant=default]/bubble:text-bubble-out-foreground',
            )}
          >
            {children}
          </a>
        );
      },
      // Защита от трекинга/эксфильтрации (ADR-0045): внешние картинки не рендерятся.
      img: () => null,
      u: ({ children }: { children?: ReactNode }) => <u data-rt-u="">{children}</u>,
      mark: (props: { children?: ReactNode; 'data-rt-bg'?: string }) => {
        const rawTone = props['data-rt-bg'];
        const tone: RichTextColor = rawTone && isRichTextColor(rawTone) ? rawTone : 'yellow';
        return <mark data-rt-bg={tone}>{props.children}</mark>;
      },
      span: (props: {
        children?: ReactNode;
        'data-rt-color'?: string;
        'data-rt-mention-id'?: string;
        'data-rt-mention-label'?: string;
      }) => {
        const mentionId = props['data-rt-mention-id'];
        if (mentionId && renderMention) {
          const label = props['data-rt-mention-label'] ?? '';
          return <>{renderMention(mentionId, label)}</>;
        }
        const rawTone = props['data-rt-color'];
        if (rawTone && isRichTextColor(rawTone)) {
          return <span data-rt-color={rawTone}>{props.children}</span>;
        }
        return <span>{Children.toArray(props.children)}</span>;
      },
    }),
    [handleLinkClick, isChat, renderAutoLink, renderMention],
  );

  return (
    <div
      onCopy={(event) => handleRichTextCopy(event, event.currentTarget)}
      className={cn(
        'min-w-0 wrap-anywhere',
        isChat
          ? 'leading-tight'
          : density === 'article'
            ? 'text-[15px] leading-[1.68]'
            : 'text-sm leading-relaxed',
        className,
      )}
    >
      <Markdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        urlTransform={safeUrlTransform}
        components={components}
      >
        {renderedMarkdown}
      </Markdown>
    </div>
  );
});
