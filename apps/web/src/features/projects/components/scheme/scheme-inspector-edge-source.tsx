import type { ProcessType, ProjectSchemeCard, ProjectSchemeEdge } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useWorkflowDetail } from '../../../../shared/workflow/workflow-api.js';
import { SchemeSelectField, type SchemeSelectOption } from './scheme-select-field.js';

type CardEdgeSource = Extract<ProjectSchemeEdge['source'], { kind: 'card' }>;

/**
 * Поля источника «Карточка работы» в инспекторе связи схемы:
 * выбор карточки, триггера и статуса/кнопки/действия её маршрута задачи.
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
        onChange={(trigger) =>
          onChange({
            kind: 'card',
            cardId: source.cardId,
            trigger: trigger as CardEdgeSource['trigger'],
          })
        }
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
