import {
  PROJECT_SCHEME_LIMITS,
  ui,
  type FormulaNode,
  type ProjectSchemeCard,
  type ProjectTypeRole,
} from '@nodus/contracts';
import { Badge } from '@nodus/ui/components/badge';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';

import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { SchemeSelectField, type SchemeSelectOption } from './scheme-select-field.js';

/** Определяет режим отображения AST-формулы названия задачи без потери сложных узлов. */
function titleFormulaMode(
  node: FormulaNode,
): 'literal' | 'folder_name' | 'project_name' | 'complex' {
  if (node.kind === 'literal') return 'literal';
  if (node.kind === 'system' && node.key === 'name') {
    if (node.source.kind === 'project') return 'project_name';
    if (node.source.kind === 'self' && node.entity === 'node') return 'folder_name';
  }
  return 'complex';
}

/**
 * Безопасный редактор формулы названия создаваемой задачи (`FormulaNode`, #38 п.2):
 * поддерживает текст, системные поля (`folder.name`, `project.name`) и бережно
 * сохраняет сложные AST-формулы (например `concat` из посева) без перезаписи.
 */
export function SchemeCardTitleField({
  title,
  fallbackName,
  disabled,
  onChange,
}: {
  title: FormulaNode;
  fallbackName: string;
  disabled: boolean;
  onChange: (next: FormulaNode) => void;
}) {
  const s = ui.projectScheme.scheme;
  const mode = titleFormulaMode(title);

  if (mode === 'complex') {
    return (
      <PanelField label={s.cardTitleFormulaLabel}>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent/50 px-3 py-2">
          <Badge variant="secondary" className="h-5 shrink-0 leading-none font-normal">
            <span className="optical-center">{s.cardTitleFormulaBadge}</span>
          </Badge>
          {!disabled ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-auto min-h-7 shrink-0 px-2 py-1 text-xs whitespace-nowrap"
              onClick={() => onChange({ kind: 'literal', value: fallbackName })}
            >
              {s.cardTitleResetToText}
            </Button>
          ) : null}
        </div>
      </PanelField>
    );
  }

  return (
    <PanelField label={s.cardTitleFormulaLabel}>
      <div className="flex flex-col gap-2">
        <SchemeSelectField
          value={mode}
          options={[
            { value: 'literal', label: s.cardTitleModeLiteral },
            { value: 'folder_name', label: s.cardTitleModeFolder },
            { value: 'project_name', label: s.cardTitleModeProject },
          ]}
          placeholder={s.cardTitleModeLiteral}
          ariaLabel={s.cardTitleFormulaLabel}
          disabled={disabled}
          onChange={(nextMode) => {
            if (nextMode === 'folder_name') {
              onChange({ kind: 'system', source: { kind: 'self' }, entity: 'node', key: 'name' });
            } else if (nextMode === 'project_name') {
              onChange({
                kind: 'system',
                source: { kind: 'project' },
                entity: 'project',
                key: 'name',
              });
            } else {
              onChange({ kind: 'literal', value: fallbackName });
            }
          }}
        />
        {mode === 'literal' && title.kind === 'literal' ? (
          <Input
            value={String(title.value ?? '')}
            disabled={disabled}
            placeholder={s.cardTitleFormulaPlaceholder}
            onChange={(e) => onChange({ kind: 'literal', value: e.target.value })}
          />
        ) : null}
      </div>
    </PanelField>
  );
}

/** Секция настройки исполнителя (роль / выбор запускающим) и срока карточки работы (#38 п.2). */
export function SchemeCardAssigneeDeadlineFields({
  card,
  roles,
  disabled,
  onChange,
}: {
  card: ProjectSchemeCard;
  roles: readonly ProjectTypeRole[];
  disabled: boolean;
  onChange: (next: ProjectSchemeCard) => void;
}) {
  const s = ui.projectScheme.scheme;
  const rs = ui.projectScheme.roles;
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
  const onDeadlineKind = (kind: string) =>
    onChange({
      ...card,
      deadline:
        kind === 'workdays'
          ? { kind: 'workdays', days: 5 }
          : kind === 'ask'
            ? { kind: 'ask' }
            : { kind: 'none' },
    });

  return (
    <>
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
              } else onChange({ ...card, assignee: { kind: 'project_role', role: 'manager' } });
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
            onChange={onDeadlineKind}
          />
          {card.deadline.kind === 'workdays' ? (
            <Input
              type="number"
              min={1}
              max={PROJECT_SCHEME_LIMITS.workdaysMax}
              value={card.deadline.days}
              disabled={disabled}
              aria-label={s.cardDeadlineDaysLabel}
              onChange={(e) => {
                const raw = Number.parseInt(e.target.value || '1', 10) || 1;
                const days = Math.min(PROJECT_SCHEME_LIMITS.workdaysMax, Math.max(1, raw));
                onChange({ ...card, deadline: { kind: 'workdays', days } });
              }}
            />
          ) : null}
        </div>
      </PanelField>
    </>
  );
}
