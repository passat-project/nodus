import type { FormulaHostKind, FormulaNode } from '@nodus/contracts';
import type { FormulaDependency } from '@nodus/formula-engine';

import type { FormulaRecordData } from '../ports/record-values.port.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';

/** Ключ зависимости ячейки (#632, Р4) в контексте конкретного хоста. */
export interface FormulaDepKey {
  key: string;
  /** Номер атрибута зависимости — поиск «кто ссылается на N» (Р13). */
  attrNumber: number | null;
}

export interface FormulaDepArgs {
  host: FormulaRecordData;
  hostKind: FormulaHostKind;
  project: FormulaRecordData | null;
  nodes: ReadonlyMap<string, FormulaRecordData>;
  parent: FormulaRecordData | null;
  related: ReadonlyMap<string, FormulaRecordData[]>;
  asts: readonly FormulaNode[];
  deps: readonly FormulaDependency[];
  snapshot: FormulaRegistrySnapshot;
}

/**
 * Зависимости формулы в контексте хоста (#632, Р4): что должно измениться,
 * чтобы ячейку пересчитали. Форматы ключей — `v:<kind>:<uuid>:<number>`,
 * `company:<number>`, `tree:project:<uuid>`, `rel:task:<uuid>`,
 * `subtasks:task:<uuid>`, `nodetasks:node:<uuid>`, `parent:task:<uuid>`.
 */
export function buildDepKeys(args: FormulaDepArgs): FormulaDepKey[] {
  const keys = new Map<string, number | null>();
  const add = (key: string, attrNumber: number | null = null): void => {
    if (!keys.has(key)) keys.set(key, attrNumber);
  };
  const hostProject = args.hostKind === 'project' ? args.host.id : args.host.projectId;
  for (const dep of args.deps) {
    switch (dep.kind) {
      case 'value':
        if (dep.number !== undefined) {
          add(`v:${args.hostKind}:${args.host.id}:${dep.number}`, dep.number);
        }
        break;
      case 'company':
        if (dep.number !== undefined) add(`company:${dep.number}`, dep.number);
        break;
      case 'parent':
        if (args.parent) {
          add(`v:task:${args.parent.id}:${dep.number ?? 0}`, dep.number ?? null);
          // Смена системных полей РОДИТЕЛЯ меняет источник целиком (Р7 в):
          // ключ адресует детей этой задачи, поэтому несёт id родителя, а
          // не хоста (иначе событие родителя не находило потребителей).
          add(`parent:task:${args.parent.id}`);
        }
        break;
      case 'project':
        if (args.project) {
          add(`v:project:${args.project.id}:${dep.number ?? 0}`, dep.number ?? null);
        }
        break;
      case 'ref': {
        if (dep.refField === undefined) break;
        // Смена самого поля-ссылки хоста меняет цель и обязана пересчитать ячейку.
        add(`v:${args.hostKind}:${args.host.id}:${dep.refField}`, dep.refField);
        const definition = args.snapshot.byNumber.get(dep.refField);
        const raw = definition ? args.host.values[definition.id] : undefined;
        // Источники сотрудника (`type === 'user'`) не пишут в `formula_deps` (#1808 В5):
        // смена профиля/ставки сотрудника не пересчитывает старые записи.
        if (
          definition &&
          definition.type !== 'user' &&
          raw !== undefined &&
          raw !== null &&
          !Array.isArray(raw)
        ) {
          add(`v:${definition.type}:${String(raw)}:${dep.number ?? 0}`, dep.number ?? null);
        }
        // Привязка ссылки на строку реестра к ключу самого реестра для адресного пересчёта.
        if (definition?.type === 'registry_row') {
          const refRegId = (definition.settings as { registryId?: unknown } | null)?.registryId;
          if (typeof refRegId === 'string') add(`registry:${refRegId}`, null);
        }
        break;
      }
      case 'folder': {
        // Срез проекта меняется переносом/созданием/удалением папки — ключ
        // дерева; значения предков — поключево.
        if (hostProject) add(`tree:project:${hostProject}`);
        let currentId: string | null = args.hostKind === 'node' ? args.host.id : args.host.nodeId;
        const guard = new Set<string>();
        while (currentId && !guard.has(currentId)) {
          guard.add(currentId);
          const node = args.nodes.get(currentId);
          if (!node) break;
          add(`v:node:${node.id}:${dep.number ?? 0}`, dep.number ?? null);
          currentId = node.parentId;
        }
        break;
      }
      // `extractDeps` эмитит `node_tasks` отдельным видом (не `related`):
      // без этой ветки агрегат «задачи папки» не получал ни одного ключа и
      // никогда не пересчитывался.
      case 'node_tasks':
      case 'related': {
        if (dep.kind === 'node_tasks' || dep.selector === 'node_tasks') {
          const nodeId = args.hostKind === 'node' ? args.host.id : args.host.nodeId;
          if (nodeId) add(`nodetasks:node:${nodeId}`);
          // Значения членов выборки — отдельные ключи (Р4): правка атрибута
          // у задачи папки пересчитывает агрегат папки/задачи.
          for (const row of args.related.get('node_tasks') ?? []) {
            add(`v:task:${row.id}:${dep.number ?? 0}`, dep.number ?? null);
          }
        } else if (dep.selector === 'subtasks') {
          add(`subtasks:task:${args.host.id}`);
          for (const row of args.related.get('subtasks') ?? []) {
            add(`v:task:${row.id}:${dep.number ?? 0}`, dep.number ?? null);
          }
        } else {
          add(`rel:task:${args.host.id}`);
          for (const [key, rows] of args.related) {
            if (!key.startsWith('relations:')) continue;
            for (const row of rows) add(`v:task:${row.id}:${dep.number ?? 0}`, dep.number ?? null);
          }
        }
        break;
      }
      case 'system': {
        // `system{self}` в фильтре агрегата — системное поле ЗАПИСИ ВЫБОРКИ:
        // ключи по строкам выборок и цепочке папок (Р4).
        if (dep.selection) {
          for (const rows of args.related.values()) {
            for (const row of rows) add(`system:${row.kind}:${row.id}`);
          }
          let chainId: string | null = args.hostKind === 'node' ? args.host.id : args.host.nodeId;
          const chainGuard = new Set<string>();
          while (chainId && !chainGuard.has(chainId)) {
            chainGuard.add(chainId);
            const node = args.nodes.get(chainId);
            if (!node) break;
            add(`system:node:${node.id}`);
            chainId = node.parentId;
          }
        }
        // Системные поля своего хоста, родителя, проекта, папок и цели
        // ссылки: у каждой записи-источника свой ключ (Р4). Значения не
        // входят — событие системного поля пересчитывает зависимые ячейки.
        add(`system:${args.hostKind}:${args.host.id}`);
        add(`parent:task:${args.host.id}`);
        if (args.parent) add(`system:task:${args.parent.id}`);
        if (args.project) add(`system:project:${args.project.id}`);
        let currentId: string | null = args.hostKind === 'node' ? args.host.id : args.host.nodeId;
        const guard = new Set<string>();
        while (currentId && !guard.has(currentId)) {
          guard.add(currentId);
          const node = args.nodes.get(currentId);
          if (!node) break;
          add(`system:node:${node.id}`);
          currentId = node.parentId;
        }
        if (dep.refField !== undefined) {
          // Смена самого поля-ссылки хоста меняет системные поля цели ссылки.
          add(`v:${args.hostKind}:${args.host.id}:${dep.refField}`, dep.refField);
          const definition = args.snapshot.byNumber.get(dep.refField);
          const raw = definition ? args.host.values[definition.id] : undefined;
          if (definition && raw !== undefined && raw !== null && !Array.isArray(raw)) {
            add(`system:${definition.type}:${String(raw)}`);
          }
          if (definition?.type === 'registry_row') {
            const refRegId = (definition.settings as { registryId?: unknown } | null)?.registryId;
            if (typeof refRegId === 'string') add(`registry:${refRegId}`, null);
          }
        }
        break;
      }
      case 'selection': {
        // Поле фильтра агрегата читается у ЗАПИСИ ВЫБОРКИ (`self` внутри
        // filter): ключи — по всем строкам выборок и цепочке папок (Р4).
        for (const rows of args.related.values()) {
          for (const row of rows)
            add(`v:${row.kind}:${row.id}:${dep.number ?? 0}`, dep.number ?? null);
        }
        let currentId: string | null = args.hostKind === 'node' ? args.host.id : args.host.nodeId;
        const guard = new Set<string>();
        while (currentId && !guard.has(currentId)) {
          guard.add(currentId);
          const node = args.nodes.get(currentId);
          if (!node) break;
          add(`v:node:${node.id}:${dep.number ?? 0}`, dep.number ?? null);
          currentId = node.parentId;
        }
        break;
      }
      case 'registry_lookup': {
        if (dep.registryId) {
          add(`registry:${dep.registryId}`, null);
          if (dep.number !== undefined) {
            add(`registry:${dep.registryId}:${dep.number}`, dep.number);
          }
        }
        break;
      }
      case 'work_calendar': {
        // Глобальный ключ производственного календаря компании (#2061).
        add('work_calendar', null);
        break;
      }
      default:
        break;
    }
  }
  return [...keys].map(([key, attrNumber]) => ({ key, attrNumber }));
}
