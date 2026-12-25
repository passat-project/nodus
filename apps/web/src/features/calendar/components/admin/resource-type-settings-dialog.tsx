import { Archive, ArchiveRestore, FileText, Lock, SlidersHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  isFieldFormSlot,
  isFormDecor,
  ui,
  type CustomFieldDefinition,
  type FieldFormElement,
  type ResourceType,
  type ResourceTypeAccess,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import {
  useArchiveResourceType,
  useRestoreResourceType,
  useUpdateResourceType,
} from '../../../../shared/calendar/calendar-api.js';
import {
  attributeFromBuilder,
  attributeToBuilder,
  type AttributeExtra,
} from '../../../../shared/forms/attribute-form-model.js';
import type { BuilderValue } from '../../../../shared/forms/builder/builder-model.js';
import { ResourceTypeAccessPanel } from './resource-type-access-panel.js';
import { ResourceTypeFormPanel } from './resource-type-form-panel.js';
import {
  ResourceTypeRulesPanel,
  type ResourceTypeRulesDraft,
} from './resource-type-rules-panel.js';

type SettingsSection = 'rules' | 'form' | 'access';

/** Собирает черновик правил из серверного DTO типа ресурса. */
function rulesFromType(type: ResourceType): ResourceTypeRulesDraft {
  return {
    name: type.name,
    icon: type.icon,
    color: type.color,
    defaultScale: type.defaultScale,
    allowOpenEnded: type.allowOpenEnded,
    allowQuantityPool: type.allowQuantityPool,
    requiresApproval: type.requiresApproval,
    linkedResourceTypeId: type.linkedResourceTypeId,
    linkedResourceOptional: type.linkedResourceOptional,
  };
}

/**
 * Диалог настроек типа ресурса (открывается по клику на строку таблицы или из контекстного меню, #470):
 * 1-в-1 повторяет шаблон `RegistrySettingsDialog` (`sm:max-w-5xl`, `h-[min(44rem,88vh)]`):
 * вертикальная навигация разделов слева (`bg-muted/20`), встроенный конструктор формы
 * с палитрой в том же тоне справа и единый футер «Отмена» (`ghost`) + «Сохранить».
 */
export function ResourceTypeSettingsDialog({
  open,
  resourceType,
  allTypes,
  definitions,
  onClose,
}: {
  open: boolean;
  resourceType: ResourceType;
  allTypes: readonly ResourceType[];
  definitions: readonly CustomFieldDefinition[];
  onClose: () => void;
}) {
  const t = ui.calendar.admin;
  const [section, setSection] = useState<SettingsSection>('rules');
  const [rulesDraft, setRulesDraft] = useState<ResourceTypeRulesDraft>(() =>
    rulesFromType(resourceType),
  );
  const [formDraft, setFormDraft] = useState<BuilderValue<AttributeExtra>>(() =>
    attributeToBuilder(resourceType.form.fields),
  );
  const [accessDraft, setAccessDraft] = useState<ResourceTypeAccess>(resourceType.access);
  const [error, setError] = useState<string | null>(null);

  const updateType = useUpdateResourceType();
  const archiveType = useArchiveResourceType();
  const restoreType = useRestoreResourceType();
  const submittingRef = useRef(false);
  const isMutating = updateType.isPending || archiveType.isPending || restoreType.isPending;

  const typeRef = useRef(resourceType);
  typeRef.current = resourceType;

  // Инициализируем черновик только при открытии окна или смене типа ресурса —
  // фоновый refetch не должен сбрасывать несохранённые правки.
  useEffect(() => {
    if (!open) return;
    const current = typeRef.current;
    setSection('rules');
    setRulesDraft(rulesFromType(current));
    setFormDraft(attributeToBuilder(current.form.fields));
    setAccessDraft(current.access);
    setError(null);
  }, [open, resourceType.id]);

  const isArchived = resourceType.archivedAt !== null;
  const isSystemType = resourceType.code === 'meeting_rooms';

  /** Сохраняет изменения правил, формы бронирования и доступа типа ресурса с общим замком. */
  const handleSave = async () => {
    if (submittingRef.current || isMutating) return;
    const trimmed = rulesDraft.name.trim();
    if (!trimmed) {
      setSection('rules');
      setError(t.fields.namePlaceholder);
      return;
    }
    submittingRef.current = true;
    setError(null);
    try {
      await updateType.mutateAsync({
        id: resourceType.id,
        patch: {
          ...rulesDraft,
          name: trimmed,
          form: {
            fields: attributeFromBuilder(formDraft).filter(
              (el): el is FieldFormElement => isFieldFormSlot(el) || isFormDecor(el),
            ),
          },
          access: accessDraft,
        },
      });
      toast.success(t.saveSuccess);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : ui.common.saveError);
    } finally {
      submittingRef.current = false;
    }
  };

  /** Переносит тип ресурса в архив или восстанавливает его с общим замком мутации. */
  const handleArchiveToggle = async (restore: boolean) => {
    if (submittingRef.current || isMutating) return;
    submittingRef.current = true;
    setError(null);
    try {
      if (restore) {
        await restoreType.mutateAsync(resourceType.id);
        toast.success(t.restoredSuccess);
      } else {
        await archiveType.mutateAsync(resourceType.id);
        toast.success(t.archivedSuccess);
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : ui.common.saveError);
    } finally {
      submittingRef.current = false;
    }
  };

  const navItems: { id: SettingsSection; label: string; icon: typeof SlidersHorizontal }[] = [
    { id: 'rules', label: t.tabs.rules, icon: SlidersHorizontal },
    { id: 'form', label: t.tabs.form, icon: FileText },
    { id: 'access', label: t.tabs.access, icon: Lock },
  ];

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(44rem,88vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className="shrink-0 border-b border-border px-5 py-3.5">
          <DialogTitle>
            {t.settings} — {resourceType.name}
          </DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <nav
            className="flex w-48 shrink-0 flex-col gap-1 border-r border-border bg-muted/20 p-2"
            aria-label={t.settings}
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={cn(
                    'flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors',
                    active
                      ? 'bg-accent text-foreground'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  <Icon className="size-4 shrink-0" strokeWidth={1.75} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {section === 'form' ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <ResourceTypeFormPanel
                typeName={rulesDraft.name.trim() || resourceType.name}
                definitions={definitions}
                value={formDraft}
                readOnly={isArchived}
                onChange={setFormDraft}
              />
            </div>
          ) : (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-x-hidden overflow-y-auto p-5">
              {section === 'rules' ? (
                <>
                  <ResourceTypeRulesPanel
                    draft={rulesDraft}
                    allTypes={allTypes}
                    currentTypeId={resourceType.id}
                    readOnly={isArchived}
                    onChange={(patch) => setRulesDraft((prev) => ({ ...prev, ...patch }))}
                  />
                  {!isSystemType ? (
                    <div className="mx-auto w-full max-w-2xl border-t border-border/60 pt-3">
                      {isArchived ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="default"
                          className="gap-1.5"
                          disabled={isMutating}
                          onClick={() => void handleArchiveToggle(true)}
                        >
                          <ArchiveRestore className="size-4" strokeWidth={1.75} />
                          <span>{t.restoreType}</span>
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="default"
                          className="gap-1.5 text-danger hover:text-danger"
                          disabled={isMutating}
                          onClick={() => void handleArchiveToggle(false)}
                        >
                          <Archive className="size-4" strokeWidth={1.75} />
                          <span>{t.archiveType}</span>
                        </Button>
                      )}
                    </div>
                  ) : null}
                </>
              ) : null}

              {section === 'access' ? (
                <ResourceTypeAccessPanel
                  access={accessDraft}
                  readOnly={isArchived}
                  onChange={setAccessDraft}
                />
              ) : null}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 items-center border-t border-border px-5 py-3">
          {error ? <p className="mr-auto text-xs text-danger">{error}</p> : null}
          <Button type="button" variant="ghost" size="default" onClick={onClose}>
            {ui.common.cancel}
          </Button>
          {!isArchived ? (
            <Button
              type="button"
              size="default"
              disabled={isMutating}
              onClick={() => void handleSave()}
            >
              {ui.common.save}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
