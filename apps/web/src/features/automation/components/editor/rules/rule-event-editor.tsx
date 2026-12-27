import { useMemo } from 'react';
import type {
  CustomFieldDefinition,
  ProcessCategory,
  WorkflowDraftDocument,
  WorkflowRuleEvent,
  WorkflowRuleEventKind,
} from '@nodus/contracts';
import { WORKFLOW_RULE_EVENTS_BY_CATEGORY, bindingsOf, customFieldKey, ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useNodeKinds } from '../../../../../shared/api/node-kinds.js';
import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { useRegistries } from '../../../../../shared/registries/api/registries-api.js';

/** Редактор события запуска правила («Когда»): вид события по категории
 *  процесса (`WORKFLOW_RULE_EVENTS_BY_CATEGORY`) + его параметры (статус,
 *  атрибут, тип/поле папки или реестр). Вынесен из `rule-editor.tsx` (I5). */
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
  const nodeDefinitions = (useCustomFieldDefinitions('node', category === 'project').data ??
    []) as CustomFieldDefinition[];
  const { data: rawNodeKinds = [] } = useNodeKinds({ enabled: category === 'project' });
  const nodeKinds = useMemo(
    () => rawNodeKinds.filter((kind) => kind.archivedAt === null),
    [rawNodeKinds],
  );
  const allowedEvents: readonly WorkflowRuleEventKind[] =
    WORKFLOW_RULE_EVENTS_BY_CATEGORY[category];
  const isRegistryEvent =
    event.kind === 'registry_row_created' ||
    event.kind === 'registry_row_updated' ||
    event.kind === 'registry_row_deleted';
  const { data: registries = [] } = useRegistries({ enabled: !readOnly || isRegistryEvent });
  const stages = doc.stages;

  /** Возвращает атрибуты, привязанные к виду папки (либо все атрибуты папок, если привязок нет). */
  const fieldsForNodeKind = (kindId: string): CustomFieldDefinition[] => {
    const bound = nodeDefinitions.filter((d) => bindingsOf(d).nodeKindIds.includes(kindId));
    return bound.length > 0 ? bound : nodeDefinitions;
  };

  /** Создаёт заготовку события; возвращает null, если обязательный справочник пуст. */
  const make = (kind: WorkflowRuleEventKind): WorkflowRuleEvent | null => {
    switch (kind) {
      case 'stage_reached':
        return stages[0]?.id ? { kind, stageId: stages[0].id } : null;
      case 'field_changed':
        return definitions[0] ? { kind, field: customFieldKey(definitions[0].id) } : null;
      case 'node_created':
        return nodeKinds[0]?.id ? { kind, kindId: nodeKinds[0].id } : null;
      case 'node_field_changed': {
        const firstKind = nodeKinds[0];
        if (!firstKind) return null;
        const firstField = fieldsForNodeKind(firstKind.id)[0];
        return firstField
          ? { kind, kindId: firstKind.id, field: customFieldKey(firstField.id) }
          : null;
      }
      case 'registry_row_created':
      case 'registry_row_updated':
      case 'registry_row_deleted':
        return { kind, registryId: registries[0]?.id ?? '' };
      case 'record_created':
      case 'result_issued':
      case 'created_closed':
      case 'created_reopened':
        return { kind };
      default:
        return null;
    }
  };

  const selectedNodeFields =
    event.kind === 'node_field_changed' ? fieldsForNodeKind(event.kindId) : [];

  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <Select
        value={event.kind}
        disabled={readOnly}
        onValueChange={(kind) => {
          const next = make(kind as WorkflowRuleEventKind);
          if (next) onChange(next);
        }}
      >
        <SelectTrigger className="w-56 min-w-0" aria-label={r.rowEvent}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {allowedEvents.map((kind) => (
            <SelectItem
              key={kind}
              value={kind}
              disabled={
                (kind === 'stage_reached' && stages.length === 0) ||
                (kind === 'field_changed' && definitions.length === 0) ||
                (kind === 'node_created' && nodeKinds.length === 0) ||
                (kind === 'node_field_changed' &&
                  (nodeKinds.length === 0 || nodeDefinitions.length === 0))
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
      {event.kind === 'node_created' || event.kind === 'node_field_changed' ? (
        <Select
          value={event.kindId || undefined}
          disabled={readOnly}
          onValueChange={(kindId) => {
            if (event.kind === 'node_created') {
              onChange({ kind: 'node_created', kindId });
              return;
            }
            const available = fieldsForNodeKind(kindId);
            const keepCurrent = available.some((d) => customFieldKey(d.id) === event.field);
            const nextField = keepCurrent
              ? event.field
              : available[0]
                ? customFieldKey(available[0].id)
                : event.field;
            onChange({ kind: 'node_field_changed', kindId, field: nextField });
          }}
        >
          <SelectTrigger className="w-52 min-w-0" aria-label={ui.nodeKinds.title}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {nodeKinds.map((kind) => (
              <SelectItem key={kind.id} value={kind.id}>
                {kind.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {event.kind === 'node_field_changed' ? (
        <Select
          value={event.field}
          disabled={readOnly}
          onValueChange={(field) =>
            onChange({ kind: 'node_field_changed', kindId: event.kindId, field: field as never })
          }
        >
          <SelectTrigger className="w-52 min-w-0" aria-label={r.events.node_field_changed}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {selectedNodeFields.map((d) => (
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
