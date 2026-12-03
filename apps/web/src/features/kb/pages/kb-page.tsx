import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { BookOpen, Plus } from 'lucide-react';
import { Permission, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useAuthStore } from '../../../shared/auth-store.js';
import { useKbPage, useKbSpaces } from '../api/kb-queries.js';
import { KbSpaceDialog } from '../components/kb-space-dialog.js';
import { KbSpaceSwitcher } from '../components/kb-space-switcher.js';
import { KbSpaceWorkspace } from '../components/kb-space-workspace.js';

const t = ui.kb;

/**
 * Главная страница раздела «База знаний» (`/kb`, `/kb/spaces/:spaceId`, `/kb/pages/:pageId`) (#1208).
 *
 * Левая панель дерева в стиле Мессенджера (`h-14` с поиском, фильтром и `+`) и выпадающий
 * переключатель баз знаний (`KbSpaceSwitcher`) в начале хлебных крошек шапки оставляют максимум
 * ширины статье, редактору Tiptap и выдвижной правой панели оглавления.
 */
export function KbPage() {
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as { spaceId?: string; pageId?: string };
  const [createOpen, setCreateOpen] = useState(false);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  /** Последняя известная база знаний: удерживает левое дерево от сброса на первую базу при загрузке новой статьи (#1215). */
  const [lastSpaceId, setLastSpaceId] = useState<string | null>(null);

  const canCreateSpace = useAuthStore((s) =>
    Boolean(
      s.user?.permissions?.includes(Permission.KB_SPACE_CREATE) ||
      s.user?.permissions?.includes(Permission.KB_MANAGE_ALL),
    ),
  );

  const { data: spacesData, isLoading: spacesLoading } = useKbSpaces();
  const {
    data: directPage,
    isLoading: directPageLoading,
    isError: directPageError,
  } = useKbPage(params.pageId ?? null);

  const spaces = useMemo(() => spacesData?.items ?? [], [spacesData?.items]);
  const corporateSpaces = useMemo(() => spaces.filter((s) => s.kind === 'corporate'), [spaces]);
  const projectSpaces = useMemo(() => spaces.filter((s) => s.kind === 'project'), [spaces]);

  /** Явно определённая база: из загруженной статьи или из URL `/kb/spaces/$spaceId`. */
  const resolvedSpaceId =
    directPage?.spaceId ??
    (params.spaceId && spaces.some((s) => s.id === params.spaceId) ? params.spaceId : null);

  useEffect(() => {
    if (resolvedSpaceId) setLastSpaceId(resolvedSpaceId);
  }, [resolvedSpaceId]);

  const rememberedSpaceId =
    lastSpaceId && spaces.some((s) => s.id === lastSpaceId) ? lastSpaceId : null;
  /** При холодном открытии прямой ссылки `/kb/pages/$pageId` ждём ответ, не подсовывая дерево первой базы. */
  const waitingInitialDirectPage = Boolean(
    params.pageId && !resolvedSpaceId && !rememberedSpaceId && directPageLoading,
  );

  // Определяем активную базу: текущая статья → URL spaceId → последняя открытая база → первая доступная.
  const activeSpaceId = waitingInitialDirectPage
    ? null
    : (resolvedSpaceId ??
      rememberedSpaceId ??
      corporateSpaces[0]?.id ??
      projectSpaces[0]?.id ??
      null);

  const selectedPageId = params.pageId ?? null;

  const handleSelectSpace = (spaceId: string) => {
    if (spaceId === activeSpaceId) return;
    if (workspaceDirty && !window.confirm(t.unsavedConfirm)) return;
    setWorkspaceDirty(false);
    setLastSpaceId(spaceId);
    void navigate({ to: '/kb/spaces/$spaceId', params: { spaceId } });
  };

  const handleSelectPage = (pageId: string | null) => {
    if (!pageId) {
      if (activeSpaceId) {
        void navigate({ to: '/kb/spaces/$spaceId', params: { spaceId: activeSpaceId } });
      } else {
        void navigate({ to: '/kb' });
      }
      return;
    }
    void navigate({ to: '/kb/pages/$pageId', params: { pageId } });
  };

  if (params.pageId && directPageError) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-card p-8 text-center">
        <BookOpen className="mb-3 size-10 text-muted-foreground/50" />
        <h2 className="text-lg font-semibold text-foreground">{t.notFoundTitle}</h2>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">{t.notFoundHint}</p>
        <Button
          type="button"
          className="mt-4"
          size="sm"
          onClick={() => void navigate({ to: '/kb' })}
        >
          {t.backToKb}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-card">
      {(spacesLoading && !activeSpaceId) || waitingInitialDirectPage ? (
        <div className="flex flex-1 gap-4 p-6">
          <div className="w-64 space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-4/5" />
          </div>
          <div className="flex-1 space-y-3">
            <Skeleton className="h-8 w-1/2" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        </div>
      ) : activeSpaceId ? (
        <KbSpaceWorkspace
          key={activeSpaceId}
          spaceId={activeSpaceId}
          selectedPageId={selectedPageId}
          onSelectPage={handleSelectPage}
          onDirtyChange={setWorkspaceDirty}
          renderSpaceSwitcher={({ canManage, onOpenSettings }) => (
            <KbSpaceSwitcher
              spaces={spaces}
              activeSpaceId={activeSpaceId}
              canCreateSpace={canCreateSpace}
              canManageSpace={canManage}
              onSelectSpace={handleSelectSpace}
              onCreateSpace={() => setCreateOpen(true)}
              onOpenSpaceSettings={onOpenSettings}
            />
          )}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <BookOpen className="mb-3 size-10 text-muted-foreground/50" />
          <h2 className="text-lg font-semibold text-foreground">{t.emptySpacesTitle}</h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">{t.emptySpacesHint}</p>
          {canCreateSpace ? (
            <Button type="button" size="sm" className="mt-4" onClick={() => setCreateOpen(true)}>
              <Plus className="mr-1.5 size-4" />
              {t.createCorporateSpace}
            </Button>
          ) : null}
        </div>
      )}

      {createOpen ? (
        <KbSpaceDialog
          open={createOpen}
          space={null}
          onOpenChange={setCreateOpen}
          onSaved={handleSelectSpace}
        />
      ) : null}
    </div>
  );
}
