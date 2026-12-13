import { Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  isFieldFormSlot,
  isFormDecor,
  ui,
  type FieldFormElement,
  type ResourceType,
  type ResourceTypeAccess,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import {
  useArchiveResourceType,
  useResourceTypes,
  useRestoreResourceType,
  useUpdateResourceType,
} from '../../../../shared/calendar/calendar-api.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import {
  attributeFromBuilder,
  attributeToBuilder,
  type AttributeExtra,
} from '../../../../shared/forms/attribute-form-model.js';
import type { BuilderValue } from '../../../../shared/forms/builder/builder-model.js';
import { ResourceTypeAccessPanel } from './resource-type-access-panel.js';
import { ResourceTypeCreateDialog } from './resource-type-create-dialog.js';
import { ResourceTypeEditorHeader, type TypeEditorTab } from './resource-type-editor-header.js';
import { ResourceTypeFormPanel } from './resource-type-form-panel.js';
import {
  ResourceTypeRulesPanel,
  type ResourceTypeRulesDraft,
} from './resource-type-rules-panel.js';
import { ResourceTypesSidebar } from './resource-types-sidebar.js';

/** Собирает черновик правил из серверного DTO типа ресурса. */
function rulesFromType(type: ResourceType): ResourceTypeRulesDraft {
  return {
    name: type.name,
    icon: type.icon,
    color: type.color,
    defaultScale: type.defaultScale,
    allowOpenEnded: type.allowOpenEnded,
    allowQuantityPool: type.allowQuantityPool,
    bookableInMeeting: type.bookableInMeeting,
    requiresApproval: type.requiresApproval,
    linkedResourceTypeId: type.linkedResourceTypeId,
    linkedResourceOptional: type.linkedResourceOptional,
  };
}

/** Экран 1 (§4c): вкладка «Автоматизация → Ресурсы» (`/automation?tab=resources`, #470). */
export function ResourceTypesTab() {
  const t = ui.calendar.admin;
  const { data: allTypes = [], isLoading } = useResourceTypes({ includeArchived: true });
  const { data: allDefinitions = [] } = useCustomFieldDefinitions();
  const updateType = useUpdateResourceType();
  const archiveType = useArchiveResourceType();
  const restoreType = useRestoreResourceType();

  const [search, setSearch] = useState('');
  const [archiveExpanded, setArchiveExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TypeEditorTab>('rules');
  const [createOpen, setCreateOpen] = useState(false);

  const liveTypes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTypes.filter(
      (type) => type.archivedAt === null && (!q || type.name.toLowerCase().includes(q)),
    );
  }, [allTypes, search]);

  const archivedTypes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTypes.filter(
      (type) => type.archivedAt !== null && (!q || type.name.toLowerCase().includes(q)),
    );
  }, [allTypes, search]);

  // Фолбэк-тип берём из нефильтрованного allTypes, чтобы поиск в сайдбаре не сбрасывал открытый черновик.
  const activeType = useMemo(
    () =>
      allTypes.find((type) => type.id === selectedId) ??
      allTypes.find((type) => type.archivedAt === null) ??
      allTypes[0] ??
      null,
    [allTypes, selectedId],
  );

  const [rulesDraft, setRulesDraft] = useState<ResourceTypeRulesDraft | null>(null);
  const [formDraft, setFormDraft] = useState<BuilderValue<AttributeExtra>>({
    items: [],
    locks: [],
  });
  const [accessDraft, setAccessDraft] = useState<ResourceTypeAccess | null>(null);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const syncedTypeIdRef = useRef<string | null>(null);
  const syncedUpdatedAtRef = useRef<string | null>(null);

  const activeTypeId = activeType?.id ?? null;
  const activeTypeUpdatedAt = activeType?.updatedAt ?? null;
  const activeTypeRef = useRef(activeType);
  activeTypeRef.current = activeType;

  // Синхронизируем черновик при смене типа или при серверном обновлении, когда нет несохранённых правок.
  useEffect(() => {
    const current = activeTypeRef.current;
    if (!current) {
      syncedTypeIdRef.current = null;
      syncedUpdatedAtRef.current = null;
      setRulesDraft(null);
      setAccessDraft(null);
      setDirty(false);
      return;
    }
    const typeSwitched = syncedTypeIdRef.current !== current.id;
    const serverChangedWhileClean =
      !dirtyRef.current && syncedUpdatedAtRef.current !== current.updatedAt;
    if (typeSwitched || serverChangedWhileClean) {
      syncedTypeIdRef.current = current.id;
      syncedUpdatedAtRef.current = current.updatedAt;
      setRulesDraft(rulesFromType(current));
      setFormDraft(attributeToBuilder(current.form.fields));
      setAccessDraft(current.access);
      setDirty(false);
    }
  }, [activeTypeId, activeTypeUpdatedAt]);

  const isArchived = activeType?.archivedAt !== null;

  /** Выполняет действие с типом ресурса и показывает тост результата. */
  const runAction = async (
    fn: () => Promise<unknown>,
    successText: string,
    onDone?: () => void,
  ) => {
    try {
      await fn();
      onDone?.();
      toast.success(successText);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    }
  };

  /** Сохраняет изменения правил, формы бронирования и прав доступа типа. */
  const handleSave = () => {
    if (!activeType || !rulesDraft || !accessDraft) return;
    void runAction(
      () =>
        updateType.mutateAsync({
          id: activeType.id,
          patch: {
            ...rulesDraft,
            name: rulesDraft.name.trim(),
            form: {
              fields: attributeFromBuilder(formDraft).filter(
                (el): el is FieldFormElement => isFieldFormSlot(el) || isFormDecor(el),
              ),
            },
            access: accessDraft,
          },
        }),
      t.saveSuccess,
      () => setDirty(false),
    );
  };

  /** Переносит выбранный тип в архив. */
  const handleArchive = () => {
    if (activeType) void runAction(() => archiveType.mutateAsync(activeType.id), t.archivedSuccess);
  };

  /** Восстанавливает выбранный тип из архива. */
  const handleRestore = () => {
    if (activeType) void runAction(() => restoreType.mutateAsync(activeType.id), t.restoredSuccess);
  };

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-card" data-resource-types-tab>
      <ResourceTypesSidebar
        search={search}
        isLoading={isLoading}
        liveTypes={liveTypes}
        archivedTypes={archivedTypes}
        activeTypeId={activeType?.id ?? null}
        archiveExpanded={archiveExpanded}
        onSearchChange={setSearch}
        onToggleArchive={() => setArchiveExpanded((v) => !v)}
        onSelect={setSelectedId}
        onCreate={() => setCreateOpen(true)}
      />

      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
        {activeType && rulesDraft && accessDraft ? (
          <>
            <ResourceTypeEditorHeader
              activeType={activeType}
              activeTab={activeTab}
              isArchived={isArchived}
              canSave={dirty && Boolean(rulesDraft.name.trim())}
              isSaving={updateType.isPending}
              isRestoring={restoreType.isPending}
              onSelectTab={setActiveTab}
              onSave={handleSave}
              onArchive={handleArchive}
              onRestore={handleRestore}
            />

            {activeTab === 'rules' ? (
              <ResourceTypeRulesPanel
                draft={rulesDraft}
                allTypes={allTypes}
                currentTypeId={activeType.id}
                readOnly={isArchived}
                onChange={(patch) => {
                  setRulesDraft((prev) => (prev ? { ...prev, ...patch } : prev));
                  setDirty(true);
                }}
              />
            ) : activeTab === 'form' ? (
              <ResourceTypeFormPanel
                typeName={activeType.name}
                definitions={allDefinitions}
                value={formDraft}
                readOnly={isArchived}
                onChange={(next) => {
                  setFormDraft(next);
                  setDirty(true);
                }}
              />
            ) : (
              <ResourceTypeAccessPanel
                access={accessDraft}
                readOnly={isArchived}
                onChange={(next) => {
                  setAccessDraft(next);
                  setDirty(true);
                }}
              />
            )}
          </>
        ) : (
          <>
            <div className="h-14 shrink-0 border-b border-border" />
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
              <p className="text-sm font-medium text-foreground">{t.emptyTypes}</p>
              <p className="max-w-sm text-xs text-muted-foreground">{t.emptyTypesHint}</p>
              <Button type="button" size="default" onClick={() => setCreateOpen(true)}>
                <Plus className="size-4" />
                <span>{t.createType}</span>
              </Button>
            </div>
          </>
        )}
      </section>

      <ResourceTypeCreateDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(created) => setSelectedId(created.id)}
      />
    </div>
  );
}
