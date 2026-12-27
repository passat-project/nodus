import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { BookOpen, Plus } from 'lucide-react';
import { Permission, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useAuthStore } from '../../../shared/auth-store.js';
import { fetchKbPage, fetchKbSpace, fetchKbTree } from '../api/kb-api.js';
import { kbKeys } from '../api/kb-keys.js';
import { useKbPage, useKbSpaces } from '../api/kb-queries.js';
import { isKbNotFoundOrForbidden, KbErrorState } from '../components/kb-error-state.js';
import { KbSpaceDialog } from '../components/kb-space-dialog.js';
import { KbSpaceSwitcher } from '../components/kb-space-switcher.js';
import { KbSpaceWorkspace } from '../components/kb-space-workspace.js';
import { pickDefaultKbPageId } from '../lib/kb-tree-utils.js';

const t = ui.kb;

/**
 * Главная страница вкладки «База знаний» раздела «Компания»
 * (`/company/kb`, `/company/kb/spaces/:spaceId`, `/company/kb/pages/:pageId`) (#1208, #1239).
 *
 * Левая панель дерева в стиле Мессенджера (`h-14` с поиском, фильтром и `+`) и выпадающий
 * переключатель баз знаний (`KbSpaceSwitcher`) в начале хлебных крошек шапки оставляют максимум
 * ширины статье, редактору Tiptap и выдвижной правой панели оглавления.
 */
export function KbPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const params = useParams({ strict: false }) as { spaceId?: string; pageId?: string };
  const [createOpen, setCreateOpen] = useState(false);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  /** Последняя известная база знаний: удерживает левое дерево от сброса на первую базу при загрузке новой статьи (#1215). */
  const [lastSpaceId, setLastSpaceId] = useState<string | null>(null);
  /** Номер последнего запроса переключения базы: отсекает устаревший ответ при быстрых повторных кликах (#1219). */
  const switchSeqRef = useRef(0);
  /** Синхронный сброс редактора рабочей зоны до перехода, исключающий двойной `confirm` (#1709). */
  const resetEditorRef = useRef<(() => void) | null>(null);

  const canCreateSpace = useAuthStore((s) =>
    Boolean(
      s.user?.permissions?.includes(Permission.KB_SPACE_CREATE) ||
      s.user?.permissions?.includes(Permission.KB_MANAGE_ALL),
    ),
  );

  // Включаем архивные базы знаний: сервер отдаёт их ТОЛЬКО пользователям с canManage,
  // чтобы архивную БЗ можно было открыть по прямому URL и восстановить (#1917).
  const {
    data: spacesData,
    isLoading: spacesLoading,
    isError: spacesError,
    error: spacesErrorObj,
    refetch: refetchSpaces,
  } = useKbSpaces({ includeArchived: true });
  const {
    data: directPage,
    isLoading: directPageLoading,
    isError: directPageError,
    error: directPageErrorObj,
    refetch: refetchDirectPage,
  } = useKbPage(params.pageId ?? null);

  const spaces = useMemo(() => spacesData?.items ?? [], [spacesData?.items]);
  const activeCorporateSpaces = useMemo(
    () => spaces.filter((s) => s.kind === 'corporate' && !s.archivedAt),
    [spaces],
  );
  const activeProjectSpaces = useMemo(
    () => spaces.filter((s) => s.kind === 'project' && !s.archivedAt),
    [spaces],
  );
  const archivedSpaces = useMemo(() => spaces.filter((s) => Boolean(s.archivedAt)), [spaces]);

  /** Явно определённая база: из загруженной статьи или из URL `/company/kb/spaces/$spaceId`. */
  const resolvedSpaceId =
    directPage?.spaceId ??
    (params.spaceId && spaces.some((s) => s.id === params.spaceId) ? params.spaceId : null);

  useEffect(() => {
    if (resolvedSpaceId) setLastSpaceId(resolvedSpaceId);
  }, [resolvedSpaceId]);

  // При уходе со страницы БЗ отменяем летящее асинхронное переключение базы (#1219).
  useEffect(
    () => () => {
      switchSeqRef.current += 1;
    },
    [],
  );

  const rememberedSpaceId =
    lastSpaceId && spaces.some((s) => s.id === lastSpaceId) ? lastSpaceId : null;
  /** При холодном открытии прямой ссылки `/company/kb/pages/$pageId` ждём ответ, не подсовывая дерево первой базы. */
  const waitingInitialDirectPage = Boolean(
    params.pageId && !resolvedSpaceId && !rememberedSpaceId && directPageLoading,
  );

  const requestedSpaceMissing = Boolean(
    params.spaceId &&
    !params.pageId &&
    !spacesLoading &&
    !spacesError &&
    !spaces.some((s) => s.id === params.spaceId),
  );

  // Определяем активную базу: текущая статья → URL spaceId → последняя открытая база → первая активная (или архивная).
  const activeSpaceId =
    waitingInitialDirectPage || requestedSpaceMissing
      ? null
      : (resolvedSpaceId ??
        rememberedSpaceId ??
        activeCorporateSpaces[0]?.id ??
        activeProjectSpaces[0]?.id ??
        archivedSpaces[0]?.id ??
        null);

  const selectedPageId = params.pageId ?? null;

  /**
   * Атомарное переключение базы знаний без мигания (#1219):
   * предзагружаем карточку базы, её дерево и первую статью в кэш React Query,
   * пока на экране спокойно остаётся текущая база, а затем делаем один переход
   * сразу на целевой URL — новая база рендерится с первого кадра целиком.
   */
  const handleSelectSpace = (spaceId: string) => {
    if (spaceId === activeSpaceId) {
      switchSeqRef.current += 1;
      return;
    }
    if (workspaceDirty && !window.confirm(t.unsavedConfirm)) return;
    resetEditorRef.current?.();
    setWorkspaceDirty(false);
    const seq = ++switchSeqRef.current;
    void (async () => {
      try {
        const [, tree] = await Promise.all([
          queryClient.ensureQueryData({
            queryKey: kbKeys.space(spaceId),
            queryFn: () => fetchKbSpace(spaceId),
            staleTime: 60_000,
          }),
          queryClient.ensureQueryData({
            queryKey: kbKeys.tree(spaceId, false),
            queryFn: () => fetchKbTree(spaceId, false),
            staleTime: 60_000,
          }),
        ]);
        const defaultPageId = pickDefaultKbPageId(tree.items);
        if (defaultPageId) {
          await queryClient.ensureQueryData({
            queryKey: kbKeys.page(defaultPageId),
            queryFn: () => fetchKbPage(defaultPageId),
            staleTime: 60_000,
          });
        }
        if (switchSeqRef.current !== seq) return;
        setLastSpaceId(spaceId);
        if (defaultPageId) {
          void navigate({ to: '/company/kb/pages/$pageId', params: { pageId: defaultPageId } });
        } else {
          void navigate({ to: '/company/kb/spaces/$spaceId', params: { spaceId } });
        }
      } catch {
        if (switchSeqRef.current !== seq) return;
        setLastSpaceId(spaceId);
        void navigate({ to: '/company/kb/spaces/$spaceId', params: { spaceId } });
      }
    })();
  };

  const handleSelectPage = (pageId: string | null) => {
    switchSeqRef.current += 1;
    if (!pageId) {
      if (activeSpaceId) {
        void navigate({ to: '/company/kb/spaces/$spaceId', params: { spaceId: activeSpaceId } });
      } else {
        void navigate({ to: '/company/kb' });
      }
      return;
    }
    void navigate({ to: '/company/kb/pages/$pageId', params: { pageId } });
  };

  if (
    params.pageId &&
    directPageError &&
    (!directPage || isKbNotFoundOrForbidden(directPageErrorObj))
  ) {
    return (
      <KbErrorState
        error={directPageErrorObj}
        notFoundTitle={t.notFoundTitle}
        notFoundHint={t.notFoundHint}
        onRetry={() => void refetchDirectPage()}
        onBack={() => void navigate({ to: '/company/kb' })}
      />
    );
  }

  if (spacesError && (!activeSpaceId || isKbNotFoundOrForbidden(spacesErrorObj))) {
    return (
      <KbErrorState
        error={spacesErrorObj}
        notFoundTitle={t.spaceNotFoundTitle}
        notFoundHint={t.spaceNotFoundHint}
        onRetry={() => void refetchSpaces()}
      />
    );
  }

  if (requestedSpaceMissing) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-card p-8 text-center">
        <BookOpen className="mb-3 size-10 text-muted-foreground/50" />
        <h2 className="text-lg font-semibold text-foreground">{t.spaceNotFoundTitle}</h2>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">{t.spaceNotFoundHint}</p>
        <Button
          type="button"
          className="mt-4"
          size="sm"
          onClick={() => void navigate({ to: '/company/kb' })}
        >
          {t.backToKb}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-card">
      {(spacesLoading && !activeSpaceId) || waitingInitialDirectPage ? (
        <div className="flex flex-1 gap-4 p-4 md:p-6">
          <div className="hidden w-64 space-y-2 md:block">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-4/5" />
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            <Skeleton className="h-8 w-1/2" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        </div>
      ) : activeSpaceId ? (
        <KbSpaceWorkspace
          spaceId={activeSpaceId}
          selectedPageId={selectedPageId}
          onSelectPage={handleSelectPage}
          onDirtyChange={setWorkspaceDirty}
          resetEditorRef={resetEditorRef}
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
