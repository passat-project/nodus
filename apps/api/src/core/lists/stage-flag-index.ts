/** Флаги живой стадии маршрута — индекс предикатов этапа/итога/выдачи. */
export interface CatalogStageFlag {
  id: string;
  workflowId: string;
  code?: string | null;
  sortOrder: number;
  systemState: string;
  outcome: string | null;
  resultIssued: boolean;
}

/** Индекс стадий для перевода предикатов (строится из живых стадий). */
export interface StageFlagIndex {
  liveStageIds: ReadonlySet<string>;
  /** outcome → множества stage_id (живые стадии с этим итогом). */
  outcomeStages: ReadonlyMap<string, ReadonlySet<string>>;
  /** Стадии, на которых «результат выдан» (§11: отметка и все позже; без
   * отметок в маршруте — закрытые успешно). */
  issuedStageIds: ReadonlySet<string>;
}

/** Построить индекс живых стадий и правила «результат выдан» (#635, §11). */
export function buildStageFlagIndex(flags: readonly CatalogStageFlag[]): StageFlagIndex {
  const liveStageIds = new Set<string>();
  const outcomeStages = new Map<string, Set<string>>();
  const byWorkflow = new Map<string, CatalogStageFlag[]>();
  for (const flag of flags) {
    liveStageIds.add(flag.id);
    if (flag.outcome !== null) {
      const set = outcomeStages.get(flag.outcome) ?? new Set<string>();
      set.add(flag.id);
      outcomeStages.set(flag.outcome, set);
    }
    const list = byWorkflow.get(flag.workflowId) ?? [];
    list.push(flag);
    byWorkflow.set(flag.workflowId, list);
  }
  const issuedStageIds = new Set<string>();
  for (const stages of byWorkflow.values()) {
    stages.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
    const marked = stages.filter((s) => s.resultIssued);
    if (marked.length === 0) {
      for (const stage of stages) {
        if (stage.systemState === 'closed' && stage.outcome === 'success') {
          issuedStageIds.add(stage.id);
        }
      }
      continue;
    }
    let issued = false;
    for (const stage of stages) {
      if (stage.resultIssued) issued = true;
      // Отменённые и отклонённые итоги после отметки не считаются выданным результатом (#557).
      if (issued && stage.outcome !== 'cancelled' && stage.outcome !== 'rejected') {
        issuedStageIds.add(stage.id);
      }
    }
  }
  return { liveStageIds, outcomeStages, issuedStageIds };
}
