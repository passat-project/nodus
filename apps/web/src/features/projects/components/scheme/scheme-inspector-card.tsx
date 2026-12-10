import { ExternalLink, Trash2 } from 'lucide-react';
import {
  ui,
  type FolderTreeNode,
  type ProcessType,
  type ProjectSchemeArea,
  type ProjectSchemeCard,
  type ProjectTypeRole,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';

import {
  PanelAction,
  PanelDanger,
  PanelField,
  PanelNote,
  SwitchRow,
} from '../../../../shared/ui/panel/panel-kit.js';
import { SidePanel } from '../../../../shared/ui/panel/side-panel.js';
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
  onMoveArea,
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
  /** Перенос карточки в другую область / на уровень проекта с пересчётом координат (#1377). */
  onMoveArea?: (targetAreaId: string | null) => void;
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
    <SidePanel open title={s.cardLabel} onClose={onClose}>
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
        <div className="flex flex-col gap-1">
          <SchemeSelectField
            value={card.typeId}
            options={typeOptions}
            placeholder={s.cardTypePlaceholder}
            ariaLabel={s.cardTypeLabel}
            disabled={disabled || fired}
            onChange={(typeId) => onChange({ ...card, typeId })}
          />
          {canManageWorkflow ? (
            <PanelAction icon={ExternalLink} onClick={() => onOpenTaskType(card.typeId)}>
              {s.openTaskTypeAction}
            </PanelAction>
          ) : null}
        </div>
      </PanelField>

      <PanelField label={s.cardAreaLabel}>
        <SchemeSelectField
          value={card.areaId ?? '__project__'}
          options={areaOptions}
          placeholder={s.projectLevel}
          ariaLabel={s.cardAreaLabel}
          disabled={disabled || fired}
          onChange={(val) => {
            const targetAreaId = val === '__project__' ? null : val;
            if (onMoveArea) onMoveArea(targetAreaId);
            else onChange({ ...card, areaId: targetAreaId });
          }}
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

      <SwitchRow
        title={s.cardEnabledLabel}
        checked={card.enabled !== false}
        disabled={readOnly}
        onChange={(enabled) => onChange({ ...card, enabled })}
      />

      {!readOnly ? (
        fired || hasFiredEdges ? (
          <PanelNote>{s.disableInsteadOfDelete}</PanelNote>
        ) : (
          <PanelDanger icon={Trash2} onClick={onDelete}>
            {s.deleteCard}
          </PanelDanger>
        )
      ) : null}
    </SidePanel>
  );
}
