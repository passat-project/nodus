import { TASK_EVENTS, automationViaSchema, ui, type TaskHistoryItem } from '@nodus/contracts';

/** Строка журнала нажатия действия (#633, аудит Б3): «Действие: X · в статусе Y». */
export interface ActionHistoryRow {
  id: string;
  text: string;
  at: string;
  actor: string;
}

/** «Что» события, сделанного шагом кнопки или правилом (#634): по типу
 *  события — что именно изменилось. Прочие типы в историю не попадают. */
function viaWhat(item: TaskHistoryItem): string | null {
  const events = ui.automation.steps.history.events;
  switch (item.type) {
    case TASK_EVENTS.UPDATED:
      return events.updated;
    case TASK_EVENTS.STAGE_CHANGED: {
      const toStage = item.payload.toStageName;
      return `${events.stageChanged}: ${typeof toStage === 'string' ? toStage : ''}`;
    }
    case TASK_EVENTS.ASSIGNED:
      return events.assigned;
    case TASK_EVENTS.PARTICIPANTS_CHANGED:
      return events.participants;
    case TASK_EVENTS.RELATION_CHANGED:
      return events.relation;
    case TASK_EVENTS.CREATED:
      return events.created;
    default:
      return null;
  }
}

/** Строка события, сделанного за человека (#634): «Шаг кнопки «X» · что ·
 *  нажал Иван» или «Правило «X» · что». `via` — отметка движка в payload;
 *  событие без неё (или неизвестного вида) сюда не попадает. Источник
 *  (`via.sourceKind`) подписи не имеет: изменение задачи правилом с
 *  хозяином-папкой (#448) даёт ту же строку — важно кто сделал, а не откуда. */
function viaHistoryRow(item: TaskHistoryItem): ActionHistoryRow | null {
  const what = viaWhat(item);
  if (what === null) return null;
  const parsed = automationViaSchema.safeParse(item.payload.via);
  if (!parsed.success) return null;
  const history = ui.automation.steps.history;
  const actor = item.actor?.displayName ?? '';
  const via = parsed.data;
  const head =
    via.kind === 'step'
      ? `${history.viaStep} «${via.buttonName}»`
      : `${history.viaRule} «${via.ruleName}»`;
  // Кто нажал, известно только у действия человека: у правила актора нет.
  const pressed = via.kind === 'step' && actor ? ` · ${history.pressed} ${actor}` : '';
  return { id: item.id, text: `${head} · ${what}${pressed}`, at: item.createdAt, actor };
}

/**
 * Отбор нажатий действий из журнала задачи. Строка «Истории» — источник
 * правды: она остаётся, даже если чат выключен и нажавший не состоит в беседе
 * задачи (аудит Б3). Кроме нажатий здесь видны изменения, сделанные шагом
 * кнопки или правилом (#634): их `payload.via` говорит, чья это работа.
 */
export function actionHistoryRows(items: readonly TaskHistoryItem[]): ActionHistoryRow[] {
  return items.flatMap((item) => {
    if (item.type === TASK_EVENTS.ACTION_PRESSED) {
      const name = typeof item.payload.actionName === 'string' ? item.payload.actionName : '';
      const stage = typeof item.payload.stageName === 'string' ? item.payload.stageName : '';
      return [
        {
          id: item.id,
          text: `${ui.tasks.historyAction}: ${name} · ${ui.tasks.historyInStage} ${stage}`,
          at: item.createdAt,
          actor: item.actor?.displayName ?? '',
        },
      ];
    }
    // Правка закреплённого поля с причиной (#1416): причина видна в «Истории»,
    // а не только в поповере замка (где хранится лишь последняя правка).
    const lockReason =
      typeof item.payload.lockReason === 'string' ? item.payload.lockReason.trim() : '';
    if (
      lockReason &&
      (item.type === TASK_EVENTS.UPDATED || item.type === TASK_EVENTS.PARTICIPANTS_CHANGED)
    ) {
      const actor = item.actor?.displayName ?? '';
      return [
        {
          id: item.id,
          text: `${ui.tasks.historyLockedChange}: ${lockReason}`,
          at: item.createdAt,
          actor,
        },
      ];
    }
    const via = viaHistoryRow(item);
    return via ? [via] : [];
  });
}
