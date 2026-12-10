import { useState } from 'react';
import type {
  CatalogStep,
  CatalogStepKind,
  ProcessCategory,
  WorkflowDraftDocument,
  WorkflowDraftTransition,
} from '@nodus/contracts';
import { WORKFLOW_STEPS_BY_CATEGORY, ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import {
  addCatalogStep,
  canAddStep,
  catalogStepsOf,
  moveCatalogStep,
  newCatalogStep,
  removeCatalogStepAt,
  updateCatalogStepAt,
} from '../../../model/step-model.js';
import { AddRuleMenu } from './condition-phrase.js';
import { AssignNumberRule } from './assign-number-rule.js';
import { StepCard } from './step-card.js';
import { RulesSection } from './transition-sections.js';
import { usePatchRules } from './use-patch-rules.js';
import { useStepLookups } from './use-step-lookups.js';

const CATALOG_ORDER: readonly CatalogStepKind[] = [
  'set_fields',
  'set_participants',
  'link_records',
  'transition',
  'for_each',
  'notify',
  'post_message',
  'create_tasks',
  'create_folders_from_tree',
  'add_registry_row',
  'update_registry_row',
  'delete_registry_row',
];

/**
 * Раздел «Шаги» окна настроек кнопки и действия (#634, unified-model §7
 * «Шаги — одно место»): один список `rules.steps`. Вверху — «До смены
 * статуса» (ветвление и номер решаются при нажатии раньше остальных), ниже
 * — шаги каталога по порядку: свёрнутая карточка читается фразой «что
 * сделает», развёрнутая — конструктор той же грамматики, что проверки.
 */
export function StepsSection({
  owner,
  kind,
  document: doc,
  category,
  typeId,
  readOnly,
}: {
  owner:
    | Pick<WorkflowDraftTransition, 'id' | 'rules' | 'toStageId'>
    | Pick<WorkflowDraftTransition, 'id' | 'rules'>;
  kind: 'transition' | 'action';
  document: WorkflowDraftDocument;
  category: ProcessCategory;
  typeId: string;
  readOnly: boolean;
}) {
  const s = ui.automation.steps;
  const patch = usePatchRules(owner, kind);
  const steps = catalogStepsOf(owner.rules);
  const lookups = useStepLookups(doc, owner.rules.steps);
  // Только что добавленный шаг открывается сразу — его надо донастроить.
  const [fresh, setFresh] = useState<string | null>(null);
  const allowed = WORKFLOW_STEPS_BY_CATEGORY[category] as readonly string[];
  const kinds = CATALOG_ORDER.filter((k) => allowed.includes(k));
  const types = lookups.types.filter((type) => type.archivedAt === null);

  const add = (stepKind: CatalogStepKind) => {
    const step = newCatalogStep(stepKind, category);
    setFresh(step.id ?? null);
    patch(addCatalogStep(owner.rules, step));
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-[13px] break-words text-muted-foreground">
        {kind === 'action' ? s.leadAction : s.lead}
      </p>

      {kind === 'transition' && 'toStageId' in owner ? (
        <div className="flex min-w-0 flex-col gap-3">
          <NodeLabel label={s.before} />
          <RulesSection
            transition={owner as WorkflowDraftTransition}
            document={doc}
            readOnly={readOnly}
            category={category}
            typeId={typeId}
          />
        </div>
      ) : category === 'task' || category === 'project' ? (
        <div className="flex min-w-0 flex-col gap-3">
          <NodeLabel label={s.before} />
          <AssignNumberRule
            transition={owner as WorkflowDraftTransition}
            typeId={typeId}
            readOnly={readOnly}
            patch={patch}
          />
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-2">
        <NodeLabel label={s.after} count={steps.length > 0 ? steps.length : undefined} />
        {steps.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {kind === 'action' ? s.emptyAction : s.empty}
          </p>
        ) : null}
        {steps.map((step, index) => (
          <StepCard<CatalogStep>
            key={step.id ?? `${step.kind}:${index}`}
            step={step}
            number={String(index + 1)}
            index={index}
            count={steps.length}
            category={category}
            typeId={typeId}
            types={types}
            lookups={lookups}
            readOnly={readOnly}
            defaultOpen={step.id !== undefined && step.id === fresh}
            onChange={(next) => patch(updateCatalogStepAt(owner.rules, index, next))}
            onMove={(to) => patch(moveCatalogStep(owner.rules, index, to))}
            onRemove={() => patch(removeCatalogStepAt(owner.rules, index))}
          />
        ))}
        {readOnly || !canAddStep(owner.rules) ? null : (
          <AddRuleMenu
            label={s.add}
            items={kinds.map((stepKind) => ({
              id: stepKind,
              label: s.kinds[stepKind],
              title: s.kindHints[stepKind],
              onSelect: () => add(stepKind),
            }))}
          />
        )}
      </div>
    </div>
  );
}
