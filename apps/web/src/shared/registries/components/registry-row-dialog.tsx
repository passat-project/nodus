import { useEffect, useMemo, useState } from 'react';
import {
  ErrorCode,
  errorMessages,
  isFieldFormSlot,
  ui,
  type CustomFieldDefinition,
  type CustomFieldRef,
  type CustomFieldValue,
  type Registry,
  type RegistryRow,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../api-client.js';
import { CustomFieldEditor } from '../../custom-fields/value-editor.js';
import { useCreateRegistryRow, useUpdateRegistryRow } from '../api/registries-api.js';

interface RegistryRowDialogProps {
  open: boolean;
  registry: Registry;
  definitions: readonly CustomFieldDefinition[];
  /** Переданная строка → режим редактирования; `null` → добавление новой строки. */
  row: RegistryRow | null;
  /** Предзаполненный контекст (при добавлении строки со вкладки карточки проекта/папки/задачи). */
  defaultContext?: {
    projectId?: string | null;
    nodeId?: string | null;
    taskId?: string | null;
    letterId?: string | null;
  };
  onClose: () => void;
}

/**
 * Модалка добавления и редактирования строки реестра (#636):
 * - рендерит поля по настроенной форме реестра (`registry.form.fields`), а если форма пустая —
 *   все привязанные к реестру атрибуты (кроме формульных/счётчиков в редактировании);
 * - счётчики помечаются подсказкой автоматической выдачи, формульные колонки read-only;
 * - обрабатывает `409 NUMBER_SEGMENT_EMPTY` с подтверждением пустой вставки;
 * - не закрывается по случайному клику снаружи (`onInteractOutside`).
 */
export function RegistryRowDialog({
  open,
  registry,
  definitions,
  row,
  defaultContext,
  onClose,
}: RegistryRowDialogProps) {
  const isEdit = row !== null;
  const createRow = useCreateRegistryRow(registry.id);
  const updateRow = useUpdateRegistryRow(registry.id);

  const [values, setValues] = useState<Record<string, CustomFieldValue | null>>({});
  const [refs, setRefs] = useState<CustomFieldRef[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirmEmptyParts, setConfirmEmptyParts] = useState<string[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setValues(row ? { ...row.customFields } : {});
    setRefs(row ? [...row.customFieldRefs] : []);
    setError(null);
    setConfirmEmptyParts(null);
  }, [open, row]);

  const defsById = useMemo(() => new Map(definitions.map((d) => [d.id, d])), [definitions]);

  /** Элементы формы: настроенная форма реестра либо авто-список всех привязанных атрибутов. */
  const elements = useMemo(() => {
    if (registry.form.fields.length > 0) return registry.form.fields;
    return definitions.map((d) => ({
      fieldId: d.id,
      state: 'optional' as const,
      width: 'full' as const,
    }));
  }, [registry.form.fields, definitions]);

  const handleFieldCommit = (
    fieldId: string,
    val: CustomFieldValue | null,
    nextRefs?: CustomFieldRef[],
  ) => {
    setValues((prev) => ({ ...prev, [fieldId]: val }));
    if (nextRefs && nextRefs.length > 0) {
      setRefs((prev) => {
        const ids = new Set(nextRefs.map((r) => r.id));
        return [...prev.filter((r) => !ids.has(r.id)), ...nextRefs];
      });
    }
  };

  const submit = async (confirmEmptyNumberParts = false) => {
    setError(null);
    setConfirmEmptyParts(null);
    try {
      if (isEdit && row) {
        const patch: Record<string, CustomFieldValue | null> = {};
        for (const [k, v] of Object.entries(values)) {
          const def = defsById.get(k);
          if (
            !def ||
            def.type === 'counter' ||
            def.bindingFormulas?.[registry.id] ||
            row.customFieldFormulas?.[k]
          ) {
            continue;
          }
          patch[k] = v;
        }
        await updateRow.mutateAsync({ rowId: row.id, body: { customFields: patch } });
      } else {
        const customFields: Record<string, CustomFieldValue> = {};
        for (const [k, v] of Object.entries(values)) {
          const def = defsById.get(k);
          if (!def || def.type === 'counter' || def.bindingFormulas?.[registry.id]) continue;
          if (v !== null && v !== undefined) customFields[k] = v;
        }
        await createRow.mutateAsync({
          projectId: defaultContext?.projectId ?? null,
          nodeId: defaultContext?.nodeId ?? null,
          taskId: defaultContext?.taskId ?? null,
          letterId: defaultContext?.letterId ?? null,
          customFields,
          confirmEmptyNumberParts,
        });
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === ErrorCode.NUMBER_SEGMENT_EMPTY) {
        // Сервер отдаёт `details.segments` (`{ name }[]`), а старые моки — `details.missing` (`string[]`).
        const raw = Array.isArray(err.details?.segments)
          ? err.details.segments
          : Array.isArray(err.details?.missing)
            ? err.details.missing
            : [];
        const names = raw
          .map((item) =>
            typeof item === 'string'
              ? item
              : item && typeof item === 'object' && 'name' in item && typeof item.name === 'string'
                ? item.name
                : '',
          )
          .filter(Boolean);
        setConfirmEmptyParts(names);
        return;
      }
      if (err instanceof ApiError && err.code === ErrorCode.REGISTRY_FIELDS_REQUIRED) {
        const ids = Array.isArray(err.details?.fields) ? (err.details.fields as string[]) : [];
        const names = ids.map((id) => defsById.get(id)?.name ?? id).join(', ');
        setError(`${errorMessages.REGISTRY_FIELDS_REQUIRED}${names ? `: ${names}` : ''}`);
        return;
      }
      const mapped = err instanceof ApiError ? errorMessages[err.code as ErrorCode] : undefined;
      setError(mapped ?? errorMessages.INTERNAL_ERROR);
    }
  };

  const isPending = createRow.isPending || updateRow.isPending;

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-xl"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit(false);
          }}
          className="flex flex-col gap-4"
        >
          <DialogHeader>
            <DialogTitle>
              {isEdit ? ui.registries.rowDialog.editTitle : ui.registries.rowDialog.createTitle}
            </DialogTitle>
            <DialogDescription>{registry.name}</DialogDescription>
          </DialogHeader>

          {elements.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {ui.registries.rowDialog.noFormFields}
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {elements.map((el, idx) => {
                if (!isFieldFormSlot(el)) {
                  if ('kind' in el && el.kind === 'heading') {
                    return (
                      <div
                        key={el.id ?? idx}
                        className="col-span-2 border-b border-border/60 pt-2 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                      >
                        {el.text}
                      </div>
                    );
                  }
                  if ('kind' in el && el.kind === 'note') {
                    return (
                      <p key={el.id ?? idx} className="col-span-2 text-xs text-muted-foreground">
                        {el.text}
                      </p>
                    );
                  }
                  if ('kind' in el && el.kind === 'gap') {
                    return <div key={el.id ?? idx} className="col-span-2 h-2" />;
                  }
                  return null;
                }
                if (el.state === 'hidden') return null;
                const def = defsById.get(el.fieldId);
                if (!def) return null;

                const isCounter = def.type === 'counter';
                const isFormula = Boolean(
                  def.bindingFormulas?.[registry.id] || row?.customFieldFormulas?.[def.id],
                );
                const disabled = isCounter || isFormula;
                const val = values[def.id] ?? undefined;

                return (
                  <div
                    key={def.id}
                    className={cn(
                      'flex min-w-0 flex-col gap-1',
                      el.width === 'half' ? 'col-span-1' : 'col-span-2',
                    )}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <span className="truncate">{el.label || def.name}</span>
                      {el.state === 'required' && !disabled ? (
                        <span className="text-danger">*</span>
                      ) : null}
                      {isCounter ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {ui.registries.columns.counterTag}
                        </span>
                      ) : null}
                      {isFormula ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {ui.registries.columns.formulaTag}
                        </span>
                      ) : null}
                    </div>
                    {isCounter && !isEdit ? (
                      <div className="flex h-8 items-center rounded-lg border border-dashed border-border bg-muted/30 px-2.5 text-xs text-muted-foreground">
                        {ui.registries.rowDialog.numberAutoHint}
                      </div>
                    ) : (
                      <CustomFieldEditor
                        definition={def}
                        value={val ?? undefined}
                        refs={refs}
                        disabled={disabled}
                        variant="form"
                        onCommit={(nextVal, nextRefs) =>
                          handleFieldCommit(def.id, nextVal, nextRefs)
                        }
                      />
                    )}
                    {el.hint || def.hint ? (
                      <p className="text-[11px] text-muted-foreground">{el.hint ?? def.hint}</p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          {confirmEmptyParts !== null ? (
            <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-foreground">
              <p>
                {errorMessages.NUMBER_SEGMENT_EMPTY}
                {confirmEmptyParts.length > 0 ? `: ${confirmEmptyParts.join(', ')}` : ''}
              </p>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirmEmptyParts(null)}
                >
                  <span className="leading-none pt-px">{ui.common.cancel}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void submit(true)}
                  disabled={isPending}
                >
                  <span className="leading-none pt-px">{ui.common.save}</span>
                </Button>
              </div>
            </div>
          ) : null}

          {error ? <p className="text-xs text-danger">{error}</p> : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <span className="leading-none pt-px">{ui.common.cancel}</span>
            </Button>
            <Button type="submit" disabled={isPending}>
              <span className="leading-none pt-px">
                {isEdit ? ui.common.save : ui.registries.addRow}
              </span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
