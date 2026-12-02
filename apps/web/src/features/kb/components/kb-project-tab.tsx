import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { BookOpen, ExternalLink, Link2, Plus, Unlink } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import {
  useCreateKbSpace,
  useKbSpaces,
  useProjectKb,
  useProjectKbLinks,
} from '../api/kb-queries.js';
import { KbSpaceWorkspace } from './kb-space-workspace.js';

const t = ui.kb;

/**
 * Вкладка «База знаний» внутри карточки проекта (#1208):
 * показывает собственную проектную БЗ 1-к-1 (или кнопку её создания) и подключённые
 * корпоративные справочники с переключением прямо на месте без перехода со страницы проекта.
 */
export function KbProjectTab({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const { data, isLoading } = useProjectKb(projectId);
  const { data: corporateSpaces } = useKbSpaces({ kind: 'corporate' });
  const createSpace = useCreateKbSpace();
  const { link, unlink } = useProjectKbLinks(projectId);

  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);

  if (isLoading || !data) {
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const allSpaces = [...(data.ownSpace ? [data.ownSpace] : []), ...data.linkedSpaces];
  const resolvedSpaceId =
    activeSpaceId && allSpaces.some((s) => s.id === activeSpaceId)
      ? activeSpaceId
      : (allSpaces[0]?.id ?? null);

  const linkedIds = new Set(data.linkedSpaces.map((s) => s.id));
  const linkableCorporate = (corporateSpaces?.items ?? []).filter(
    (s) => !s.archivedAt && !linkedIds.has(s.id),
  );

  const handleCreateOwnSpace = async () => {
    const created = await createSpace.mutateAsync({
      kind: 'project',
      projectId,
      description: '',
      icon: 'folder-kanban',
      tone: 2,
      readMode: 'all',
      editMode: 'restricted',
      projectEditMode: 'participants',
    });
    setActiveSpaceId(created.id);
    setSelectedPageId(null);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {data.ownSpace ? (
            <button
              type="button"
              onClick={() => {
                if (resolvedSpaceId === data.ownSpace!.id) return;
                if (workspaceDirty && !window.confirm(t.unsavedConfirm)) return;
                setWorkspaceDirty(false);
                setActiveSpaceId(data.ownSpace!.id);
                setSelectedPageId(null);
              }}
              className={cn(
                'flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                resolvedSpaceId === data.ownSpace.id
                  ? 'bg-segmented-active text-segmented-active-foreground'
                  : 'bg-muted text-muted-foreground hover:text-foreground',
              )}
            >
              <BookOpen className="size-3.5" />
              {data.ownSpace.name}
            </button>
          ) : null}

          {data.linkedSpaces.map((linked) => (
            <div
              key={linked.id}
              className={cn(
                'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition-colors',
                resolvedSpaceId === linked.id
                  ? 'bg-segmented-active text-segmented-active-foreground'
                  : 'bg-muted text-muted-foreground hover:text-foreground',
              )}
            >
              <button
                type="button"
                onClick={() => {
                  if (resolvedSpaceId === linked.id) return;
                  if (workspaceDirty && !window.confirm(t.unsavedConfirm)) return;
                  setWorkspaceDirty(false);
                  setActiveSpaceId(linked.id);
                  setSelectedPageId(null);
                }}
                className="flex items-center gap-1"
              >
                <Link2 className="size-3" />
                {linked.name}
              </button>
              {data.canManageProjectKb ? (
                <button
                  type="button"
                  title={t.unlinkSpace}
                  aria-label={t.unlinkSpace}
                  onClick={() => unlink.mutate(linked.id)}
                  className="ml-0.5 rounded p-0.5 hover:bg-background/40"
                >
                  <Unlink className="size-3" />
                </button>
              ) : null}
            </div>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          {data.canManageProjectKb ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => setLinkDialogOpen(true)}
            >
              <Link2 className="mr-1 size-3.5" />
              {t.linkSpaceButton}
            </Button>
          ) : null}
          {resolvedSpaceId ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={() =>
                void navigate({
                  to: '/kb/spaces/$spaceId',
                  params: { spaceId: resolvedSpaceId },
                })
              }
            >
              <ExternalLink className="mr-1 size-3.5" />
              {t.openFullModule}
            </Button>
          ) : null}
        </div>
      </div>

      {resolvedSpaceId ? (
        <div className="min-h-0 flex-1">
          <KbSpaceWorkspace
            key={resolvedSpaceId}
            spaceId={resolvedSpaceId}
            selectedPageId={selectedPageId}
            onSelectPage={setSelectedPageId}
            onDirtyChange={setWorkspaceDirty}
            embedded
          />
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <BookOpen className="mb-3 size-10 text-muted-foreground/50" />
          <h3 className="text-base font-semibold text-foreground">{t.emptyProjectKbTitle}</h3>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">{t.emptyProjectKbHint}</p>
          {data.canManageProjectKb ? (
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={createSpace.isPending}
                onClick={() => void handleCreateOwnSpace()}
              >
                <Plus className="mr-1.5 size-4" />
                {t.createProjectSpace}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setLinkDialogOpen(true)}
              >
                <Link2 className="mr-1.5 size-4" />
                {t.linkSpaceButton}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <Dialog open={linkDialogOpen} onOpenChange={setLinkDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t.linkSpaceDialogTitle}</DialogTitle>
          </DialogHeader>
          {linkableCorporate.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">{t.linkSpaceEmpty}</p>
          ) : (
            <div className="space-y-1.5 py-2">
              {linkableCorporate.map((space) => (
                <button
                  key={space.id}
                  type="button"
                  disabled={link.isPending}
                  onClick={() => {
                    void link.mutateAsync(space.id).then(() => {
                      setLinkDialogOpen(false);
                      setActiveSpaceId(space.id);
                      setSelectedPageId(null);
                    });
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-border px-3 py-2 text-left text-sm transition-colors hover:bg-accent/50"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-foreground">{space.name}</div>
                    {space.description ? (
                      <div className="truncate text-xs text-muted-foreground">
                        {space.description}
                      </div>
                    ) : null}
                  </div>
                  <Plus className="ml-2 size-4 shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
