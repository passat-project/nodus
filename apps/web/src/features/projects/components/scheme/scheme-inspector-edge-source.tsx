import type { ProcessType, ProjectSchemeCard, ProjectSchemeEdge } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { useWorkflowDetail } from '../../../../shared/workflow/workflow-api.js';
import { SchemeSelectField, type SchemeSelectOption } from './scheme-select-field.js';

type CardEdgeSource = Extract<ProjectSchemeEdge['source'], { kind: 'card' }>;

/**
 * Поля источника «Карточка работы» в инспекторе связи схемы (#38 п.7–8):
 * выбор карточки, триггера и статуса / кнопки / действия / атрибута (`field_changed`).
 */
export function SchemeEdgeCardSourceFields({
  mode,
  source,
  cards,
  taskTypes,
  disabled,
  onChange,
}: {
  mode: ProjectSchemeEdge['mode'];
  source: CardEdgeSource;
  cards: readonly ProjectSchemeCard[];
  taskTypes: readonly ProcessType[];
  disabled: boolean;
  onChange: (next: CardEdgeSource) => void;
}) {
  const s = ui.projectScheme.scheme;
  const sourceCard = cards.find((c) => c.id === source.cardId);
  const sourceTaskType = sourceCard ? taskTypes.find((t) => t.id === sourceCard.typeId) : undefined;
  const sourceWf = useWorkflowDetail(sourceTaskType?.workflowId ?? null);
  const { data: fieldDefs = [] } = useCustomFieldDefinitions();

  const cardOptions: SchemeSelectOption[] = cards.map((c) => ({ value: c.id, label: c.name }));
  const stageOptions: SchemeSelectOption[] = (sourceWf.data?.document.stages ?? []).map((st) => ({
    value: st.id,
    label: st.name,
  }));
  const trOptions: SchemeSelectOption[] = (sourceWf.data?.document.transitions ?? []).map((tr) => ({
    value: tr.id,
    label: tr.name,
  }));
  const actOptions: SchemeSelectOption[] = (sourceWf.data?.document.actions ?? []).map((a) => ({
    value: a.id,
    label: a.name,
  }));
  const fieldOptions: SchemeSelectOption[] = fieldDefs.map((d) => ({
    value: `cf.${d.id}`,
    label: d.name,
  }));

  const triggerOptions: SchemeSelectOption[] =
    mode === 'auto'
      ? [
          { value: 'completed', label: s.triggers.completed },
          { value: 'stage_reached', label: s.triggers.stage_reached },
          { value: 'stage_at_least', label: s.triggers.stage_at_least },
          { value: 'field_changed', label: s.triggers.field_changed },
        ]
      : [
          { value: 'button', label: s.triggers.button },
          { value: 'action', label: s.triggers.action },
        ];

  return (
    <>
      <SchemeSelectField
        value={source.cardId}
        options={cardOptions}
        placeholder={s.edgeSourceCard}
        ariaLabel={s.edgeSourceCard}
        disabled={disabled}
        onChange={(cardId) => onChange({ ...source, cardId })}
      />
      <SchemeSelectField
        value={source.trigger}
        options={triggerOptions}
        placeholder={s.edgeTriggerLabel}
        ariaLabel={s.edgeTriggerLabel}
        disabled={disabled}
        onChange={(trigger) => {
          const nextTrigger = trigger as CardEdgeSource['trigger'];
          onChange({
            kind: 'card',
            cardId: source.cardId,
            trigger: nextTrigger,
            ...(nextTrigger === 'field_changed' && fieldOptions[0]
              ? { fieldKey: fieldOptions[0].value }
              : {}),
            ...((nextTrigger === 'stage_reached' || nextTrigger === 'stage_at_least') &&
            stageOptions[0]
              ? { stageId: stageOptions[0].value }
              : {}),
            ...(nextTrigger === 'button' && trOptions[0]
              ? { transitionId: trOptions[0].value }
              : {}),
            ...(nextTrigger === 'action' && actOptions[0] ? { actionId: actOptions[0].value } : {}),
          });
        }}
      />
      {(source.trigger === 'stage_reached' || source.trigger === 'stage_at_least') &&
      stageOptions.length > 0 ? (
        <SchemeSelectField
          value={source.stageId ?? null}
          options={stageOptions}
          placeholder={s.edgeSourceStageLabel}
          ariaLabel={s.edgeSourceStageLabel}
          disabled={disabled}
          onChange={(stageId) => onChange({ ...source, stageId })}
        />
      ) : null}
      {source.trigger === 'field_changed' ? (
        <SchemeSelectField
          value={source.fieldKey ?? null}
          options={fieldOptions}
          placeholder={s.edgeFieldChangedLabel}
          ariaLabel={s.edgeFieldChangedLabel}
          disabled={disabled}
          onChange={(fieldKey) => onChange({ ...source, fieldKey })}
        />
      ) : null}
      {source.trigger === 'button' && trOptions.length > 0 ? (
        <SchemeSelectField
          value={source.transitionId ?? null}
          options={trOptions}
          placeholder={s.edgeSourceButtonLabel}
          ariaLabel={s.edgeSourceButtonLabel}
          disabled={disabled}
          onChange={(transitionId) => onChange({ ...source, transitionId })}
        />
      ) : null}
      {source.trigger === 'action' && actOptions.length > 0 ? (
        <SchemeSelectField
          value={source.actionId ?? null}
          options={actOptions}
          placeholder={s.edgeSourceActionLabel}
          ariaLabel={s.edgeSourceActionLabel}
          disabled={disabled}
          onChange={(actionId) => onChange({ ...source, actionId })}
        />
      ) : null}
    </>
  );
}

/** Безопасно переводит связь в новый режим `auto` ↔ `by_button`, нормализуя источник и цель. */
export function normalizeEdgeModeChange(params: {
  edge: ProjectSchemeEdge;
  nextMode: 'auto' | 'by_button';
  cards: readonly ProjectSchemeCard[];
  projectStageOptions: readonly SchemeSelectOption[];
  projectTrOptions: readonly SchemeSelectOption[];
}): ProjectSchemeEdge {
  const { edge, nextMode, cards, projectStageOptions, projectTrOptions } = params;
  const src = edge.source;
  let nextSource: ProjectSchemeEdge['source'] = src;
  let nextTarget: ProjectSchemeEdge['target'] = edge.target;

  if (nextMode === 'by_button' && nextTarget.kind === 'project_transition' && cards[0]) {
    nextTarget = { kind: 'card', cardId: cards[0].id };
  }
  if (src.kind === 'card') {
    nextSource = {
      kind: 'card',
      cardId: src.cardId,
      trigger: nextMode === 'auto' ? 'completed' : 'button',
    };
  } else if (nextMode === 'by_button' && src.kind === 'project_stage') {
    if (projectTrOptions[0]) {
      nextSource = { kind: 'project_transition', transitionId: projectTrOptions[0].value };
    } else if (cards[0]) {
      nextSource = { kind: 'card', cardId: cards[0].id, trigger: 'button' };
    }
  } else if (
    nextMode === 'auto' &&
    (src.kind === 'project_transition' ||
      src.kind === 'project_action' ||
      src.kind === 'folder_action')
  ) {
    if (projectStageOptions[0]) {
      nextSource = { kind: 'project_stage', stageId: projectStageOptions[0].value };
    } else if (cards[0]) {
      nextSource = { kind: 'card', cardId: cards[0].id, trigger: 'completed' };
    }
  }
  return { ...edge, mode: nextMode, source: nextSource, target: nextTarget };
}

/** Секция выбора цели связи схемы (карточка работы или веха-переход проекта). */
export function SchemeEdgeTargetFields({
  edge,
  cards,
  cardOptions,
  projectTrOptions,
  disabled,
  onChange,
}: {
  edge: ProjectSchemeEdge;
  cards: readonly ProjectSchemeCard[];
  cardOptions: readonly SchemeSelectOption[];
  projectTrOptions: readonly SchemeSelectOption[];
  disabled: boolean;
  onChange: (next: ProjectSchemeEdge) => void;
}) {
  const s = ui.projectScheme.scheme;
  const tgt = edge.target;
  return (
    <div className="flex flex-col gap-2">
      <SchemeSelectField
        value={tgt.kind}
        options={[
          ...(cards.length > 0 ? [{ value: 'card', label: s.edgeTargetCard }] : []),
          ...(edge.mode === 'auto' && projectTrOptions.length > 0
            ? [{ value: 'project_transition', label: s.edgeTargetMilestone }]
            : []),
        ]}
        placeholder={s.edgeTargetKindLabel}
        ariaLabel={s.edgeTargetKindLabel}
        disabled={disabled}
        onChange={(kind) => {
          if (kind === 'project_transition' && projectTrOptions[0]) {
            onChange({
              ...edge,
              target: { kind: 'project_transition', transitionId: projectTrOptions[0].value },
            });
          } else if (cards[0]) {
            onChange({ ...edge, target: { kind: 'card', cardId: cards[0].id } });
          }
        }}
      />
      {tgt.kind === 'card' ? (
        <SchemeSelectField
          value={tgt.cardId}
          options={cardOptions}
          placeholder={s.edgeTargetCard}
          ariaLabel={s.edgeTargetCard}
          disabled={disabled}
          onChange={(cardId) => onChange({ ...edge, target: { kind: 'card', cardId } })}
        />
      ) : (
        <SchemeSelectField
          value={tgt.transitionId}
          options={projectTrOptions}
          placeholder={s.edgeTargetMilestone}
          ariaLabel={s.edgeTargetMilestone}
          disabled={disabled}
          onChange={(transitionId) =>
            onChange({ ...edge, target: { kind: 'project_transition', transitionId } })
          }
        />
      )}
    </div>
  );
}
