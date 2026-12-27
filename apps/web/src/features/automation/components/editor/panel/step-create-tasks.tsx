import type {
  CatalogStep,
  CustomFieldDefinition,
  ProcessCategory,
  ProcessType,
  WorkflowNestedStep,
} from '@nodus/contracts';
import { customFieldKey, ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { ModeChoices, SwitchRow } from '../../../../../shared/ui/panel/panel-kit.js';
import { PhraseRow } from './condition-phrase.js';
import { StepDepartmentsPicker } from './step-departments-picker.js';
import { useAllTaskTemplates } from './use-all-task-templates.js';

type CreateTasks = Extract<CatalogStep | WorkflowNestedStep, { kind: 'create_tasks' }>;
type Place = CreateTasks['place'];

const PLACES: readonly Place['kind'][] = [
  'same_folder',
  'window_folder',
  'ref_field',
  'project_root',
  'subtask',
  'related',
];
const PICK_TYPES = new Set([
  'user',
  'enum',
  'department',
  'project',
  'counterparty',
  'task',
  'letter',
  'node',
  'registry_row',
]);
const DEPARTMENTS = '__departments__';
const EMPLOYEES = '__employees__';

/**
 * Строки шага «Создать задачи по шаблону» (#436): «Шаблон» (тип → его
 * шаблон, одним списком с группами по типам) · «Где» · «Сколько» (одна /
 * по задаче на каждое отмеченное — источник галочек) · «Повтор» (защита,
 * по умолчанию включена). Шаблон правится в разделе «Шаблоны» типа.
 */
export function CreateTasksRows({
  step,
  category,
  types,
  readOnly,
  onChange,
}: {
  step: CreateTasks;
  category: ProcessCategory;
  types: readonly ProcessType[];
  readOnly: boolean;
  onChange: (step: CreateTasks) => void;
}) {
  const t = ui.automation.templates;
  const templates = useAllTaskTemplates(types);
  const definitions = (useCustomFieldDefinitions(category).data ?? []) as CustomFieldDefinition[];
  const folderFields = definitions.filter((d) => d.type === 'node');
  const pickFields = definitions.filter((d) => PICK_TYPES.has(d.type));
  const taskTypes = types.filter((type) => type.category === 'task');
  const places = PLACES.filter((kind) => {
    if (category === 'task') return true;
    if (category === 'project') {
      return kind !== 'same_folder' && kind !== 'subtask' && kind !== 'related';
    }
    return kind !== 'subtask' && kind !== 'related';
  });
  const setPlace = (kind: Place['kind']) =>
    onChange({
      ...step,
      place:
        kind === 'ref_field'
          ? { kind, field: folderFields[0] ? customFieldKey(folderFields[0].id) : ('cf.' as never) }
          : kind === 'related'
            ? { kind, relation: 'relates' }
            : { kind },
    });

  return (
    <>
      <PhraseRow label={t.step.rowTemplate}>
        <Select
          value={step.templateId || undefined}
          disabled={readOnly || templates.length === 0}
          onValueChange={(templateId) => onChange({ ...step, templateId })}
        >
          <SelectTrigger className="w-72 min-w-0" aria-label={t.step.rowTemplate}>
            <SelectValue
              placeholder={
                templates.length === 0 ? t.step.templateNone : t.step.templatePlaceholder
              }
            />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {taskTypes.map((type) =>
              templates
                .filter((template) => template.typeId === type.id && template.archivedAt === null)
                .map((template) => (
                  <SelectItem key={template.id} value={template.id}>
                    {`${type.name} · ${template.name}`}
                  </SelectItem>
                )),
            )}
          </SelectContent>
        </Select>
      </PhraseRow>

      <PhraseRow label={t.step.rowPlace}>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Select
            value={step.place.kind}
            disabled={readOnly}
            onValueChange={(kind) => setPlace(kind as Place['kind'])}
          >
            <SelectTrigger className="w-60 min-w-0" aria-label={t.step.rowPlace}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {places.map((kind) => (
                <SelectItem
                  key={kind}
                  value={kind}
                  disabled={kind === 'ref_field' && folderFields.length === 0}
                >
                  {t.step.places[kind]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {step.place.kind === 'ref_field' ? (
            <Select
              value={step.place.field}
              disabled={readOnly}
              onValueChange={(field) =>
                onChange({ ...step, place: { kind: 'ref_field', field: field as never } })
              }
            >
              <SelectTrigger className="w-52 min-w-0" aria-label={t.step.places.ref_field}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                {folderFields.map((d) => (
                  <SelectItem key={d.id} value={customFieldKey(d.id)}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {step.place.kind === 'related' ? (
            <Select
              value={step.place.relation}
              disabled={readOnly}
              onValueChange={(relation) =>
                onChange({
                  ...step,
                  place: { kind: 'related', relation: relation as 'relates' },
                })
              }
            >
              <SelectTrigger className="w-44 min-w-0" aria-label={ui.automation.steps.rowRelation}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                {(['relates', 'blocks', 'precedes', 'duplicates'] as const).map((relation) => (
                  <SelectItem key={relation} value={relation}>
                    {ui.automation.steps.relations[relation]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
      </PhraseRow>

      <PhraseRow label={t.step.rowMode}>
        <ModeChoices<'single' | 'per_value' | 'rows'>
          value={step.mode.kind}
          disabled={readOnly}
          ariaLabel={t.step.rowMode}
          options={[
            { value: 'single', label: t.step.modes.single, hint: t.step.modeHints.single },
            { value: 'per_value', label: t.step.modes.per_value, hint: t.step.modeHints.per_value },
            { value: 'rows', label: t.step.modes.rows, hint: t.step.modeHints.rows },
          ]}
          onChange={(kind) => {
            const { form: prevForm, ...rest } = step;
            onChange({
              ...rest,
              // Тумблер «Дозаполнить задачу в окне» допустим только в режиме `single`:
              // при переключении в `rows`/`per_value` сбрасываем `form`, чтобы скрытый флаг не блокировал публикацию.
              ...(kind === 'single' && prevForm !== undefined ? { form: prevForm } : {}),
              mode:
                kind === 'single' || kind === 'rows'
                  ? { kind }
                  : {
                      kind,
                      // Задание смежникам — основной случай: подразделения
                      // (список настройщик заполняет ниже), поле — по выбору.
                      source: { kind: 'departments', ids: [] },
                    },
            });
          }}
        />
        {step.mode.kind === 'per_value' ? (
          <Select
            value={
              step.mode.source.kind === 'departments'
                ? DEPARTMENTS
                : step.mode.source.kind === 'employees'
                  ? EMPLOYEES
                  : step.mode.source.field
            }
            disabled={readOnly}
            onValueChange={(value) =>
              onChange({
                ...step,
                mode: {
                  kind: 'per_value',
                  source:
                    value === DEPARTMENTS
                      ? { kind: 'departments', ids: [] }
                      : value === EMPLOYEES
                        ? { kind: 'employees' }
                        : { kind: 'field', field: value as never },
                },
              })
            }
          >
            <SelectTrigger className="w-60 min-w-0" aria-label={t.step.pickSource}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              <SelectItem value={DEPARTMENTS}>{t.step.pickDepartments}</SelectItem>
              <SelectItem value={EMPLOYEES}>{t.step.pickEmployees}</SelectItem>
              {pickFields.map((d) => (
                <SelectItem key={d.id} value={customFieldKey(d.id)}>
                  {d.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </PhraseRow>
      {step.mode.kind === 'per_value' && step.mode.source.kind === 'departments' ? (
        <PhraseRow label={t.step.pickDepartmentsList}>
          <StepDepartmentsPicker
            ids={step.mode.source.ids}
            readOnly={readOnly}
            onChange={(ids) =>
              onChange({
                ...step,
                mode: { kind: 'per_value', source: { kind: 'departments', ids } },
              })
            }
          />
        </PhraseRow>
      ) : null}

      {step.mode.kind === 'single' ? (
        <PhraseRow label={t.step.rowForm}>
          <SwitchRow
            title={t.step.form}
            hint={t.step.formHint}
            checked={step.form === true}
            disabled={readOnly}
            onChange={(form) => onChange({ ...step, form })}
          />
        </PhraseRow>
      ) : null}

      <PhraseRow label={t.step.rowGuard}>
        <SwitchRow
          title={t.step.untilClosed}
          hint={t.step.untilClosedHint}
          checked={step.untilClosed}
          disabled={readOnly}
          onChange={(untilClosed) => onChange({ ...step, untilClosed })}
        />
      </PhraseRow>
    </>
  );
}
