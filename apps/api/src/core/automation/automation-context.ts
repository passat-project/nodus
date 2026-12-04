import { AsyncLocalStorage } from 'node:async_hooks';

import type { AutomationVia } from '@nodus/contracts';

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
  current(): AutomationVia | undefined {
    return storage.getStore();
  },
};
