import Markdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import type { DashboardWidget } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

type MarkdownConfig = Extract<DashboardWidget, { kind: 'markdown' }>;

/**
 * Текстовый Markdown-виджет (#1466): пояснения, KPI-легенда или разделитель секций.
 * HTML-теги вычищаются `rehype-sanitize` (защита от XSS).
 */
export function MarkdownWidget({ widget }: { widget: MarkdownConfig }) {
  const isSectionHeader = widget.variant === 'section_header';

  return (
    <div
      className={cn(
        'h-full overflow-y-auto text-sm leading-relaxed text-foreground/90',
        isSectionHeader && 'flex flex-col justify-center',
        '[&_a]:text-primary [&_a]:underline [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-medium [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-1.5 [&_p:last-child]:mb-0 [&_ul]:list-disc [&_ul]:pl-5',
      )}
    >
      <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
        {widget.body}
      </Markdown>
    </div>
  );
}
