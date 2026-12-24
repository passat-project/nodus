import {
  ErrorCode,
  isFieldFormSlot,
  type AuthUser,
  type CreateRegistryRowBody,
  type CustomFieldDefinition,
  type CustomFieldValue,
  type RegistryRowFilterOp,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { LetterRefReader } from '../correspondence/ports/letter-ref-reader.port.js';
import type { NodeRefReader } from '../projects/ports/node-ref-reader.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import type { RegistryRecord } from './registries.repository.js';
import { parseRegistryForm } from './registries.service.js';

/** Нормализованный и проверенный контекст создаваемой строки реестра (#636). */
export interface ResolvedRowCreateContext {
  projectId: string | null;
  nodeId: string | null;
  taskId: string | null;
  letterId: string | null;
}

/**
 * Проверяет права актора на все переданные контексты строки реестра и согласует
 * производные ссылки (`taskId` → `projectId`/`nodeId`, `letterId` → `projectId`,
 * `nodeId` → `projectId`). Явно переданный проект/папка проверяются первыми,
 * ответ при любом отказе унифицирован (404 `Scope not accessible`), скрытый
 * проект письма не подставляется автоматически.
 */
export async function resolveRowCreateContext(
  user: AuthUser,
  body: Pick<CreateRegistryRowBody, 'projectId' | 'nodeId' | 'taskId' | 'letterId'>,
  ports: {
    projects: ProjectReader;
    tasks: TaskRefReader;
    nodes?: NodeRefReader;
    letters?: LetterRefReader;
  },
): Promise<ResolvedRowCreateContext> {
  let projectId = body.projectId ?? null;
  let nodeId = body.nodeId ?? null;
  const taskId = body.taskId ?? null;
  const letterId = body.letterId ?? null;

  const failScope = (): DomainException =>
    new DomainException(ErrorCode.REGISTRY_SCOPE_FORBIDDEN, 'Scope not accessible', undefined, 404);

  // Сначала проверяем явно переданный `projectId`/`nodeId` до чтения задач и писем.
  if (projectId) {
    const visibleProjects = await ports.projects.refsFor(user, [projectId]);
    if (visibleProjects.length === 0) throw failScope();
  }
  if (nodeId) {
    if (!ports.nodes || !(await ports.nodes.visibleFor(nodeId, user))) {
      throw failScope();
    }
    const [nodeRef] = await ports.nodes.refs([nodeId]);
    if (!nodeRef?.projectId) throw failScope();
    if (projectId && nodeRef.projectId !== projectId) throw failScope();
    if (!projectId) {
      projectId = nodeRef.projectId;
      const visibleProjects = await ports.projects.refsFor(user, [projectId]);
      if (visibleProjects.length === 0) throw failScope();
    }
    try {
      await ports.projects.assertNodeAllowed(projectId, nodeId);
    } catch {
      throw failScope();
    }
  }

  if (taskId) {
    if (!(await ports.tasks.visibleFor(taskId, user))) throw failScope();
    const [taskRef] = await ports.tasks.refs([taskId]);
    if (!taskRef || taskRef.deleted) throw failScope();
    const taskProject = taskRef.projectId ?? null;
    const taskNode = taskRef.nodeId ?? null;
    if (projectId && taskProject !== projectId) throw failScope();
    if (nodeId && taskNode !== nodeId) throw failScope();
    if (!projectId && taskProject) {
      const visibleProjects = await ports.projects.refsFor(user, [taskProject]);
      if (visibleProjects.length === 0) throw failScope();
      projectId = taskProject;
    }
    if (!nodeId && taskNode) {
      if (projectId) {
        try {
          await ports.projects.assertNodeAllowed(projectId, taskNode);
        } catch {
          throw failScope();
        }
      }
      nodeId = taskNode;
    }
  }

  if (letterId) {
    if (!ports.letters || !(await ports.letters.visibleFor(letterId, user))) {
      throw failScope();
    }
    const [letterRef] = await ports.letters.refs([letterId]);
    if (!letterRef || letterRef.deleted) throw failScope();
    const letterProject = letterRef.projectId ?? null;
    if (projectId && letterProject !== projectId) {
      throw failScope();
    }
    // Если проект не передан явно — подставляем проект письма только когда он видим актору.
    if (!projectId && letterProject) {
      const visibleProjects = await ports.projects.refsFor(user, [letterProject]);
      if (visibleProjects.length > 0) {
        projectId = letterProject;
      }
    }
  }

  return { projectId, nodeId, taskId, letterId };
}

/** Отбрасывает значения счётчиков и формульных колонок привязки из тела создания строки. */
export function stripReadOnlyOnCreate(
  defs: readonly CustomFieldDefinition[],
  input: Record<string, CustomFieldValue>,
  registryId?: string,
): Record<string, CustomFieldValue> {
  const readOnly = new Set(
    defs
      .filter((d) => d.type === 'counter' || Boolean(registryId && d.bindingFormulas?.[registryId]))
      .map((d) => d.id),
  );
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
    if (
      val === undefined ||
      val === null ||
      (typeof val === 'string' && val.trim() === '') ||
      (Array.isArray(val) && val.length === 0)
    ) {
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

/** Признак денежного значения `{ amount, currencyId }`. */
function isMoneyValue(v: unknown): v is { amount: number; currencyId: string } {
  return (
    typeof v === 'object' &&
    v !== null &&
    'amount' in v &&
    'currencyId' in v &&
    typeof (v as { amount: unknown }).amount === 'number' &&
    typeof (v as { currencyId: unknown }).currencyId === 'string'
  );
}

/** Сравнивает значение колонки с целевым для `eq`/`ne` с учётом денег и массивов. */
function equalsValue(raw: unknown, target: unknown): boolean {
  if (raw === null || raw === undefined || raw === '') return false;
  if (isMoneyValue(raw) && isMoneyValue(target)) {
    return raw.amount === target.amount && raw.currencyId === target.currencyId;
  }
  if (Array.isArray(raw)) {
    if (Array.isArray(target)) {
      return target.every((item) => raw.includes(item)) && raw.length === target.length;
    }
    return raw.includes(target);
  }
  return raw === target || String(raw) === String(target);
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
  if (target === null || target === undefined || target === '') {
    return filter.op === 'eq' ? !filled : filter.op === 'ne' ? filled : false;
  }

  switch (filter.op) {
    case 'eq':
      return equalsValue(raw, target);
    case 'ne':
      return !equalsValue(raw, target);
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
      // Пустое поле не может удовлетворять числовому/строковому неравенству.
      if (raw === null || raw === undefined || raw === '') return false;
      if (isMoneyValue(raw) || isMoneyValue(target)) {
        if (!isMoneyValue(raw) || !isMoneyValue(target)) return false;
        if (raw.currencyId !== target.currencyId) return false;
        if (filter.op === 'gt') return raw.amount > target.amount;
        if (filter.op === 'gte') return raw.amount >= target.amount;
        if (filter.op === 'lt') return raw.amount < target.amount;
        return raw.amount <= target.amount;
      }
      const a = typeof raw === 'number' ? raw : Number(raw);
      const b = typeof target === 'number' ? target : Number(target);
      if (Number.isFinite(a) && Number.isFinite(b)) {
        if (filter.op === 'gt') return a > b;
        if (filter.op === 'gte') return a >= b;
        if (filter.op === 'lt') return a < b;
        return a <= b;
      }
      const sa = String(raw);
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
