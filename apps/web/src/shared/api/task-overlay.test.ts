import { afterEach, describe, expect, it } from 'vitest';
import type { TaskListItem, TaskStage } from '@nodus/contracts';

import {
  MAX_OVERLAY_TASKS,
  applyTaskOverlay,
  confirmTaskOverlay,
  consumeTaskItems,
  hasTaskOverlay,
  publishTaskItem,
  publishTaskPatch,
  resetTaskOverlay,
  restoreTaskOverlay,
} from './task-overlay.js';

const STAGE_A: TaskStage = {
  id: 'stage-a',
  name: 'Новая',
  order: 0,
  systemState: 'backlog',
  color: 'neutral',
};
const STAGE_B: TaskStage = {
  id: 'stage-b',
  name: 'В работе',
  order: 1,
  systemState: 'active',
  color: 'info',
};

function makeTask(over: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: 'task-1',
    number: 1,
    title: 'Исходное имя',
    priority: 'normal',
    stage: STAGE_A,
    personalStageId: null,
    parentId: null,
    checklistDone: 0,
    checklistTotal: 2,
    ...over,
  } as TaskListItem;
}

describe('task-overlay: стек оптимистичных слоёв по tokenId', () => {
  afterEach(() => {
    resetTaskOverlay();
  });

  it('две параллельные правки: 1-я успешна, 2-я падает — 1-я сохраняется и НЕ залипает в optimistic: true', () => {
    const base = makeTask();
    const token1 = publishTaskPatch('task-1', { title: 'Новое имя' });
    const token2 = publishTaskPatch('task-1', { priority: 'high' });

    // Обе оптимистичные правки видны одновременно.
    expect(applyTaskOverlay([base])[0]).toMatchObject({ title: 'Новое имя', priority: 'high' });

    // 1-я мутация завершилась успехом (сервер ещё не видел 2-ю правку).
    publishTaskItem(makeTask({ title: 'Новое имя', priority: 'normal' }), token1);
    // Оптимистичная 2-я правка всё ещё лежит поверх подтверждённого ответа 1-й.
    expect(applyTaskOverlay([base])[0]).toMatchObject({ title: 'Новое имя', priority: 'high' });

    // 2-я мутация упала — удаляется ТОЛЬКО её слой, не трогая подтверждённую 1-ю.
    restoreTaskOverlay(token2);
    expect(applyTaskOverlay([base])[0]).toMatchObject({ title: 'Новое имя', priority: 'normal' });
    expect(hasTaskOverlay('task-1')).toBe(true);

    // Свежая страница колонки снимает подтверждённый слой 1-й правки (он не залип в optimistic: true).
    consumeTaskItems(['task-1']);
    expect(hasTaskOverlay('task-1')).toBe(false);
  });

  it('обратный порядок: 2-я подтверждается первой через confirmTaskOverlay, 1-я падает — 2-я остаётся и снимается consumeTaskItems', () => {
    const base = makeTask();
    const token1 = publishTaskPatch('task-1', { title: 'Неудачное имя' });
    const token2 = publishTaskPatch('task-1', { checklistDone: 1, checklistTotal: 2 });

    // 2-я мутация (чек-лист) подтверждается, пока 1-я ещё летит.
    confirmTaskOverlay(token2, { checklistDone: 1, checklistTotal: 2 });
    expect(applyTaskOverlay([base])[0]).toMatchObject({
      title: 'Неудачное имя',
      checklistDone: 1,
    });

    // Свежая страница колонки снимает подтверждённый слой 2-й, но держит летящую 1-ю.
    consumeTaskItems(['task-1']);
    expect(hasTaskOverlay('task-1')).toBe(true);
    const refreshed = makeTask({ checklistDone: 1, checklistTotal: 2 });
    expect(applyTaskOverlay([refreshed])[0]).toMatchObject({
      title: 'Неудачное имя',
      checklistDone: 1,
    });

    // 1-я падает — откатывается только её слой.
    restoreTaskOverlay(token1);
    expect(hasTaskOverlay('task-1')).toBe(false);
    expect(applyTaskOverlay([refreshed])[0]).toMatchObject({
      title: 'Исходное имя',
      checklistDone: 1,
    });
  });

  it('размещение (stage / personalStageId) всегда остаётся за бордом, а не за слоем оверлея', () => {
    const boardTask = makeTask({ stage: STAGE_B, personalStageId: 'p-2' });
    const token = publishTaskPatch('task-1', { title: 'Переименована', stage: STAGE_A });
    publishTaskItem(
      makeTask({ title: 'С сервера', stage: STAGE_A, personalStageId: 'p-1' }),
      token,
    );

    const applied = applyTaskOverlay([boardTask])[0]!;
    expect(applied.title).toBe('С сервера');
    expect(applied.stage).toEqual(STAGE_B);
    expect(applied.personalStageId).toBe('p-2');
  });

  it('позднее подтверждение после resetTaskOverlay не засоряет новую сессию', () => {
    const token = publishTaskPatch('task-1', { title: 'Старая сессия' });
    resetTaskOverlay();

    confirmTaskOverlay(token, { title: 'Поздний ответ' });
    publishTaskItem(makeTask({ title: 'Поздний ответ' }), token);
    expect(hasTaskOverlay('task-1')).toBe(false);
  });

  it('схлопывает подтверждённые слои и вытесняет старые записи сверх MAX_OVERLAY_TASKS, сохраняя optimistic', () => {
    const base = makeTask({ id: 'task-hot' });
    const t1 = publishTaskPatch('task-hot', { title: 'Шаг 1' });
    confirmTaskOverlay(t1, { title: 'Шаг 1' });
    const t2 = publishTaskPatch('task-hot', { priority: 'high' });
    confirmTaskOverlay(t2, { priority: 'high' });
    const inFlight = publishTaskPatch('task-in-flight', { title: 'В полёте' });

    // Все подтверждённые правки схлопнулись, но сохранили оба поля.
    expect(applyTaskOverlay([base])[0]).toMatchObject({ title: 'Шаг 1', priority: 'high' });

    // Заполняем кэш сверх лимита подтверждёнными задачами.
    for (let i = 0; i < MAX_OVERLAY_TASKS + 10; i++) {
      const tok = publishTaskPatch(`task-bulk-${i}`, { title: `Задача ${i}` });
      confirmTaskOverlay(tok, { title: `Задача ${i}` });
    }

    // Самые старые подтверждённые задачи вытеснены, а активная оптимистичная сохранена.
    expect(hasTaskOverlay('task-hot')).toBe(false);
    expect(hasTaskOverlay('task-bulk-0')).toBe(false);
    expect(hasTaskOverlay(`task-bulk-${MAX_OVERLAY_TASKS + 9}`)).toBe(true);
    expect(hasTaskOverlay('task-in-flight')).toBe(true);

    restoreTaskOverlay(inFlight);
    expect(hasTaskOverlay('task-in-flight')).toBe(false);
  });

  it('при обратном порядке подтверждения (token2 раньше token1) более старый ответ token1 не затирает более свежий token2', () => {
    const base = makeTask({ title: 'Исходное имя', checklistDone: 0, checklistTotal: 2 });
    const token1 = publishTaskPatch('task-1', { title: 'Переименована' });
    const token2 = publishTaskPatch('task-1', { checklistDone: 1, checklistTotal: 2 });

    // 2-я мутация (чек-лист) подтвердилась первой.
    confirmTaskOverlay(token2, { checklistDone: 1, checklistTotal: 2 });
    // Затем пришёл ответ 1-й мутации (переименование) со старым checklistDone: 0.
    publishTaskItem(
      makeTask({ title: 'Переименована', checklistDone: 0, checklistTotal: 2 }),
      token1,
    );

    // Оба результата сохранены: имя из token1 и более свежий чек-лист из token2.
    expect(applyTaskOverlay([base])[0]).toMatchObject({
      title: 'Переименована',
      checklistDone: 1,
      checklistTotal: 2,
    });
  });
});
