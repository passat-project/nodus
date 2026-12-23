import {
  ErrorCode,
  renderNumberTemplate,
  type NumberContainer,
  type NumberContainerHit,
  type NumberContainerMissingReason,
  type NumberFieldSegment,
  type NumberHostSample,
  type NumberSeriesRule,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { companyDay, companyMonth, companyYear } from '../../../core/time/company-time.js';
import type { FieldDefinitionRow } from '../definitions/definition.mapper.js';
import type {
  NumberActor,
  NumberHostRecord,
  NumberHostRegistry,
  NumberTarget,
} from '../ports/number-host.port.js';
import { numberInsertionValue } from './number-insertion.js';
import type { NumberRefService } from './number-ref.service.js';

/** Чистые помощники API счетов (#630): место записи, читатель полей-вставок,
 *  рендер и примеры — без состояния и БД. */
export function participantsOf(definition: FieldDefinitionRow): string[] {
  return [
    ...definition.bindings.filter((b) => b.targetKind === 'process_type').map((b) => b.targetId),
    ...definition.bindings.filter((b) => b.targetKind === 'project_type').map((b) => b.targetId),
    ...definition.bindings.filter((b) => b.targetKind === 'node_kind').map((b) => b.targetId),
    ...definition.bindings.filter((b) => b.targetKind === 'registry_kind').map((b) => b.targetId),
  ];
}

export function placeOf(host: NumberHostRecord, definitions: readonly FieldDefinitionRow[]) {
  const byNumber = new Map(definitions.map((row) => [row.number, row]));
  return {
    host: host.target.host,
    typeId: host.target.typeId,
    folders: host.target.folders,
    projectId: host.target.projectId,
    portfolioId: host.target.portfolioId,
    projectTypeId: host.target.projectTypeId,
    parentTaskId: host.target.parentTaskId,
    fieldValue: (fieldNumber: number) => {
      const fieldId = byNumber.get(fieldNumber)?.id;
      const value = fieldId ? host.target.sources.self[fieldId] : undefined;
      return typeof value === 'string' && value.length > 0 ? value : null;
    },
  };
}

/**
 * Читатель полей-вставок по месту записи — ОДИН у выдачи и у превью (AUD-010).
 * Печатное значение выбирает общая функция: список — код варианта, число —
 * строка, текст — как есть; UUID и `[object Object]` в номер не попадают.
 * `companyByNumber` — СЫРЫЕ значения компании, `codes` — варианты шаблона.
 */
export function targetReaderOf(
  target: NumberTarget,
  definitions: readonly FieldDefinitionRow[],
  companyByNumber: ReadonlyMap<number, unknown> = new Map(),
  codes: ReadonlyMap<string, string> = new Map(),
): (segment: NumberFieldSegment) => string {
  const byNumber = new Map(definitions.map((row) => [row.number, row]));
  const valueOf = (
    values: Readonly<Record<string, unknown>> | null | undefined,
    number: number,
  ) => {
    const definition = byNumber.get(number);
    return numberInsertionValue(
      definition,
      definition ? values?.[definition.id] : undefined,
      codes,
    );
  };
  return (segment) => {
    switch (segment.source) {
      case 'self':
        return valueOf(target.sources.self, segment.fieldNumber);
      case 'project':
        return valueOf(target.sources.project, segment.fieldNumber);
      case 'parent_task':
        return valueOf(target.sources.parentTask, segment.fieldNumber);
      case 'folder': {
        const folder = target.sources.folders?.find((entry) => entry.kindId === segment.nodeKindId);
        return valueOf(folder?.values, segment.fieldNumber);
      }
      case 'company':
        return numberInsertionValue(
          byNumber.get(segment.fieldNumber),
          companyByNumber.get(segment.fieldNumber),
          codes,
        );
    }
  };
}

/** Читатель поля-вставки записи — та же общая функция печатного значения. */
export function readerOf(
  host: NumberHostRecord,
  definitions: readonly FieldDefinitionRow[],
  companyByNumber: ReadonlyMap<number, unknown> = new Map(),
  codes: ReadonlyMap<string, string> = new Map(),
): (segment: NumberFieldSegment) => string {
  return targetReaderOf(host.target, definitions, companyByNumber, codes);
}

export function nameOfSegment(
  segment: NumberFieldSegment,
  definitions: readonly FieldDefinitionRow[],
): string {
  return definitions.find((row) => row.number === segment.fieldNumber)?.name ?? '—';
}

export function render(
  rule: NumberSeriesRule,
  seq: number,
  reader: (segment: NumberFieldSegment) => string = () => '…',
): string {
  return renderNumberTemplate(rule.template, { seq, ...momentNow(), field: reader });
}

export function momentNow(at: Date = new Date()) {
  return { year: companyYear(at), month: companyMonth(at), day: companyDay(at) };
}

export function sampleOf(
  host: NumberHostRecord,
  reason: NumberContainerMissingReason,
): NumberHostSample {
  return { kind: host.kind, id: host.id, name: host.name, reason };
}

/** Сырые значения глобальных переменных по внутреннему номеру (#630):
 *  печатный вид выбирает общая функция по типу поля (AUD-010). */
export function companyValuesOf(definitions: readonly FieldDefinitionRow[]): Map<number, unknown> {
  return new Map(
    definitions
      .filter((row) => row.isCompany && row.companyValue !== null)
      .map((row) => [row.number, row.companyValue!.value] as const),
  );
}

/** Преобразует и валидирует список id контейнеров правила `setNext` с учётом
 *  видимости для актора (без раскрытия скрытых и удалённых сущностей). */
export async function resolveContainerHitsForSetNext(
  deps: { hosts: NumberHostRegistry; refs: NumberRefService },
  tx: TransactionClient,
  rule: NumberSeriesRule,
  ids: readonly string[],
  actor: NumberActor,
): Promise<NumberContainerHit[] | null> {
  if (ids.length !== rule.containers.length) return null;
  const out: NumberContainerHit[] = [];
  for (const [index, container] of rule.containers.entries()) {
    out.push(await resolveSingleHit(deps, tx, container, ids[index]!, actor));
  }
  return out;
}

/** Проверяет существование и видимость одного контейнера правила для актора. */
async function resolveSingleHit(
  deps: { hosts: NumberHostRegistry; refs: NumberRefService },
  tx: TransactionClient,
  container: NumberContainer,
  id: string,
  actor: NumberActor,
): Promise<NumberContainerHit> {
  const hit = (entity: NumberContainerHit['entity']): NumberContainerHit => ({ entity, id });
  const fail = () => {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Container does not exist', {
      container: container.kind,
      id,
    });
  };
  const ensure = async (entity: NumberContainerHit['entity']) => {
    const ref = await deps.hosts.resolveRef(tx, hit(entity), actor);
    if (!ref || ref.hidden) fail();
    return hit(entity);
  };
  switch (container.kind) {
    case 'folder':
      return ensure('node');
    case 'parent_folder': {
      const node = await deps.hosts.resolveRef(tx, hit('node'), actor);
      if (node && !node.hidden) return hit('node');
      const project = await deps.hosts.resolveRef(tx, hit('project'), actor);
      if (project && !project.hidden) return hit('project');
      return fail();
    }
    case 'project':
      return ensure('project');
    case 'project_type':
      return ensure('project_type');
    case 'portfolio':
      return ensure('portfolio');
    case 'parent_task':
      return ensure('task');
    case 'field': {
      const [ref] = await deps.refs.refs(tx, [hit('value')], [container], actor);
      if (!ref || ref.deleted || ref.hidden) fail();
      return hit('value');
    }
    case 'record_type': {
      const [ref] = await deps.refs.refs(tx, [hit('type')], [container], actor);
      if (!ref || ref.deleted || ref.hidden) fail();
      return hit('type');
    }
  }
}
