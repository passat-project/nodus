import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  extractProjectSchemeLayoutPatch,
  mergeProjectSchemeLayout,
  projectSchemeOf,
  projectSchemeStructureKey,
  ui,
  type ProjectInstanceSchemeResponse,
  type ProjectSchemeDocument,
  type ProjectSchemeLayoutPatch,
  type ProjectType,
  type SaveProjectSchemeLayoutResult,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { projectsKeys } from '../../../../shared/api/projects-list.js';
import { projectSchemeKeys, saveProjectTypeSchemeLayout } from '../../api/project-scheme.js';
import { clearSchemeDraft, persistSchemeDraft, readSchemeDraft } from './scheme-draft-storage.js';

/** Тишина после последнего перемещения на холсте до автосохранения раскладки. */
export const SCHEME_LAYOUT_DEBOUNCE_MS = 600;

/** Обновляет сохранённую схему типа проекта во всех кэшах списка типов без лишнего рефеча. */
export function patchProjectTypeSchemeInCache(
  queryClient: QueryClient,
  typeId: string,
  scheme: ProjectSchemeDocument,
): void {
  queryClient.setQueriesData<ProjectType[]>({ queryKey: [...projectsKeys.all, 'types'] }, (items) =>
    items?.map((row) => (row.id === typeId ? { ...row, scheme } : row)),
  );
}

/** Обновляет сохранённую схему идущего проекта в кэше диалога без лишнего рефеча. */
export function patchProjectInstanceSchemeInCache(
  queryClient: QueryClient,
  projectId: string,
  scheme: ProjectSchemeDocument,
): void {
  queryClient.setQueryData<ProjectInstanceSchemeResponse>(
    projectSchemeKeys.instance(projectId),
    (old) => (old ? { ...old, scheme } : old),
  );
}

/**
 * Автосохранение визуальной раскладки схемы проекта (#1376, паритет с `useLayoutAutosave`):
 * перетаскивание областей/карточек, сворачивание и правка изломов связей уходят
 * отдельным PUT-патчем после 600 мс тишины (и немедленно при уходе со страницы/смене типа),
 * не помечая схему как требующую публикации или причины изменения.
 */
export function useSchemeLayoutAutosave({
  scopeKey,
  enabled,
  draft,
  baseline,
  save,
  onSaved,
}: {
  /** Ключ сущности (`type:<id>` / `project:<id>`): при смене pending старой сущности сбрасывается. */
  scopeKey: string;
  enabled: boolean;
  draft: ProjectSchemeDocument | null;
  baseline: ProjectSchemeDocument | null;
  save: (patch: ProjectSchemeLayoutPatch) => Promise<SaveProjectSchemeLayoutResult>;
  onSaved: (scheme: ProjectSchemeDocument) => void;
}): { cancelPending: () => void } {
  const pendingRef = useRef<{
    scopeKey: string;
    patch: ProjectSchemeLayoutPatch;
    save: (patch: ProjectSchemeLayoutPatch) => Promise<SaveProjectSchemeLayoutResult>;
    onSaved: (scheme: ProjectSchemeDocument) => void;
  } | null>(null);
  const timerRef = useRef<number | null>(null);
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;

  const flush = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const item = pendingRef.current;
    if (!item) return;
    pendingRef.current = null;
    try {
      const result = await item.save(item.patch);
      if (scopeRef.current === item.scopeKey) item.onSaved(result.scheme);
    } catch {
      toast.error(ui.automation.layoutSaveFailed);
    }
  }, []);

  const cancelPending = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingRef.current = null;
  }, []);

  useEffect(() => {
    if (!enabled || !draft || !baseline) return;
    const patch = extractProjectSchemeLayoutPatch(draft, baseline);
    if (!patch) {
      if (pendingRef.current?.scopeKey === scopeKey) cancelPending();
      return;
    }
    pendingRef.current = { scopeKey, patch, save, onSaved };
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void flush(), SCHEME_LAYOUT_DEBOUNCE_MS);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [scopeKey, enabled, draft, baseline, save, onSaved, flush, cancelPending]);

  // При смене сущности или размонтировании компонента немедленно отправляем накопленный layout.
  useEffect(() => () => void flush(), [scopeKey, flush]);

  return { cancelPending };
}

/**
 * Управляет черновиком и автосохранением визуальной раскладки схемы типа проекта (#1376):
 * отделяет `dirty` (структура схемы) от визуальных перемещений, которые автосохраняются
 * через `PUT /projects/types/:id/scheme/layout` без включения кнопки «Опубликовать».
 */
export function useProjectTypeSchemeDraft({
  typeId,
  rawScheme,
  readOnly,
  onResetUi,
}: {
  typeId: string;
  rawScheme: unknown;
  readOnly: boolean;
  onResetUi: () => void;
}) {
  const queryClient = useQueryClient();
  const serverScheme = useMemo(() => projectSchemeOf(rawScheme), [rawScheme]);
  const serverKey = useMemo(() => JSON.stringify(serverScheme), [serverScheme]);
  const initialDraft = useCallback(
    (id: string, base: ProjectSchemeDocument) =>
      (!readOnly ? readSchemeDraft(id, projectSchemeStructureKey(base)) : null) ?? base,
    [readOnly],
  );
  const [draft, setDraft] = useState<ProjectSchemeDocument>(() =>
    initialDraft(typeId, serverScheme),
  );
  const [savedBaseline, setSavedBaseline] = useState<ProjectSchemeDocument>(serverScheme);
  const [synced, setSynced] = useState({ typeId, serverKey });

  if (typeId !== synced.typeId) {
    setSynced({ typeId, serverKey });
    setDraft(initialDraft(typeId, serverScheme));
    setSavedBaseline(serverScheme);
    onResetUi();
  } else if (serverKey !== synced.serverKey) {
    const structUntouched =
      projectSchemeStructureKey(draft) === projectSchemeStructureKey(savedBaseline);
    setSynced({ typeId, serverKey });
    setSavedBaseline(serverScheme);
    if (structUntouched) {
      // Берём свежую структуру с сервера, сохраняя поверх неё ещё не отправленные локальные сдвиги.
      const pendingPatch = extractProjectSchemeLayoutPatch(draft, savedBaseline);
      setDraft(pendingPatch ? mergeProjectSchemeLayout(serverScheme, pendingPatch) : serverScheme);
    }
  }

  const saveLayout = useCallback(
    (patch: ProjectSchemeLayoutPatch) => saveProjectTypeSchemeLayout(typeId, patch),
    [typeId],
  );
  const handleLayoutSaved = useCallback(
    (nextScheme: ProjectSchemeDocument) => {
      setSavedBaseline(nextScheme);
      setSynced({ typeId, serverKey: JSON.stringify(nextScheme) });
      patchProjectTypeSchemeInCache(queryClient, typeId, nextScheme);
    },
    [queryClient, typeId],
  );
  const { cancelPending: cancelPendingLayout } = useSchemeLayoutAutosave({
    scopeKey: `type:${typeId}`,
    enabled: !readOnly,
    draft,
    baseline: savedBaseline,
    save: saveLayout,
    onSaved: handleLayoutSaved,
  });

  const baseStructureKey = useMemo(() => projectSchemeStructureKey(savedBaseline), [savedBaseline]);
  const dirty = useMemo(
    () => projectSchemeStructureKey(draft) !== baseStructureKey,
    [draft, baseStructureKey],
  );

  // Сохраняем неопубликованный структурный черновик схемы в `localStorage`, чтобы открытие
  // слайдера типа задачи (`suspended = true`) или перезагрузка страницы не теряли правки.
  useEffect(() => {
    if (readOnly) return;
    if (dirty) persistSchemeDraft(typeId, draft, baseStructureKey);
    else clearSchemeDraft(typeId);
  }, [typeId, readOnly, dirty, draft, baseStructureKey]);

  const commitServerScheme = useCallback(
    (next: ProjectSchemeDocument) => {
      clearSchemeDraft(typeId);
      setDraft(next);
      setSavedBaseline(next);
      setSynced({ typeId, serverKey: JSON.stringify(next) });
    },
    [typeId],
  );

  const discardDraft = useCallback(() => {
    clearSchemeDraft(typeId);
    setDraft(savedBaseline);
  }, [typeId, savedBaseline]);

  return {
    draft,
    setDraft,
    savedBaseline,
    dirty,
    cancelPendingLayout,
    commitServerScheme,
    discardDraft,
  };
}
