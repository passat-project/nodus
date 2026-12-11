import type { AssistantToolCall } from '@nodus/contracts';

/**
 * Демо-ход ассистента для моков (#895, #1422): реплика перед вызовом, сам
 * вызов и честный ответ про демо-режим. Вынесено из `assistant-chat-handlers.ts`
 * по I5 — сценарий хода отдельно от маршрутов.
 */

/** Промежуточная реплика демо-хода (#1422): сказана ДО вызова инструмента
 *  и после ответа живёт в свёрнутом ходе работы, а не пузырём. */
export const DEMO_NOTE = 'Сейчас посмотрю, что есть в портале.';

/** Демонстрационный ход: инструмент + текст, честно про демо-режим. */
export function demoStep(question: string): { text: string; tool: AssistantToolCall } {
  const lower = question.toLowerCase();
  const tools: AssistantToolCall = {
    id: crypto.randomUUID(),
    toolId: 'context.get',
    title: 'Контекст экрана',
    step: 1,
    status: 'done',
    args: {},
    resultPreview: 'Демо-режим: данные портала не запрашивались',
    durationMs: 6,
    errorCode: null,
    href: null,
    hrefLabel: null,
  };
  if (/просроч|дедлайн|горит/.test(lower)) {
    return {
      text: 'В демонстрационном режиме данных портала нет. На рабочем портале я вызову журнал задач и покажу просроченные поручения со сроками, стадиями и исполнителями.',
      tool: {
        ...tools,
        toolId: 'tasks.list',
        title: 'Задачи: список',
        args: { scope: 'mine', overdue: true },
      },
    };
  }
  if (/письм|контрагент|корреспонденц/.test(lower)) {
    return {
      text: 'В демонстрационном режиме реестр писем пуст. На рабочем портале я найду письма по корреспонденту: номер, тема, стадия, срок ответа; вложения — только описью, содержимое файлов не читается.',
      tool: {
        ...tools,
        toolId: 'letters.list',
        title: 'Письма: реестр',
        args: { box: 'incoming' },
      },
    };
  }
  return {
    text: 'Это демонстрационный режим ИИ-ассистента: провайдер моделей не подключён, данные портала не запрашиваются. На рабочем портале отвечу по задачам, письмам, проектам и беседам в пределах ваших прав.',
    tool: tools,
  };
}
