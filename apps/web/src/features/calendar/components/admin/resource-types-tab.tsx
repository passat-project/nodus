import { Archive, MoreHorizontal, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  isFieldFormSlot,
  isFormDecor,
  ui,
  type FieldFormElement,
  type ResourceType,
  type ResourceTypeAccess,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';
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
import { ResourceTypeFormPanel } from './resource-type-form-panel.js';
import {
  ResourceTypeRulesPanel,
  type ResourceTypeRulesDraft,
} from './resource-type-rules-panel.js';
import { ResourceTypesSidebar } from './resource-types-sidebar.js';

type TypeEditorTab = 'rules' | 'form' | 'access';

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

  const activeType = useMemo(
    () =>
      allTypes.find((type) => type.id === selectedId) ?? liveTypes[0] ?? archivedTypes[0] ?? null,
    [allTypes, selectedId, liveTypes, archivedTypes],
  );

  const [rulesDraft, setRulesDraft] = useState<ResourceTypeRulesDraft | null>(null);
  const [formDraft, setFormDraft] = useState<BuilderValue<AttributeExtra>>({
    items: [],
    locks: [],
  });
  const [accessDraft, setAccessDraft] = useState<ResourceTypeAccess | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!activeType) {
      setRulesDraft(null);
      setAccessDraft(null);
      setDirty(false);
      return;
    }
    setRulesDraft(rulesFromType(activeType));
    setFormDraft(attributeToBuilder(activeType.form.fields));
    setAccessDraft(activeType.access);
    setDirty(false);
  }, [activeType]);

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
            <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
              <div className="flex min-w-0 items-center gap-4">
                <h2 className="shrink-0 text-base font-semibold text-foreground">
                  {activeType.name}
                </h2>
                <nav className="flex items-center gap-1" aria-label={t.title}>
                  {(['rules', 'form', 'access'] as const).map((tabKey) => (
                    <button
                      key={tabKey}
                      type="button"
                      onClick={() => setActiveTab(tabKey)}
                      className={cn(
                        'rounded-lg px-3 py-1.5 text-sm whitespace-nowrap transition-colors',
                        activeTab === tabKey
                          ? 'bg-accent font-medium text-foreground'
                          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                      )}
                    >
                      {t.tabs[tabKey]}
                    </button>
                  ))}
                </nav>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {isArchived ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="default"
                    disabled={restoreType.isPending}
                    onClick={() => void handleRestore()}
                  >
                    <RotateCcw className="size-4" />
                    <span>{t.restoreType}</span>
                  </Button>
                ) : (
                  <>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={ui.common.rowMenu}
                        >
                          <MoreHorizontal className="size-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-auto min-w-48">
                        <DropdownMenuItem onClick={() => void handleArchive()}>
                          <Archive className="size-4" />
                          <span>{t.archiveType}</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <Button
                      type="button"
                      size="default"
                      disabled={!dirty || !rulesDraft.name.trim() || updateType.isPending}
                      onClick={() => void handleSave()}
                    >
                      {ui.common.save}
                    </Button>
                  </>
                )}
              </div>
            </div>

            {isArchived ? (
              <div className="flex items-center border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
                {t.archivedBanner}
              </div>
            ) : null}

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
