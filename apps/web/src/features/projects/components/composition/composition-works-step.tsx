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
import { previewToCompositionInput, type PreviewFolderItem } from './composition-model.js';

/** Уникальный ключ строки стартовой работы (карточка + папка). */
function workItemKey(item: StartWorkPreviewItem): string {
  return `${item.cardId}:${item.folderTempId ?? item.folderNodeId ?? 'project'}`;
}

/**
 * Вкладка «Исполнители и сроки» элемента «Состав проекта» (#38 п.16):
 * вызывает `POST /projects/scheme/preview-start`, показывает работы, которые
 * появятся сразу после создания папок, позволяет заменить исполнителя и срок
 * и подсвечивает обязательных исполнителей при пустом источнике роли.
 */
export function CompositionWorksStep({
  typeId,
  projectId,
  customFields,
  preview,
  disabled,
  overrides,
  onOverridesChange,
  onMissingChange,
}: {
  typeId: string;
  projectId?: string;
  customFields?: CustomFieldValues;
  preview: readonly PreviewFolderItem[];
  disabled: boolean;
  overrides: readonly ProjectCompositionWorkOverride[];
  onOverridesChange: (next: ProjectCompositionWorkOverride[]) => void;
  onMissingChange?: (hasMissing: boolean) => void;
}) {
  const c = ui.projectScheme.forms.composition;
  const previewMutation = usePreviewStartWorks();
  const [items, setItems] = useState<StartWorkPreviewItem[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  const foldersPayload = useMemo(() => previewToCompositionInput(preview).folders, [preview]);
  const requestKey = useMemo(
    () =>
      JSON.stringify({
        typeId,
        projectId: projectId ?? null,
        customFields: customFields ?? {},
        folders: foldersPayload,
      }),
    [typeId, projectId, customFields, foldersPayload],
  );
  const mutateRef = useRef(previewMutation.mutate);
  mutateRef.current = previewMutation.mutate;

  useEffect(() => {
    if (!typeId) return;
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
            setItems(res.items);
            setLoadedKey(requestKey);
          },
          onError: () => {
            if (cancelled) return;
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

  const overrideByKey = useMemo(() => {
    const map = new Map<string, ProjectCompositionWorkOverride>();
    for (const ov of overrides) {
      map.set(`${ov.cardId}:${ov.folderTempId ?? ov.folderNodeId ?? 'project'}`, ov);
    }
    return map;
  }, [overrides]);

  const hasMissing = useMemo(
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

  useEffect(() => {
    onMissingChange?.(hasMissing);
  }, [hasMissing, onMissingChange]);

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
    const rest = overrides.filter(
      (ov) => `${ov.cardId}:${ov.folderTempId ?? ov.folderNodeId ?? 'project'}` !== key,
    );
    onOverridesChange([...rest, nextEntry]);
  }

  if (previewMutation.isPending && loadedKey !== requestKey && items.length === 0) {
    return (
      <div className="flex flex-col gap-2 py-2">
        <Skeleton className="h-14 w-full rounded-lg" />
        <Skeleton className="h-14 w-full rounded-lg" />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border/80 bg-muted/15 px-3 py-4 text-center text-xs text-muted-foreground">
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
                ? 'flex flex-col gap-2 rounded-lg border border-danger/50 bg-card p-3'
                : 'flex flex-col gap-2 rounded-lg border border-border bg-card p-3'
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
                  <AlertCircle className="size-3.5 shrink-0" strokeWidth={2} aria-hidden />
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
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-xs text-muted-foreground">{c.worksDeadline}</span>
                <DateTimePicker
                  value={deadlineIso ? new Date(deadlineIso) : null}
                  withTime={false}
                  ariaLabel={`${c.worksDeadline}: ${item.title}`}
                  onChange={(nextDate) =>
                    patchOverride(item, { deadline: nextDate ? nextDate.toISOString() : null })
                  }
                />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
