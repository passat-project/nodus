import { ExternalLink, Trash2, X } from 'lucide-react';
import {
  ui,
  type FolderTreeNode,
  type ProcessType,
  type ProjectSchemeArea,
  type ProjectSchemeCard,
  type ProjectTypeRole,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Switch } from '@nodus/ui/components/switch';

import { PanelDanger, PanelField, PanelNote } from '../../../../shared/ui/panel/panel-kit.js';
import { SchemeSimpleConditionField } from './scheme-condition-field.js';
import { SchemeCardQuantityFields } from './scheme-inspector-card-quantity.js';
import {
  SchemeCardAssigneeDeadlineFields,
  SchemeCardTitleField,
} from './scheme-inspector-card-title.js';
import { SchemeSelectField, type SchemeSelectOption } from './scheme-select-field.js';

/** Правая инспектор-панель настроек карточки работы схемы проекта (#38 п.2–5, п.9, п.11, п.15). */
export function SchemeCardInspector({
  card,
  areas,
  folderTree,
  taskTypes,
  roles,
  readOnly,
  canManageWorkflow = false,
  locked,
  fired,
  hasFiredEdges = false,
  onChange,
  onDelete,
  onOpenTaskType,
  onClose,
}: {
  card: ProjectSchemeCard;
  areas: readonly ProjectSchemeArea[];
  folderTree: readonly FolderTreeNode[] | null | undefined;
  taskTypes: readonly ProcessType[];
  roles: readonly ProjectTypeRole[];
  readOnly: boolean;
  canManageWorkflow?: boolean;
  locked: boolean;
  fired: boolean;
  hasFiredEdges?: boolean;
  onChange: (next: ProjectSchemeCard) => void;
  onDelete: () => void;
  onOpenTaskType: (typeId: string) => void;
  onClose: () => void;
}) {
  const s = ui.projectScheme.scheme;
  const disabled = readOnly || locked;

  const treeNameById = new Map((folderTree ?? []).map((n) => [n.id, n.name] as const));
  const areaOptions: SchemeSelectOption[] = [
    { value: '__project__', label: s.projectLevel },
    ...areas.map((a) => ({ value: a.id, label: treeNameById.get(a.treeNodeId) ?? a.treeNodeId })),
  ];
  const typeOptions: SchemeSelectOption[] = taskTypes
    .filter((t) => t.category === 'task' && t.archivedAt === null)
    .map((t) => ({ value: t.id, label: t.name }));

  const canEditDescription = card.description === null || card.description.kind === 'literal';
  const descValue =
    card.description && card.description.kind === 'literal'
      ? String(card.description.value ?? '')
      : '';

  return (
    <aside className="flex h-full w-[340px] shrink-0 flex-col overflow-x-hidden border-l border-border bg-muted/20">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <span className="text-sm font-semibold text-foreground">{s.cardLabel}</span>
        <div className="flex items-center gap-1">
          {canManageWorkflow ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title={s.openTaskTypeHint}
              aria-label={s.openTaskTypeHint}
              onClick={() => onOpenTaskType(card.typeId)}
            >
              <ExternalLink className="size-4" strokeWidth={1.75} />
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={ui.common.close}
            onClick={onClose}
          >
            <X className="size-4" strokeWidth={1.75} />
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {locked ? <PanelNote>{s.passedCardLockedHint}</PanelNote> : null}

        <PanelField label={s.cardNameLabel}>
          <Input
            value={card.name}
            maxLength={120}
            disabled={disabled}
            placeholder={s.cardNamePlaceholder}
            onChange={(e) => onChange({ ...card, name: e.target.value })}
          />
        </PanelField>

        <PanelField label={s.cardTypeLabel}>
          <SchemeSelectField
            value={card.typeId}
            options={typeOptions}
            placeholder={s.cardTypePlaceholder}
            ariaLabel={s.cardTypeLabel}
            disabled={disabled || fired}
            onChange={(typeId) => onChange({ ...card, typeId })}
          />
        </PanelField>

        <PanelField label={s.cardAreaLabel}>
          <SchemeSelectField
            value={card.areaId ?? '__project__'}
            options={areaOptions}
            placeholder={s.projectLevel}
            ariaLabel={s.cardAreaLabel}
            disabled={disabled || fired}
            onChange={(val) =>
              onChange({
                ...card,
                areaId: val === '__project__' ? null : val,
                position: val === '__project__' ? { x: 80, y: 180 } : { x: 20, y: 64 },
              })
            }
          />
        </PanelField>

        <SchemeCardTitleField
          title={card.title}
          fallbackName={card.name}
          disabled={disabled}
          onChange={(title) => onChange({ ...card, title })}
        />

        {canEditDescription ? (
          <PanelField label={s.cardDescriptionLabel}>
            <Input
              value={descValue}
              disabled={disabled}
              placeholder={s.cardDescriptionPlaceholder}
              onChange={(e) =>
                onChange({
                  ...card,
                  description: e.target.value ? { kind: 'literal', value: e.target.value } : null,
                })
              }
            />
          </PanelField>
        ) : null}

        <PanelField label={s.cardPlaceLabel}>
          <SchemeSelectField
            value={card.place}
            options={[
              { value: 'area_folder', label: s.placeAreaFolder },
              { value: 'source_subtask', label: s.placeSourceSubtask },
              { value: 'source_related', label: s.placeSourceRelated },
            ]}
            placeholder={s.placeAreaFolder}
            ariaLabel={s.cardPlaceLabel}
            disabled={disabled || fired}
            onChange={(place) => onChange({ ...card, place: place as ProjectSchemeCard['place'] })}
          />
        </PanelField>

        <SchemeCardAssigneeDeadlineFields
          card={card}
          roles={roles}
          disabled={disabled}
          onChange={onChange}
        />

        <PanelField label={s.cardCreatedByLabel}>
          <SchemeSelectField
            value={card.createdBy}
            options={[
              { value: 'scheme', label: s.createdByScheme },
              { value: 'human', label: s.createdByHuman },
            ]}
            placeholder={s.createdByScheme}
            ariaLabel={s.cardCreatedByLabel}
            disabled={disabled || fired}
            onChange={(val) => onChange({ ...card, createdBy: val as 'scheme' | 'human' })}
          />
        </PanelField>

        <SchemeCardQuantityFields
          card={card}
          areas={areas}
          folderTree={folderTree}
          disabled={disabled}
          onChange={onChange}
        />

        <PanelField label={s.cardJoinModeLabel}>
          <SchemeSelectField
            value={card.joinMode}
            options={[
              { value: 'all', label: s.joinAll },
              { value: 'each', label: s.joinEach },
            ]}
            placeholder={s.joinAll}
            ariaLabel={s.cardJoinModeLabel}
            disabled={disabled}
            onChange={(val) => onChange({ ...card, joinMode: val as 'all' | 'each' })}
          />
        </PanelField>

        <SchemeSimpleConditionField
          condition={card.condition}
          disabled={disabled}
          onChange={(condition) => onChange({ ...card, condition })}
        />

        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
          <span className="text-sm text-foreground">{s.cardEnabledLabel}</span>
          <Switch
            checked={card.enabled !== false}
            disabled={readOnly}
            aria-label={s.cardEnabledLabel}
            onCheckedChange={(enabled) => onChange({ ...card, enabled })}
          />
        </label>

        {!readOnly ? (
          fired || hasFiredEdges ? (
            <PanelNote>{s.disableInsteadOfDelete}</PanelNote>
          ) : (
            <PanelDanger icon={Trash2} onClick={onDelete}>
              {s.deleteCard}
            </PanelDanger>
          )
        ) : null}
      </div>
    </aside>
  );
}
