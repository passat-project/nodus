import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { BookOpen, Link2, Plus } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { Skeleton } from '@nodus/ui/components/skeleton';

import {
  useCreateKbSpace,
  useKbSpaces,
  useProjectKb,
  useProjectKbLinks,
} from '../api/kb-queries.js';
import { isKbNotFoundOrForbidden, KbErrorState } from './kb-error-state.js';
import { KbProjectSpaceSwitcher } from './kb-space-switcher.js';
import { KbSpaceWorkspace } from './kb-space-workspace.js';

const t = ui.kb;

/**
 * Вкладка «База знаний» внутри карточки проекта (#1208):
 * рендерит рабочую зону без лишней верхней полосы чипов — выбор собственной базы проекта,
 * подключённых справочников, настройки базы и переход в полный раздел объединены в компактный
 * переключатель в начале хлебных крошек шапки `h-14` (56px).
 */
export function KbProjectTab({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const { data, isLoading, isError, error, refetch } = useProjectKb(projectId);
  const { data: corporateSpaces } = useKbSpaces({ kind: 'corporate' });
  const createSpace = useCreateKbSpace();
  const { link, unlink } = useProjectKbLinks(projectId);

  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);

  if (isError && (!data || isKbNotFoundOrForbidden(error))) {
    return (
      <KbErrorState
        error={error}
        notFoundTitle={t.spaceNotFoundTitle}
        notFoundHint={t.spaceNotFoundHint}
        onRetry={() => void refetch()}
      />
    );
  }

  if (isLoading || !data) {
    return (
      <div className="space-y-3 p-4 md:p-6">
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

  /** Переключает отображаемую базу во вкладке проекта с подтверждением при несохранённых правках. */
  const handleSelectSpace = (spaceId: string) => {
    if (resolvedSpaceId === spaceId) return;
    if (workspaceDirty && !window.confirm(t.unsavedConfirm)) return;
    setWorkspaceDirty(false);
    setActiveSpaceId(spaceId);
    setSelectedPageId(null);
  };

  /** Создаёт собственную базу знаний проекта 1-к-1 и сразу открывает её во вкладке. */
  const handleCreateOwnSpace = async () => {
    if (workspaceDirty && !window.confirm(t.unsavedConfirm)) return;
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
    setWorkspaceDirty(false);
    setActiveSpaceId(created.id);
    setSelectedPageId(null);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      {resolvedSpaceId ? (
        <div className="min-h-0 flex-1">
          <KbSpaceWorkspace
            key={resolvedSpaceId}
            spaceId={resolvedSpaceId}
            selectedPageId={selectedPageId}
            onSelectPage={setSelectedPageId}
            onDirtyChange={setWorkspaceDirty}
            embedded
            renderSpaceSwitcher={({ canManage: canManageCurrent, onOpenSettings }) => (
              <KbProjectSpaceSwitcher
                ownSpace={data.ownSpace}
                linkedSpaces={data.linkedSpaces}
                activeSpaceId={resolvedSpaceId}
                canManage={data.canManageProjectKb}
                canManageSpace={canManageCurrent}
                creatingOwn={createSpace.isPending}
                onSelectSpace={handleSelectSpace}
                onCreateOwnSpace={() => void handleCreateOwnSpace()}
                onOpenLinkDialog={() => setLinkDialogOpen(true)}
                onUnlinkSpace={(spaceId) => {
                  if (
                    spaceId === resolvedSpaceId &&
                    workspaceDirty &&
                    !window.confirm(t.unsavedConfirm)
                  ) {
                    return;
                  }
                  unlink.mutate(spaceId, {
                    onSuccess: () => {
                      if (spaceId === resolvedSpaceId) setWorkspaceDirty(false);
                    },
                  });
                }}
                onOpenSpaceSettings={onOpenSettings}
                onOpenFullModule={() => {
                  if (workspaceDirty && !window.confirm(t.unsavedConfirm)) return;
                  setWorkspaceDirty(false);
                  void navigate({
                    to: '/company/kb/spaces/$spaceId',
                    params: { spaceId: resolvedSpaceId },
                  });
                }}
              />
            )}
          />
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center p-4 text-center md:p-8">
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
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t.linkSpaceDialogTitle}</DialogTitle>
          </DialogHeader>
          {linkableCorporate.length === 0 ? (
            <p data-mobile-form-body="" className="py-4 text-sm text-muted-foreground">
              {t.linkSpaceEmpty}
            </p>
          ) : (
            <div data-mobile-form-body="" className="space-y-1.5 py-2">
              {linkableCorporate.map((space) => (
                <button
                  key={space.id}
                  type="button"
                  disabled={link.isPending}
                  onClick={() => {
                    if (workspaceDirty && !window.confirm(t.unsavedConfirm)) return;
                    void link.mutateAsync(space.id).then(() => {
                      setWorkspaceDirty(false);
                      setLinkDialogOpen(false);
                      setActiveSpaceId(space.id);
                      setSelectedPageId(null);
                    });
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-border px-3 py-2 text-left text-sm transition-colors hover:bg-accent/50"
                >
                  <div className="min-w-0">
                    <div className="leading-snug font-medium text-foreground">{space.name}</div>
                    {space.description ? (
                      <div className="line-clamp-2 text-xs text-muted-foreground">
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
