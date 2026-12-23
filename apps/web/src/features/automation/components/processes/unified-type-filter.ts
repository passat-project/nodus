import {
  filterWithLayoutFallback,
  ui,
  type NodeKind,
  type ProcessType,
  type ProjectType,
} from '@nodus/contracts';

/** Элемент единого списка для согласованного поиска с fallback по раскладке (#1807). */
type SearchEntry =
  | { kind: 'project'; archived: boolean; name: string; item: ProjectType }
  | { kind: 'process'; archived: boolean; name: string; item: ProcessType }
  | { kind: 'kind'; archived: boolean; name: string; item: NodeKind }
  | { kind: 'no-project'; name: string };

/** Сгруппированный результат фильтрации типов процессов, проектов и видов папок. */
export interface FilteredUnifiedTypes {
  aliveProjects: ProjectType[];
  archivedProjects: ProjectType[];
  aliveTasks: ProcessType[];
  aliveIncoming: ProcessType[];
  aliveOutgoing: ProcessType[];
  archivedProcess: ProcessType[];
  aliveKinds: NodeKind[];
  archivedKinds: NodeKind[];
  noProjectMatch: boolean;
}

/**
 * Единая фильтрация всех групп раздела «Автоматизация → Процессы» (включая «Без проекта» и архив)
 * с автосменой раскладки клавиатуры (`QWERTY ↔ ЙЦУКЕН`) только при 0 прямых совпадений (#1807).
 */
export function filterUnifiedTypes(
  projectTypes: readonly ProjectType[],
  processTypes: readonly ProcessType[],
  kinds: readonly NodeKind[],
  query: string,
): FilteredUnifiedTypes {
  const entries: SearchEntry[] = [
    ...projectTypes.map((item) => ({
      kind: 'project' as const,
      archived: item.archivedAt !== null,
      name: item.name,
      item,
    })),
    ...processTypes.map((item) => ({
      kind: 'process' as const,
      archived: item.archivedAt !== null,
      name: item.name,
      item,
    })),
    ...kinds.map((item) => ({
      kind: 'kind' as const,
      archived: item.archivedAt !== null,
      name: item.name,
      item,
    })),
    { kind: 'no-project', name: ui.automation.entry.noProjectRow },
  ];
  const matched = filterWithLayoutFallback(entries, query, (entry, needle) =>
    entry.name.toLowerCase().includes(needle),
  );

  const out: FilteredUnifiedTypes = {
    aliveProjects: [],
    archivedProjects: [],
    aliveTasks: [],
    aliveIncoming: [],
    aliveOutgoing: [],
    archivedProcess: [],
    aliveKinds: [],
    archivedKinds: [],
    noProjectMatch: false,
  };

  for (const entry of matched) {
    if (entry.kind === 'project') {
      (entry.archived ? out.archivedProjects : out.aliveProjects).push(entry.item);
    } else if (entry.kind === 'process') {
      if (entry.archived) out.archivedProcess.push(entry.item);
      else if (entry.item.category === 'task') out.aliveTasks.push(entry.item);
      else if (entry.item.category === 'letter' && entry.item.direction === 'incoming') {
        out.aliveIncoming.push(entry.item);
      } else if (entry.item.category === 'letter' && entry.item.direction === 'outgoing') {
        out.aliveOutgoing.push(entry.item);
      }
    } else if (entry.kind === 'kind') {
      (entry.archived ? out.archivedKinds : out.aliveKinds).push(entry.item);
    } else {
      out.noProjectMatch = true;
    }
  }
  return out;
}
