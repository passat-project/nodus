import { AsyncLocalStorage } from 'node:async_hooks';

import { automationViaSchema, type AutomationVia } from '@nodus/contracts';

/**
 * Отметка источника изменений, сделанных системой за человека (#634/#448,
 * unified-model §7 «Кто нажал и что сделала система»): пока шаг кнопки или
 * правило выполняется, все события outbox получают `payload.via` — история
 * записи показывает «сделано шагом кнопки „…“, нажал …», правила отличают
 * сделанное автоматикой (защита от каскада).
 *
 * Контекст асинхронный (AsyncLocalStorage, Node.js): писатели модулей-
 * владельцев не знают о шагах и не протаскивают отметку параметром — её
 * добавляет `EventBus.emit`. Вложенный `run` перекрывает внешний на время
 * своего колбэка (шаг цели со своей кнопкой).
 */
const storage = new AsyncLocalStorage<AutomationVia>();

export const AutomationContext = {
  run<T>(via: AutomationVia, fn: () => Promise<T>): Promise<T> {
    return storage.run(via, fn);
  },
  /** Восстанавливает `AutomationContext` из `payload.via` входящего outbox-события,
   *  чтобы асинхронный пересчёт формул сохранял цепочку автоматизации и `chain`. */
  runWithEventVia<T>(
    payload: Record<string, unknown> | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const rawVia = payload?.['via'];
    if (rawVia === undefined || rawVia === null) return fn();
    const parsed = automationViaSchema.safeParse(rawVia);
    if (!parsed.success) return fn();
    return storage.run(parsed.data, fn);
  },
  current(): AutomationVia | undefined {
    return storage.getStore();
  },
};
