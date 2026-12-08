import { ExternalLink, Trash2, X } from 'lucide-react';
import type {
  FolderTreeNode,
  ProcessType,
  ProjectSchemeArea,
  ProjectSchemeCard,
  ProjectTypeRole,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Switch } from '@nodus/ui/components/switch';

import { PanelDanger, PanelField, PanelNote } from '../../../../shared/ui/panel/panel-kit.js';
import { SchemeCardQuantityFields } from './scheme-inspector-card-quantity.js';
import { SchemeSelectField, type SchemeSelectOption } from './scheme-select-field.js';

/** Правая инспектор-панель настроек карточки работы схемы проекта (#38 п.2–5, п.9, п.15). */
export function SchemeCardInspector({
  card,
  areas,
  folderTree,
  taskTypes,
  roles,
  readOnly,
  locked,
  fired,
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
  /** Пройдена для всех папок области — настройки заблокированы. */
  locked: boolean;
  /** Хотя бы раз сработала — нельзя удалять и менять тип/область/режим создания. */
  fired: boolean;
  onChange: (next: ProjectSchemeCard) => void;
  onDelete: () => void;
  onOpenTaskType: (typeId: string) => void;
  onClose: () => void;
}) {
  const s = ui.projectScheme.scheme;
  const rs = ui.projectScheme.roles;
  const disabled = readOnly || locked;

  const treeNameById = new Map((folderTree ?? []).map((n) => [n.id, n.name] as const));
  const areaOptions: SchemeSelectOption[] = [
    { value: '__project__', label: s.projectLevel },
    ...areas.map((a) => ({ value: a.id, label: treeNameById.get(a.treeNodeId) ?? a.treeNodeId })),
  ];
  const typeOptions: SchemeSelectOption[] = taskTypes
    .filter((t) => t.category === 'task' && t.archivedAt === null)
    .map((t) => ({ value: t.id, label: t.name }));

  const assigneeKindOptions: SchemeSelectOption[] = [
    { value: 'project_role', label: s.assigneeBuiltinRole },
    ...(roles.length > 0 ? [{ value: 'project_type_role', label: s.assigneeTypeRole }] : []),
    { value: 'ask', label: s.assigneeAsk },
  ];
  const builtinRoleOptions: SchemeSelectOption[] = [
    { value: 'manager', label: rs.builtinManager },
    { value: 'assistant', label: rs.builtinAssistant },
    { value: 'participant', label: rs.builtinParticipant },
    { value: 'observer', label: rs.builtinObserver },
  ];
  const typeRoleOptions: SchemeSelectOption[] = roles.map((r) => ({
    value: r.fieldId,
    label: r.name,
  }));

  const titleValue = card.title.kind === 'literal' ? String(card.title.value ?? '') : card.name;

  return (
    <aside className="flex h-full w-[340px] shrink-0 flex-col overflow-x-hidden border-l border-border bg-muted/20">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <span className="text-sm font-semibold text-foreground">{s.cardLabel}</span>
        <div className="flex items-center gap-1">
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

        <PanelField label={s.cardTitleFormulaLabel}>
          <Input
            value={titleValue}
            disabled={disabled}
            placeholder={s.cardTitleFormulaPlaceholder}
            onChange={(e) =>
              onChange({ ...card, title: { kind: 'literal', value: e.target.value } })
            }
          />
        </PanelField>

        <PanelField label={s.cardAssigneeLabel}>
          <div className="flex flex-col gap-2">
            <SchemeSelectField
              value={card.assignee.kind}
              options={assigneeKindOptions}
              placeholder={s.cardAssigneeLabel}
              ariaLabel={s.cardAssigneeLabel}
              disabled={disabled}
              onChange={(kind) => {
                if (kind === 'ask') onChange({ ...card, assignee: { kind: 'ask' } });
                else if (kind === 'project_type_role' && roles[0]) {
                  onChange({
                    ...card,
                    assignee: { kind: 'project_type_role', fieldId: roles[0].fieldId },
                  });
                } else {
                  onChange({ ...card, assignee: { kind: 'project_role', role: 'manager' } });
                }
              }}
            />
            {card.assignee.kind === 'project_role' ? (
              <SchemeSelectField
                value={card.assignee.role}
                options={builtinRoleOptions}
                placeholder={s.cardAssigneeRoleLabel}
                ariaLabel={s.cardAssigneeRoleLabel}
                disabled={disabled}
                onChange={(role) =>
                  onChange({
                    ...card,
                    assignee: {
                      kind: 'project_role',
                      role: role as 'manager' | 'assistant' | 'participant' | 'observer',
                    },
                  })
                }
              />
            ) : card.assignee.kind === 'project_type_role' ? (
              <SchemeSelectField
                value={card.assignee.fieldId}
                options={typeRoleOptions}
                placeholder={s.cardAssigneeRoleLabel}
                ariaLabel={s.cardAssigneeRoleLabel}
                disabled={disabled}
                onChange={(fieldId) =>
                  onChange({ ...card, assignee: { kind: 'project_type_role', fieldId } })
                }
              />
            ) : null}
          </div>
        </PanelField>

        <PanelField label={s.cardDeadlineLabel}>
          <div className="flex flex-col gap-2">
            <SchemeSelectField
              value={card.deadline.kind}
              options={[
                { value: 'none', label: s.deadlineNone },
                { value: 'workdays', label: s.deadlineWorkdays },
                { value: 'ask', label: s.deadlineAsk },
              ]}
              placeholder={s.deadlineNone}
              ariaLabel={s.cardDeadlineLabel}
              disabled={disabled}
              onChange={(kind) => {
                if (kind === 'workdays') {
                  onChange({ ...card, deadline: { kind: 'workdays', days: 5 } });
                } else if (kind === 'ask') {
                  onChange({ ...card, deadline: { kind: 'ask' } });
                } else {
                  onChange({ ...card, deadline: { kind: 'none' } });
                }
              }}
            />
            {card.deadline.kind === 'workdays' ? (
              <Input
                type="number"
                min={1}
                max={3650}
                value={card.deadline.days}
                disabled={disabled}
                aria-label={s.cardDeadlineDaysLabel}
                onChange={(e) => {
                  const days = Math.max(1, Number.parseInt(e.target.value || '1', 10) || 1);
                  onChange({ ...card, deadline: { kind: 'workdays', days } });
                }}
              />
            ) : null}
          </div>
        </PanelField>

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

        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
          <span className="text-sm text-foreground">{s.cardEnabledLabel}</span>
          <Switch
            checked={card.enabled !== false}
            disabled={readOnly}
            aria-label={s.cardEnabledLabel}
            onCheckedChange={(enabled) => onChange({ ...card, enabled })}
          />
        </label>

        {!readOnly ? (
          fired ? (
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
