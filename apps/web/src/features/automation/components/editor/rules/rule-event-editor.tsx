import type {
  CustomFieldDefinition,
  ProcessCategory,
  WorkflowDraftDocument,
  WorkflowRuleEvent,
} from '@nodus/contracts';
import { RECORD_RULE_EVENTS, customFieldKey, ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { useRegistries } from '../../../../../shared/registries/api/registries-api.js';

/** Редактор события запуска правила («Когда»): вид события + его параметр
 *  (статус, атрибут или реестр). Вынесен из `rule-editor.tsx` (I5). */
export function RuleEventEditor({
  event,
  document: doc,
  category,
  readOnly,
  onChange,
}: {
  event: WorkflowRuleEvent;
  document: WorkflowDraftDocument;
  category: ProcessCategory;
  readOnly: boolean;
  onChange: (event: WorkflowRuleEvent) => void;
}) {
  const r = ui.automation.rulesUi;
  const definitions = (useCustomFieldDefinitions(category).data ?? []) as CustomFieldDefinition[];
  const isRegistryEvent =
    event.kind === 'registry_row_created' ||
    event.kind === 'registry_row_updated' ||
    event.kind === 'registry_row_deleted';
  const { data: registries = [] } = useRegistries({ enabled: !readOnly || isRegistryEvent });
  const stages = doc.stages;
  /** Создаёт заготовку события; возвращает null, если обязательный справочник пуст. */
  const make = (kind: (typeof RECORD_RULE_EVENTS)[number]): WorkflowRuleEvent | null => {
    switch (kind) {
      case 'stage_reached':
        return stages[0]?.id ? { kind, stageId: stages[0].id } : null;
      case 'field_changed':
        return definitions[0] ? { kind, field: customFieldKey(definitions[0].id) } : null;
      case 'registry_row_created':
      case 'registry_row_updated':
      case 'registry_row_deleted':
        return { kind, registryId: registries[0]?.id ?? '' };
      default:
        return { kind };
    }
  };
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <Select
        value={event.kind}
        disabled={readOnly}
        onValueChange={(kind) => {
          const next = make(kind as (typeof RECORD_RULE_EVENTS)[number]);
          if (next) onChange(next);
        }}
      >
        <SelectTrigger className="w-56 min-w-0" aria-label={r.rowEvent}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {RECORD_RULE_EVENTS.map((kind) => (
            <SelectItem
              key={kind}
              value={kind}
              disabled={
                (kind === 'stage_reached' && stages.length === 0) ||
                (kind === 'field_changed' && definitions.length === 0)
              }
            >
              {r.events[kind]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {event.kind === 'stage_reached' ? (
        <Select
          value={event.stageId || undefined}
          disabled={readOnly}
          onValueChange={(stageId) => onChange({ kind: 'stage_reached', stageId })}
        >
          <SelectTrigger className="w-52 min-w-0" aria-label={r.events.stage_reached}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {stages.map((stage) => (
              <SelectItem key={stage.id} value={stage.id}>
                {stage.name || '…'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {event.kind === 'field_changed' ? (
        <Select
          value={event.field}
          disabled={readOnly}
          onValueChange={(field) => onChange({ kind: 'field_changed', field: field as never })}
        >
          <SelectTrigger className="w-52 min-w-0" aria-label={r.events.field_changed}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {definitions.map((d) => (
              <SelectItem key={d.id} value={customFieldKey(d.id)}>
                {d.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {isRegistryEvent ? (
        <Select
          value={event.registryId || undefined}
          disabled={readOnly}
          onValueChange={(registryId) => onChange({ kind: event.kind, registryId })}
        >
          <SelectTrigger className="w-56 min-w-0" aria-label={ui.registries.steps.pickRegistry}>
            <SelectValue placeholder={ui.registries.steps.pickRegistry} />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {registries.map((reg) => (
              <SelectItem key={reg.id} value={reg.id}>
                {reg.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}
