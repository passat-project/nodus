import { useRef, type RefObject } from 'react';
import { Download, History, ListTree, Paperclip, Trash2, Upload, X } from 'lucide-react';
import {
  ErrorCode,
  errorMessages,
  extractMarkdownToc,
  KB_LIMITS,
  ui,
  type KbPageDetail,
  type UserStatus,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { formatListTimestamp } from '../../../shared/lib/format.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  DRAWER_WIDTH_OPACITY_TRANSITION,
  usePresenceValue,
} from '../../../shared/ui/panel/drawer-motion.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../shared/ui/user-deactivated-badge.js';
import { useKbPageFiles } from '../api/kb-queries.js';
import { KbRevisionsPanel } from './kb-revisions-panel.js';
import { scrollKbArticleToHeading } from './kb-space-overview.js';

const t = ui.kb;

export interface KbRightPanelProps {
  open: boolean;
  tab: 'toc' | 'revisions';
  page: KbPageDetail | null;
  /** Скролл-контейнер текущей статьи: исключает коллизии id в DOM и крутит именно статью (#1917). */
  articleRef?: RefObject<HTMLElement | null>;
  onTabChange: (tab: 'toc' | 'revisions') => void;
  onClose: () => void;
}

/**
 * Выдвижная правая колонка статьи БЗ (#1208):
 * обёртка смонтирована постоянно (`w-0` / `w-56` для плавного раскрытия без рывка, канон `nodus-ui-style`),
 * содержит оглавление TOC, метаданные и вложения статьи, а также историю версий с восстановлением.
 */
export function KbRightPanel({
  open,
  tab,
  page,
  articleRef,
  onTabChange,
  onClose,
}: KbRightPanelProps) {
  const isMobile = useIsMobile();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const visible = open && page !== null;
  // Удерживаем последнюю статью на время схлопывания ширины, чтобы при
  // закрытии панель не «лысела» пустой рамкой (#1266).
  const shownPage = usePresenceValue(visible ? page : null);

  const pageId = shownPage?.id ?? null;
  const { upload, remove } = useKbPageFiles(pageId ?? '');

  const toc = shownPage ? extractMarkdownToc(shownPage.contentMarkdown) : [];
  const canEdit =
    !isMobile && Boolean(shownPage?.access.canEdit && shownPage.status !== 'archived');

  const scrollToHeading = (slug: string) => {
    if (isMobile) {
      onClose();
      // На мобильном дожидаемся кадра закрытия шторки, чтобы снялся scroll-lock.
      requestAnimationFrame(() => scrollKbArticleToHeading(articleRef?.current ?? null, slug));
      return;
    }
    scrollKbArticleToHeading(articleRef?.current ?? null, slug);
  };

  const handleFilePicked = async (file: File) => {
    if (!pageId) return;
    if (file.size > KB_LIMITS.fileMaxBytes) {
      toast.error(errorMessages[ErrorCode.KB_FILE_TOO_LARGE]);
      return;
    }
    await upload.mutateAsync({ file });
    toast.success(t.fileUploaded);
  };

  const bodyContent = shownPage ? (
    <div className="flex h-full flex-col">
      {!isMobile ? (
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-2.5">
          <div className="flex items-center gap-1 rounded-lg bg-muted p-0.5 text-xs">
            <button
              type="button"
              onClick={() => onTabChange('toc')}
              className={cn(
                'flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors',
                tab === 'toc'
                  ? 'bg-segmented-active text-segmented-active-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <ListTree className="size-3.5" />
              {t.toc}
            </button>
            <button
              type="button"
              onClick={() => onTabChange('revisions')}
              className={cn(
                'flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors',
                tab === 'revisions'
                  ? 'bg-segmented-active text-segmented-active-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <History className="size-3.5" />
              <span className="tabular-nums">v{shownPage.version}</span>
            </button>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.common.close}
            className="size-7"
            onClick={onClose}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ) : null}

      <div className={cn('min-h-0 flex-1 overflow-y-auto', isMobile ? 'p-4' : 'p-3')}>
        {tab === 'toc' || isMobile ? (
          <div className="space-y-5">
            <div>
              {!isMobile ? <NodeLabel label={t.toc} className="mb-2" /> : null}
              {toc.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t.tocEmpty}</p>
              ) : (
                <nav className="space-y-1">
                  {toc.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => scrollToHeading(entry.id)}
                      style={{ paddingLeft: `${(entry.level - 1) * 10}px` }}
                      className={cn(
                        'block w-full text-left leading-snug text-muted-foreground transition-colors hover:text-foreground',
                        isMobile ? 'py-2 text-sm' : 'py-0.5 text-xs',
                      )}
                    >
                      {entry.title}
                    </button>
                  ))}
                </nav>
              )}
            </div>

            <div className="space-y-2.5 border-t border-border pt-4">
              <NodeLabel label={t.infoPanel} />
              {shownPage.author ? (
                <MetaPerson
                  label={t.author}
                  name={shownPage.author.displayName}
                  avatarUrl={shownPage.author.avatarUrl}
                  status={shownPage.author.status}
                />
              ) : null}
              {shownPage.updatedBy ? (
                <MetaPerson
                  label={t.updatedBy}
                  name={shownPage.updatedBy.displayName}
                  avatarUrl={shownPage.updatedBy.avatarUrl}
                  status={shownPage.updatedBy.status}
                  extra={formatListTimestamp(shownPage.updatedAt)}
                />
              ) : null}
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">{t.version}</span>
                <span className="font-mono tabular-nums">v{shownPage.version}</span>
              </div>
            </div>

            <div className="space-y-2.5 border-t border-border pt-4">
              <NodeLabel label={t.attachments} />
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void handleFilePicked(file);
                }}
              />
              {shownPage.attachments.length > 0 ? (
                <div className="space-y-1.5">
                  {shownPage.attachments.map((att) => (
                    <div
                      key={att.fileId}
                      className="group flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2 py-1.5 text-xs"
                    >
                      <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                      <a
                        href={att.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-w-0 flex-1 truncate hover:underline"
                      >
                        {att.name}
                      </a>
                      <a
                        href={att.url}
                        download={att.name}
                        aria-label={att.name}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <Download className="size-3.5" />
                      </a>
                      {canEdit ? (
                        <button
                          type="button"
                          aria-label={t.removeAttachment}
                          onClick={() => remove.mutate(att.fileId)}
                          className="text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:text-danger"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : !canEdit ? (
                <p className="text-xs text-muted-foreground">{t.attachmentsEmpty}</p>
              ) : null}
              {canEdit ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 w-full justify-center gap-1.5 text-xs"
                  disabled={upload.isPending}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className="size-3.5" />
                  {t.uploadFile}
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <KbRevisionsPanel
            page={shownPage}
            active={visible && tab === 'revisions'}
            canEdit={canEdit}
          />
        )}
      </div>
    </div>
  ) : null;

  if (isMobile) {
    return (
      <AdaptiveSheet
        open={visible}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        title={ui.mobile.kb.outline}
        noBodyScroll
      >
        {bodyContent}
      </AdaptiveSheet>
    );
  }

  return (
    <aside
      aria-hidden={!visible}
      inert={!visible}
      className={cn(
        'flex h-full shrink-0 flex-col overflow-hidden border-l border-border bg-card',
        DRAWER_WIDTH_OPACITY_TRANSITION,
        visible ? 'w-56 opacity-100' : 'w-0 border-l-0 opacity-0',
      )}
    >
      {shownPage ? <div className="flex h-full w-56 flex-col">{bodyContent}</div> : null}
    </aside>
  );
}

/** Строка метаданных с аватаром сотрудника в правой панели. */
function MetaPerson({
  label,
  name,
  avatarUrl,
  status,
  extra,
}: {
  label: string;
  name: string;
  avatarUrl: string | null;
  status?: UserStatus;
  extra?: string;
}) {
  return (
    <div className="space-y-1 text-xs">
      <div className="text-muted-foreground">{label}</div>
      <div className="flex flex-wrap items-center gap-1.5">
        <PersonAvatar name={name} avatarUrl={avatarUrl} className="size-5 shrink-0" />
        <span className="min-w-0 leading-5 font-medium text-foreground">{name}</span>
        <UserDeactivatedBadge status={status} />
      </div>
      {extra ? <div className="text-[11px] text-muted-foreground tabular-nums">{extra}</div> : null}
    </div>
  );
}
