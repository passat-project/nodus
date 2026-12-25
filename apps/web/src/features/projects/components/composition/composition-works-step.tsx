import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CustomFieldValues,
  ProjectCompositionWorkOverride,
  StartWorkPreviewItem,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Badge } from '@nodus/ui/components/badge';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { AlertCircle, Folder } from 'lucide-react';

import { DateTimePicker } from '../../../../shared/ui/date-time-picker.js';
import { PeopleField } from '../../../../shared/ui/people-field.js';
import { usePreviewStartWorks } from '../../api/project-scheme.js';
import { type PreviewFolderItem } from './composition-model.js';
import { buildCompositionShortIdMap, previewToCompositionInput } from './composition-submit.js';

/** Стабильная пустая ссылка для `foldersPayload` при отсутствии `typeId`, исключающая лишние ререндеры. */
const EMPTY_FOLDERS: ReturnType<typeof previewToCompositionInput>['folders'] = [];

/** Уникальный ключ строки стартовой работы (карточка + папка). */
export function workItemKey(item: {
  cardId: string;
  folderTempId?: string | null;
  folderNodeId?: string | null;
}): string {
  return `${item.cardId}:${item.folderTempId ?? item.folderNodeId ?? 'project'}`;
}

/**
 * Хук живого расчёта стартовых работ (`POST /projects/scheme/preview-start`, #38 п.16).
 * Работает на уровне `ProjectCompositionField` независимо от активной вкладки,
 * чтобы обязательность исполнителей и фильтрация устаревших `workOverrides`
 * всегда были актуальны при любом изменении состава папок.
 */
export function useCompositionWorksPreview(params: {
  worksContext?: {
    typeId: string;
    projectId?: string;
    customFields?: CustomFieldValues;
  };
  preview: readonly PreviewFolderItem[];
  overrides: readonly ProjectCompositionWorkOverride[];
}): {
  items: readonly StartWorkPreviewItem[];
  loading: boolean;
  error: boolean;
  validOverrides: ProjectCompositionWorkOverride[];
  hasMissingAssignees: boolean;
} {
  const { worksContext, preview, overrides } = params;
  const typeId = worksContext?.typeId ?? '';
  const projectId = worksContext?.projectId;
  const customFields = worksContext?.customFields;

  const previewMutation = usePreviewStartWorks();
  const [items, setItems] = useState<StartWorkPreviewItem[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState(false);

  const { toLong } = useMemo(() => buildCompositionShortIdMap(preview), [preview]);
  const toLongRef = useRef(toLong);
  toLongRef.current = toLong;

  const foldersPayload = useMemo(
    () => (typeId ? previewToCompositionInput(preview).folders : EMPTY_FOLDERS),
    [typeId, preview],
  );
  const requestKey = useMemo(
    () =>
      typeId
        ? JSON.stringify({
            typeId,
            projectId: projectId ?? null,
            customFields: customFields ?? {},
            folders: foldersPayload,
          })
        : '',
    [typeId, projectId, customFields, foldersPayload],
  );
  const mutateRef = useRef(previewMutation.mutate);
  mutateRef.current = previewMutation.mutate;

  useEffect(() => {
    if (!typeId) {
      // Используем функциональный сеттер, чтобы пустой массив не менял ссылку и не зацикливал ререндер.
      setItems((prev) => (prev.length === 0 ? prev : []));
      setError(false);
      setLoadedKey(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      mutateRef.current(
        {
          typeId,
          ...(projectId ? { projectId } : {}),
          ...(customFields ? { customFields } : {}),
          folders: foldersPayload,
        },
        {
          onSuccess: (res) => {
            if (cancelled) return;
            // Переводим короткие `f1`/`f2` ответа сервера обратно в стабильные `preview.tempId`,
            // чтобы `workOverrides` не сбрасывались и не сдвигались при удалении соседних папок.
            const longMap = toLongRef.current;
            setItems(
              res.items.map((item) =>
                item.folderTempId
                  ? { ...item, folderTempId: longMap.get(item.folderTempId) ?? item.folderTempId }
                  : item,
              ),
            );
            setError(false);
            setLoadedKey(requestKey);
          },
          onError: () => {
            if (cancelled) return;
            // При ошибке сбрасываем устаревшие строки, чтобы не подставлять чужие данные.
            setItems((prev) => (prev.length === 0 ? prev : []));
            setError(true);
            setLoadedKey(requestKey);
          },
        },
      );
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [typeId, projectId, customFields, foldersPayload, requestKey]);

  // Мгновенно отфильтровываем `workOverrides` по актуальным папкам из `preview`, не дожидаясь дебаунса 180 мс.
  const previewFolderKeys = useMemo(() => {
    const tempIds = new Set(preview.map((p) => p.tempId));
    const nodeIds = new Set(
      preview.map((p) => p.existingNodeId).filter((id): id is string => Boolean(id)),
    );
    return { tempIds, nodeIds };
  }, [preview]);

  const activeItemKeys = useMemo(() => new Set(items.map(workItemKey)), [items]);
  const validOverrides = useMemo(() => {
    const inPreview = overrides.filter((ov) => {
      if (ov.folderTempId && !previewFolderKeys.tempIds.has(ov.folderTempId)) return false;
      if (ov.folderNodeId && !previewFolderKeys.nodeIds.has(ov.folderNodeId)) return false;
      return true;
    });
    if (loadedKey !== requestKey && items.length === 0) return inPreview;
    return inPreview.filter((ov) => activeItemKeys.has(workItemKey(ov)));
  }, [overrides, previewFolderKeys, activeItemKeys, loadedKey, requestKey, items.length]);

  const overrideByKey = useMemo(() => {
    const map = new Map<string, ProjectCompositionWorkOverride>();
    for (const ov of validOverrides) map.set(workItemKey(ov), ov);
    return map;
  }, [validOverrides]);

  const hasMissingAssignees = useMemo(
    () =>
      items.some((item) => {
        if (!item.assigneeRequired) return false;
        const ov = overrideByKey.get(workItemKey(item));
        const effectiveAssignee =
          ov?.assigneeId !== undefined ? ov.assigneeId : (item.defaultAssignee?.id ?? null);
        return !effectiveAssignee;
      }),
    [items, overrideByKey],
  );

  const loading = Boolean(typeId) && loadedKey !== requestKey;
  return { items, loading, error, validOverrides, hasMissingAssignees };
}

/**
 * Вкладка «Исполнители и сроки» элемента «Состав проекта» (#38 п.16):
 * показывает стартовые работы, позволяет заменить исполнителя и срок и
 * подсвечивает обязательных исполнителей при пустом источнике роли.
 */
export function CompositionWorksStep({
  items,
  loading,
  error,
  disabled,
  overrides,
  onOverridesChange,
}: {
  items: readonly StartWorkPreviewItem[];
  loading: boolean;
  error: boolean;
  disabled: boolean;
  overrides: readonly ProjectCompositionWorkOverride[];
  onOverridesChange: (next: ProjectCompositionWorkOverride[]) => void;
}) {
  const c = ui.projectScheme.forms.composition;

  const overrideByKey = useMemo(() => {
    const map = new Map<string, ProjectCompositionWorkOverride>();
    for (const ov of overrides) map.set(workItemKey(ov), ov);
    return map;
  }, [overrides]);

  /** Обновляет переопределение исполнителя или срока для одной стартовой работы. */
  function patchOverride(
    item: StartWorkPreviewItem,
    patch: { assigneeId?: string | null; deadline?: string | null },
  ) {
    const key = workItemKey(item);
    const existing = overrideByKey.get(key);
    const nextEntry: ProjectCompositionWorkOverride = {
      cardId: item.cardId,
      ...(item.folderTempId ? { folderTempId: item.folderTempId } : {}),
      ...(item.folderNodeId ? { folderNodeId: item.folderNodeId } : {}),
      ...(existing?.assigneeId !== undefined ? { assigneeId: existing.assigneeId } : {}),
      ...(existing?.deadline !== undefined ? { deadline: existing.deadline } : {}),
      ...patch,
    };
    const rest = overrides.filter((ov) => workItemKey(ov) !== key);
    onOverridesChange([...rest, nextEntry]);
  }

  if (loading && items.length === 0) {
    return (
      <div className="flex flex-col gap-2 py-2">
        <Skeleton className="h-14 w-full rounded-lg" />
        <Skeleton className="h-14 w-full rounded-lg" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2.5 text-xs text-danger">
        <AlertCircle className="size-4 shrink-0" strokeWidth={2} aria-hidden />
        <span>{c.previewError}</span>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border/70 px-3 py-5 text-center text-xs text-muted-foreground">
        {c.worksEmpty}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {items.map((item) => {
        const key = workItemKey(item);
        const ov = overrideByKey.get(key);
        const assigneeId =
          ov?.assigneeId !== undefined ? ov.assigneeId : (item.defaultAssignee?.id ?? null);
        const deadlineIso = ov?.deadline !== undefined ? ov.deadline : item.defaultDeadline;
        const missingAssignee = item.assigneeRequired && !assigneeId;

        return (
          <div
            key={key}
            className={
              missingAssignee
                ? 'flex flex-col gap-1.5 rounded-lg border border-danger/50 bg-popover p-2.5'
                : 'flex flex-col gap-1.5 rounded-lg border border-border/60 bg-popover p-2.5'
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">{item.title}</span>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Badge variant="secondary" className="h-5 leading-none font-normal">
                    <span className="optical-center">{item.taskTypeName}</span>
                  </Badge>
                  {item.folderName ? (
                    <span className="inline-flex items-center gap-1">
                      <Folder className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                      <span>{item.folderName}</span>
                    </span>
                  ) : null}
                </div>
              </div>
              {missingAssignee ? (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-danger">
                  <AlertCircle className="size-4 shrink-0" strokeWidth={2} aria-hidden />
                  <span>
                    {item.roleName
                      ? c.worksRoleFallback.replace('{role}', item.roleName)
                      : c.worksAssigneeRequired}
                  </span>
                </span>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-xs text-muted-foreground">{c.worksAssignee}</span>
                <PeopleField
                  selectedIds={assigneeId ? [assigneeId] : []}
                  placeholder={c.worksAssigneePlaceholder}
                  ariaLabel={`${c.worksAssignee}: ${item.title}`}
                  disabled={disabled}
                  onToggle={(nextId) =>
                    patchOverride(item, { assigneeId: nextId === assigneeId ? null : nextId })
                  }
                />
              </div>
              <div
                className={
                  disabled
                    ? 'pointer-events-none flex min-w-0 flex-col gap-1 opacity-60'
                    : 'flex min-w-0 flex-col gap-1'
                }
              >
                <span className="text-xs text-muted-foreground">{c.worksDeadline}</span>
                <DateTimePicker
                  value={deadlineIso ? new Date(deadlineIso) : null}
                  withTime={false}
                  ariaLabel={`${c.worksDeadline}: ${item.title}`}
                  onChange={(nextDate) => {
                    if (!disabled) {
                      patchOverride(item, { deadline: nextDate ? nextDate.toISOString() : null });
                    }
                  }}
                />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
