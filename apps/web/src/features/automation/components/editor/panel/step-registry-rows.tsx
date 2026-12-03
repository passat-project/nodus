import { ui, type CatalogStep, type ProcessCategory } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useRegistries } from '../../../../../shared/registries/api/registries-api.js';
import { ModeChoices } from '../../../../../shared/ui/panel/panel-kit.js';
import { PhraseRow } from './condition-phrase.js';
import { StepWritesEditor } from './step-writes-editor.js';

type RegistryRowStep =
  | Extract<CatalogStep, { kind: 'add_registry_row' }>
  | Extract<CatalogStep, { kind: 'update_registry_row' }>;

/**
 * Редактор шагов «Добавить строку в реестр» и «Изменить строку реестра» (#636):
 * выбор целевого реестра, рамки поиска (`self` | `folder` | `project`),
 * режима обновления (`latest` | `all`) и значений колонок (`StepWritesEditor`).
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
  const editableRegistries =
    step.kind === 'update_registry_row' ? registries.filter((r) => !r.appendOnly) : registries;
  const t = ui.registries.steps;

  return (
    <>
      <PhraseRow label={t.pickRegistry}>
        <Select
          value={step.registryId || undefined}
          disabled={readOnly}
          onValueChange={(registryId) => onChange({ ...step, registryId })}
        >
          <SelectTrigger className="w-64 min-w-0" aria-label={t.pickRegistry}>
            <SelectValue placeholder={t.pickRegistry} />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {editableRegistries.map((reg) => (
              <SelectItem key={reg.id} value={reg.id}>
                {reg.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PhraseRow>

      {step.kind === 'update_registry_row' ? (
        <>
          <PhraseRow label={t.scopeLabel}>
            <ModeChoices<'self' | 'folder' | 'project'>
              value={step.scope}
              disabled={readOnly}
              ariaLabel={t.scopeLabel}
              options={[
                { value: 'self', label: t.scopeSelf, hint: '' },
                { value: 'folder', label: t.scopeFolder, hint: '' },
                { value: 'project', label: t.scopeProject, hint: '' },
              ]}
              onChange={(scope) => onChange({ ...step, scope })}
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
      ) : null}

      <PhraseRow label={t.writesLabel}>
        <StepWritesEditor
          writes={step.writes}
          category={category}
          readOnly={readOnly}
          onChange={(writes) => onChange({ ...step, writes })}
        />
      </PhraseRow>
    </>
  );
}
