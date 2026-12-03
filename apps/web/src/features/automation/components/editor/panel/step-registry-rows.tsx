import { useMemo } from 'react';
import {
  customFieldKey,
  ui,
  type CatalogStep,
  type CustomFieldDefinition,
  type ProcessCategory,
  type RegistryRowStepScope,
} from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { useRegistries } from '../../../../../shared/registries/api/registries-api.js';
import { ModeChoices } from '../../../../../shared/ui/panel/panel-kit.js';
import { PhraseRow } from './condition-phrase.js';
import { RegistryStepFilters } from './step-registry-filters.js';
import { StepWritesEditor } from './step-writes-editor.js';

type RegistryRowStep =
  | Extract<CatalogStep, { kind: 'add_registry_row' }>
  | Extract<CatalogStep, { kind: 'update_registry_row' }>
  | Extract<CatalogStep, { kind: 'delete_registry_row' }>;

/**
 * Редактор шагов работы с реестрами (#636):
 * - «Добавить строку» — выбор реестра, колонок и опционального поля сохранения ссылки (`saveToField`);
 * - «Изменить строку» и «Удалить строку» — поиск без ручного ID: по полю-ссылке текущей записи
 *   (`ref_field`) или по рамке (`self`/`folder`/`project`/`all`) + динамическим условиям `where`.
 */
export function RegistryStepRows({
  step,
  category,
  readOnly,
  onChange,
}: {
  step: RegistryRowStep;
  category: ProcessCategory;
  readOnly: boolean;
  onChange: (next: RegistryRowStep) => void;
}) {
  const { data: registries = [] } = useRegistries();
  const { data: allDefinitionsData } = useCustomFieldDefinitions();
  const allDefinitions = useMemo(() => allDefinitionsData ?? [], [allDefinitionsData]);
  const { data: hostDefsData } = useCustomFieldDefinitions(category);
  const hostDefinitions = useMemo(
    () => (hostDefsData ?? []) as CustomFieldDefinition[],
    [hostDefsData],
  );
  const t = ui.registries.steps;

  /** Колонки выбранного реестра (для конструктора условий поиска). */
  const registryColumns = useMemo(
    () =>
      step.registryId
        ? allDefinitions.filter((d) => d.bindings.registryIds.includes(step.registryId))
        : [],
    [allDefinitions, step.registryId],
  );

  /** Редактируемые колонки выбранного реестра (без счётчиков и формул привязки). */
  const editableColumns = useMemo(
    () =>
      registryColumns.filter((d) => d.type !== 'counter' && !d.bindingFormulas?.[step.registryId]),
    [registryColumns, step.registryId],
  );

  /** Атрибуты текущей записи типа `registry_row`, указывающие на выбранный реестр. */
  const refFieldsForRegistry = useMemo(
    () =>
      hostDefinitions.filter(
        (d) =>
          d.type === 'registry_row' &&
          (!step.registryId || d.settings.registryId === step.registryId),
      ),
    [hostDefinitions, step.registryId],
  );

  return (
    <>
      <PhraseRow label={t.pickRegistry}>
        <Select
          value={step.registryId || undefined}
          disabled={readOnly}
          onValueChange={(registryId) => {
            if (step.kind === 'add_registry_row') {
              onChange({ ...step, registryId, saveToField: null, writes: [] });
            } else if (step.kind === 'update_registry_row') {
              onChange({ ...step, registryId, refField: null, where: [], writes: [] });
            } else {
              onChange({ ...step, registryId, refField: null, where: [] });
            }
          }}
        >
          <SelectTrigger className="w-64 min-w-0" aria-label={t.pickRegistry}>
            <SelectValue placeholder={t.pickRegistry} />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {registries.map((reg) => (
              <SelectItem key={reg.id} value={reg.id}>
                {reg.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PhraseRow>

      {step.kind === 'add_registry_row' && refFieldsForRegistry.length > 0 ? (
        <PhraseRow label={t.saveToFieldLabel}>
          <Select
            value={step.saveToField ?? '__none__'}
            disabled={readOnly}
            onValueChange={(val) =>
              onChange({
                ...step,
                saveToField: val === '__none__' ? null : (val as typeof step.saveToField),
              })
            }
          >
            <SelectTrigger className="w-64 min-w-0" aria-label={t.saveToFieldLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              <SelectItem value="__none__">{t.saveToFieldNone}</SelectItem>
              {refFieldsForRegistry.map((field) => (
                <SelectItem key={field.id} value={customFieldKey(field.id)}>
                  {field.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PhraseRow>
      ) : null}

      {step.kind === 'update_registry_row' || step.kind === 'delete_registry_row' ? (
        <>
          <PhraseRow label={t.scopeLabel}>
            <Select
              value={step.scope}
              disabled={readOnly}
              onValueChange={(scope) =>
                onChange({
                  ...step,
                  scope: scope as RegistryRowStepScope,
                  ...(scope !== 'ref_field' ? { refField: null } : {}),
                })
              }
            >
              <SelectTrigger className="w-64 min-w-0" aria-label={t.scopeLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="nokey">
                <SelectItem value="self">{t.scopeSelf}</SelectItem>
                <SelectItem value="ref_field">{t.scopeRefField}</SelectItem>
                <SelectItem value="folder">{t.scopeFolder}</SelectItem>
                <SelectItem value="project">{t.scopeProject}</SelectItem>
                <SelectItem value="all">{t.scopeAll}</SelectItem>
              </SelectContent>
            </Select>
          </PhraseRow>

          {step.scope === 'ref_field' ? (
            <PhraseRow label={t.refFieldLabel}>
              {refFieldsForRegistry.length === 0 ? (
                <span className="flex h-8 items-center text-xs text-muted-foreground">
                  {t.refFieldEmpty}
                </span>
              ) : (
                <Select
                  value={step.refField ?? undefined}
                  disabled={readOnly}
                  onValueChange={(val) =>
                    onChange({ ...step, refField: val as typeof step.refField })
                  }
                >
                  <SelectTrigger className="w-64 min-w-0" aria-label={t.refFieldLabel}>
                    <SelectValue placeholder={t.refFieldPlaceholder} />
                  </SelectTrigger>
                  <SelectContent position="popper" className="nokey">
                    {refFieldsForRegistry.map((field) => (
                      <SelectItem key={field.id} value={customFieldKey(field.id)}>
                        {field.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </PhraseRow>
          ) : (
            <>
              <PhraseRow label={t.whereLabel}>
                <RegistryStepFilters
                  filters={step.where}
                  registryColumns={registryColumns}
                  hostDefinitions={hostDefinitions}
                  category={category}
                  readOnly={readOnly}
                  onChange={(where) => onChange({ ...step, where })}
                />
              </PhraseRow>
              <PhraseRow label={t.matchLabel}>
                <ModeChoices<'latest' | 'all'>
                  value={step.match}
                  disabled={readOnly}
                  ariaLabel={t.matchLabel}
                  options={[
                    { value: 'latest', label: t.matchLatest, hint: '' },
                    { value: 'all', label: t.matchAll, hint: '' },
                  ]}
                  onChange={(match) => onChange({ ...step, match })}
                />
              </PhraseRow>
            </>
          )}
        </>
      ) : null}

      {step.kind === 'add_registry_row' || step.kind === 'update_registry_row' ? (
        <PhraseRow label={t.writesLabel}>
          <StepWritesEditor
            writes={step.writes}
            category={category}
            includeSystemFields={false}
            targetDefinitions={editableColumns}
            readOnly={readOnly}
            onChange={(writes) => onChange({ ...step, writes })}
          />
        </PhraseRow>
      ) : null}
    </>
  );
}
