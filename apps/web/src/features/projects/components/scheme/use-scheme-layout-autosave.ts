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

/** Обновляет сохранённую схему типа проекта в точных кэшах списка типов без задевания соседних ключей. */
export function patchProjectTypeSchemeInCache(
  queryClient: QueryClient,
  typeId: string,
  scheme: ProjectSchemeDocument,
): void {
  for (const key of [projectsKeys.types(false), projectsKeys.types(true)] as const) {
    queryClient.setQueryData<ProjectType[]>(key, (items) =>
      Array.isArray(items)
        ? items.map((row) => (row.id === typeId ? { ...row, scheme } : row))
        : items,
    );
  }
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
  save: (
    patch: ProjectSchemeLayoutPatch,
    signal?: AbortSignal,
  ) => Promise<SaveProjectSchemeLayoutResult>;
  onSaved: (scheme: ProjectSchemeDocument) => void;
}): { cancelPending: () => void } {
  const pendingRef = useRef<{
    scopeKey: string;
    patch: ProjectSchemeLayoutPatch;
    save: (
      patch: ProjectSchemeLayoutPatch,
      signal?: AbortSignal,
    ) => Promise<SaveProjectSchemeLayoutResult>;
    onSaved: (scheme: ProjectSchemeDocument) => void;
  } | null>(null);
  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const epochRef = useRef(0);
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
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const capturedEpoch = epochRef.current;
    try {
      const result = await item.save(item.patch, controller.signal);
      if (
        !controller.signal.aborted &&
        epochRef.current === capturedEpoch &&
        scopeRef.current === item.scopeKey
      ) {
        item.onSaved(result.scheme);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      if (epochRef.current === capturedEpoch && scopeRef.current === item.scopeKey) {
        toast.error(ui.automation.layoutSaveFailed);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, []);

  const cancelPending = useCallback(() => {
    epochRef.current += 1;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingRef.current = null;
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  useEffect(() => {
    if (!enabled) {
      if (pendingRef.current?.scopeKey === scopeKey || abortRef.current) cancelPending();
      return;
    }
    if (!draft || !baseline) return;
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
  const [hasExternalConflict, setHasExternalConflict] = useState(false);

  if (typeId !== synced.typeId) {
    setSynced({ typeId, serverKey });
    setDraft(initialDraft(typeId, serverScheme));
    setSavedBaseline(serverScheme);
    setHasExternalConflict(false);
    onResetUi();
  } else if (serverKey !== synced.serverKey) {
    const structUntouched =
      projectSchemeStructureKey(draft) === projectSchemeStructureKey(savedBaseline);
    setSynced({ typeId, serverKey });
    if (structUntouched) {
      // Берём свежую структуру с сервера, сохраняя поверх неё ещё не отправленные локальные сдвиги.
      const pendingPatch = extractProjectSchemeLayoutPatch(draft, savedBaseline);
      setSavedBaseline(serverScheme);
      setHasExternalConflict(false);
      setDraft(pendingPatch ? mergeProjectSchemeLayout(serverScheme, pendingPatch) : serverScheme);
    } else {
      // При локальных структурных правках НЕ сдвигаем `savedBaseline` молча — фиксируем конфликт.
      setHasExternalConflict(true);
    }
  }

  const baseStructureKey = useMemo(() => projectSchemeStructureKey(savedBaseline), [savedBaseline]);
  const dirty = useMemo(
    () => projectSchemeStructureKey(draft) !== baseStructureKey,
    [draft, baseStructureKey],
  );

  const saveLayout = useCallback(
    (patch: ProjectSchemeLayoutPatch, signal?: AbortSignal) =>
      saveProjectTypeSchemeLayout(typeId, patch, signal),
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
    enabled: !readOnly && !dirty && !hasExternalConflict,
    draft,
    baseline: savedBaseline,
    save: saveLayout,
    onSaved: handleLayoutSaved,
  });

  // Сохраняем неопубликованный структурный черновик схемы в `localStorage`, чтобы открытие
  // слайдера типа задачи (`suspended = true`) или перезагрузка страницы не теряли правки.
  useEffect(() => {
    if (readOnly) return;
    if (dirty) persistSchemeDraft(typeId, draft, baseStructureKey);
    else clearSchemeDraft(typeId);
  }, [typeId, readOnly, dirty, draft, baseStructureKey]);

  const commitServerScheme = useCallback(
    (next: ProjectSchemeDocument) => {
      cancelPendingLayout();
      clearSchemeDraft(typeId);
      setDraft(next);
      setSavedBaseline(next);
      setSynced({ typeId, serverKey: JSON.stringify(next) });
      setHasExternalConflict(false);
    },
    [typeId, cancelPendingLayout],
  );

  const discardDraft = useCallback(() => {
    cancelPendingLayout();
    clearSchemeDraft(typeId);
    setDraft(serverScheme);
    setSavedBaseline(serverScheme);
    setSynced({ typeId, serverKey });
    setHasExternalConflict(false);
  }, [typeId, serverScheme, serverKey, cancelPendingLayout]);

  const dismissExternalConflict = useCallback(() => {
    setHasExternalConflict(false);
  }, []);

  return {
    draft,
    setDraft,
    savedBaseline,
    dirty,
    hasExternalConflict,
    cancelPendingLayout,
    commitServerScheme,
    discardDraft,
    dismissExternalConflict,
  };
}
