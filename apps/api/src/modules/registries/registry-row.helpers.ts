import {
  ErrorCode,
  isFieldFormSlot,
  type CustomFieldDefinition,
  type CustomFieldValue,
  type RegistryRowFilterOp,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { RegistryRecord } from './registries.repository.js';
import { parseRegistryForm } from './registries.service.js';

/** Отбрасывает значения счётчиков из тела создания строки (номер выдаёт только движок). */
export function stripReadOnlyOnCreate(
  defs: readonly CustomFieldDefinition[],
  input: Record<string, CustomFieldValue>,
): Record<string, CustomFieldValue> {
  const readOnly = new Set(defs.filter((d) => d.type === 'counter').map((d) => d.id));
  const next: Record<string, CustomFieldValue> = {};
  for (const [k, v] of Object.entries(input)) {
    if (!readOnly.has(k)) next[k] = v;
  }
  return next;
}

/** Проверяет обязательные слоты формы строки (кроме счётчиков и формульных колонок). */
export function assertRequiredFormSlots(
  registry: RegistryRecord,
  defs: readonly CustomFieldDefinition[],
  values: Record<string, CustomFieldValue>,
): void {
  const form = parseRegistryForm(registry.formJson);
  const defsById = new Map(defs.map((d) => [d.id, d]));
  const missing: string[] = [];
  for (const slot of form.fields) {
    if (!isFieldFormSlot(slot) || slot.state !== 'required') continue;
    const def = defsById.get(slot.fieldId);
    if (!def || def.type === 'counter' || def.bindingFormulas?.[registry.id]) continue;
    const val = values[slot.fieldId];
    if (val === undefined || val === null || (typeof val === 'string' && val.trim() === '')) {
      missing.push(slot.fieldId);
    }
  }
  if (missing.length > 0) {
    throw new DomainException(
      ErrorCode.REGISTRY_FIELDS_REQUIRED,
      'Required registry fields are missing',
      { fields: missing },
      422,
    );
  }
}

/** Собирает `NumberTarget` для выдачи счётчика строке реестра (#630, #636). */
export async function buildRegistryRowNumberTarget(
  projects: ProjectReader,
  registryId: string,
  projectId: string | null,
  nodeId: string | null,
  taskId: string | null,
  values: Record<string, CustomFieldValue>,
  tx?: TransactionClient,
) {
  const projContexts = projectId
    ? await projects.numberContext([projectId], nodeId ? [nodeId] : [], tx)
    : null;
  const project = projContexts?.projects.find((p) => p.id === projectId) ?? null;
  const folders: { id: string; kindId: string }[] = [];
  const folderSources: { kindId: string; values: Readonly<Record<string, unknown>> }[] = [];
  if (nodeId && projContexts) {
    const nodeMap = new Map(projContexts.nodes.map((n) => [n.id, n]));
    let cur: string | null = nodeId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const node = nodeMap.get(cur);
      if (!node) break;
      folders.push({ id: node.id, kindId: node.kindId });
      folderSources.push({ kindId: node.kindId, values: node.values });
      cur = node.parentId;
    }
  }
  return {
    host: 'registry_row' as const,
    typeId: registryId,
    folders,
    projectId,
    portfolioId: project?.portfolioId ?? null,
    projectTypeId: project?.typeId ?? null,
    parentTaskId: taskId,
    sources: {
      self: values,
      project: project?.values ?? null,
      folders: folderSources,
    },
  };
}

/** Вычисленное условие поиска строки реестра в шагах процессов (#636). */
export interface ResolvedRegistryRowFilter {
  fieldId: string;
  op: RegistryRowFilterOp;
  value?: CustomFieldValue | null;
}

/** Проверяет одно вычисленное условие поиска против JSONB-значений строки реестра. */
export function matchesRegistryRowFilter(
  values: Record<string, unknown>,
  filter: ResolvedRegistryRowFilter,
): boolean {
  const raw = values[filter.fieldId];
  const filled =
    raw !== null &&
    raw !== undefined &&
    raw !== '' &&
    raw !== false &&
    (!Array.isArray(raw) || raw.length > 0);

  if (filter.op === 'filled') return filled;
  if (filter.op === 'not_filled') return !filled;

  const target = filter.value;
  if (target === null || target === undefined) {
    return filter.op === 'eq' ? !filled : filled;
  }

  switch (filter.op) {
    case 'eq':
      return raw === target || String(raw ?? '') === String(target);
    case 'ne':
      return !(raw === target || String(raw ?? '') === String(target));
    case 'contains':
      return typeof raw === 'string' && typeof target === 'string'
        ? raw.toLowerCase().includes(target.toLowerCase())
        : false;
    case 'not_contains':
      return typeof raw === 'string' && typeof target === 'string'
        ? !raw.toLowerCase().includes(target.toLowerCase())
        : true;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const a = typeof raw === 'number' ? raw : Number(raw);
      const b = typeof target === 'number' ? target : Number(target);
      if (Number.isFinite(a) && Number.isFinite(b)) {
        if (filter.op === 'gt') return a > b;
        if (filter.op === 'gte') return a >= b;
        if (filter.op === 'lt') return a < b;
        return a <= b;
      }
      const sa = String(raw ?? '');
      const sb = String(target);
      if (filter.op === 'gt') return sa > sb;
      if (filter.op === 'gte') return sa >= sb;
      if (filter.op === 'lt') return sa < sb;
      return sa <= sb;
    }
    default:
      return false;
  }
}
