import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { ui, type KbPageDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { toast } from 'sonner';

import { formatListTimestamp } from '../../../shared/lib/format.js';
import { useKbRevision, useKbRevisions, useRestoreKbRevision } from '../api/kb-queries.js';
import { KbMarkdownView } from './kb-markdown-view.js';

const t = ui.kb;

/**
 * Список версий статьи и диалог предпросмотра/восстановления ревизии (#1208).
 * Вынесены из `kb-right-panel.tsx` по правилу I5 (≤ 300 строк).
 */
export function KbRevisionsPanel({
  page,
  active,
  canEdit,
}: {
  page: KbPageDetail;
  active: boolean;
  canEdit: boolean;
}) {
  const [previewVersion, setPreviewVersion] = useState<number | null>(null);
  const {
    data: revisions,
    isLoading: revisionsLoading,
    isError: revisionsError,
    refetch: refetchRevisions,
  } = useKbRevisions(page.id, active);
  const {
    data: previewRevision,
    isLoading: previewLoading,
    isError: previewError,
    refetch: refetchPreview,
  } = useKbRevision(page.id, previewVersion);
  const restoreRevision = useRestoreKbRevision(page.id);

  const handleRestore = async (version: number) => {
    await restoreRevision.mutateAsync({ version, expectedVersion: page.version });
    setPreviewVersion(null);
    toast.success(t.revisionRestored);
  };

  return (
    <>
      <div className="space-y-2">
        <NodeLabel label={t.revisionsTitle} />
        {revisionsLoading ? (
          <p className="text-xs text-muted-foreground">{t.revisionsLoading}</p>
        ) : revisionsError ? (
          <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-2.5 text-xs text-muted-foreground">
            <p>{t.revisionsLoadError}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void refetchRevisions()}
            >
              {t.retryLoad}
            </Button>
          </div>
        ) : !revisions || revisions.items.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t.revisionsEmpty}</p>
        ) : (
          revisions.items.map((rev) => (
            <button
              key={rev.id}
              type="button"
              onClick={() => setPreviewVersion(rev.version)}
              className="flex w-full flex-col gap-0.5 rounded-lg border border-border bg-muted/30 px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent/50"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold tabular-nums">v{rev.version}</span>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {formatListTimestamp(rev.createdAt)}
                </span>
              </div>
              <span className="truncate font-medium text-foreground">{rev.title}</span>
              {rev.author ? (
                <span className="truncate text-[11px] text-muted-foreground">
                  {rev.author.displayName}
                </span>
              ) : null}
              {rev.changeNote ? (
                <span className="line-clamp-2 text-[11px] text-muted-foreground">
                  {rev.changeNote}
                </span>
              ) : null}
            </button>
          ))
        )}
      </div>

      <Dialog
        open={previewVersion !== null}
        onOpenChange={(next) => !next && setPreviewVersion(null)}
      >
        <DialogContent className="max-h-[82vh] max-w-3xl overflow-hidden">
          <DialogHeader>
            <DialogTitle>
              {t.revisionPreview}: v{previewVersion}
              {previewRevision ? ` — ${previewRevision.title}` : ''}
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[55vh] overflow-y-auto rounded-lg border border-border bg-card p-4">
            {previewLoading ? (
              <p className="text-xs text-muted-foreground">{t.revisionsLoading}</p>
            ) : previewError ? (
              <div className="space-y-2 text-xs text-muted-foreground">
                <p>{t.revisionPreviewError}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void refetchPreview()}
                >
                  {t.retryLoad}
                </Button>
              </div>
            ) : previewRevision ? (
              <KbMarkdownView
                markdown={previewRevision.contentMarkdown}
                attachments={page.attachments}
                followUrlHash={false}
              />
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setPreviewVersion(null)}>
              {ui.common.close}
            </Button>
            {canEdit &&
            previewVersion !== null &&
            previewVersion !== page.version &&
            Boolean(previewRevision) &&
            !previewError &&
            !previewLoading ? (
              <Button
                type="button"
                disabled={restoreRevision.isPending}
                onClick={() => void handleRestore(previewVersion)}
              >
                <RotateCcw className="mr-1.5 size-4" />
                {t.revisionRestore}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
