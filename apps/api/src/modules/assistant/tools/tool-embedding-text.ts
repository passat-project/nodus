import { createHash } from 'node:crypto';

import { z } from 'zod';

import type { AssistantToolDefinition, AssistantToolModule } from './tool-definition.js';

/** Человеческие названия модулей портала для богатого векторного представления инструмента (#1386). */
const MODULE_LABELS: Record<AssistantToolModule, string> = {
  tasks: 'Задачи и поручения',
  projects: 'Проекты и структура папок',
  letters: 'Корреспонденция и письма',
  chat: 'Мессенджер, беседы и сообщения',
  directory: 'Сотрудники, контакты и оргструктура',
  dictionaries: 'Справочники портала',
  crm: 'Контрагенты и организации (CRM)',
  notifications: 'Уведомления и режим тишины',
  workflows: 'Процессы, маршруты и типы сущностей',
  system: 'Системные действия, контекст экрана, ссылки и блокнот',
  files: 'Вложения и чтение файлов (PDF, DOCX, OCR)',
  search: 'Единый поиск по порталу',
  kb: 'База знаний, регламенты и руководство по Nodus',
  ext: 'Внешние сервисы и интернет (MCP)',
};

/** Извлекает компактный список параметров инструмента из его zod-схемы для текстового описания. */
function summarizeParameters(tool: AssistantToolDefinition): string {
  const schema = z.toJSONSchema(tool.input, { io: 'input' }) as {
    properties?: Record<string, { type?: string; description?: string; enum?: unknown[] }>;
    required?: string[];
  };
  const properties = schema.properties ?? {};
  const required = new Set(schema.required ?? []);
  const entries = Object.entries(properties);
  if (entries.length === 0) return 'без параметров';
  return entries
    .slice(0, 12)
    .map(([name, prop]) => {
      const req = required.has(name) ? '*' : '';
      const typeLabel = prop.enum ? prop.enum.slice(0, 5).join('|') : (prop.type ?? 'any');
      const desc = prop.description ? ` (${prop.description.slice(0, 60)})` : '';
      return `${name}${req}: ${typeLabel}${desc}`;
    })
    .join('; ');
}

/**
 * Богатое текстовое описание инструмента для векторизации `Qwen3-Embedding-4B` (#1386).
 *
 * Осознанно НЕ включает `whenNotToUse`: отрицания («не для создания задачи (tasks.create)»)
 * искажают косинусную близость bi-encoder'а, притягивая запрос к неверному инструменту.
 * Разграничение по `whenNotToUse` выполняется на втором этапе кросс-энкодером (`formatToolForRerank`).
 */
export function formatToolForEmbedding(tool: AssistantToolDefinition): string {
  const moduleLabel = MODULE_LABELS[tool.module] ?? tool.module;
  const kindLabel =
    tool.kind === 'write'
      ? 'Изменение, создание или выполнение действия в портале (карточка подтверждения)'
      : 'Чтение, поиск или просмотр данных';
  const subjects = [tool.subject, ...(tool.alsoSubjects ?? [])].filter(Boolean).join(', ');
  const keywords = (tool.keywords ?? []).join(', ');
  const lines = [
    `Инструмент: ${tool.id} — ${tool.title}`,
    `Модуль: ${moduleLabel}. Вид: ${kindLabel}.`,
    subjects ? `Объект: ${subjects}.` : null,
    tool.why ? `Назначение: ${tool.why}` : null,
    `Описание: ${tool.description}`,
    tool.whenToUse ? `Когда использовать: ${tool.whenToUse}` : null,
    keywords ? `Ключевые слова и синонимы: ${keywords}.` : null,
    `Параметры: ${summarizeParameters(tool)}.`,
    tool.returns ? `Результат: ${tool.returns}` : null,
    tool.example?.note ? `Пример: ${tool.example.note}.` : null,
  ];
  return lines.filter((line): line is string => line !== null).join('\n');
}

/**
 * Полный документ инструмента для кросс-энкодера `bge-reranker-v2-m3` (#1386).
 *
 * В отличие от эмбеддинга, кросс-энкодер оценивает пару `(query, document)` совместно
 * и отлично понимает отрицания `whenNotToUse`, что резко снижает путаницу соседних операций
 * (например, `tasks.list` vs `tasks.create` или `chat.send` vs `chat.direct_message`).
 */
export function formatToolForRerank(tool: AssistantToolDefinition): string {
  const base = formatToolForEmbedding(tool);
  const extra = [
    tool.whenNotToUse ? `Когда НЕ использовать: ${tool.whenNotToUse}` : null,
    tool.nextStep ? `Следующий шаг: ${tool.nextStep}` : null,
  ].filter((line): line is string => line !== null);
  return extra.length > 0 ? `${base}\n${extra.join('\n')}` : base;
}

/**
 * Компактная JSON-схема аргументов инструмента (без `$schema`) для выдачи в `tool_result`
 * при вызове `tools.search` (паттерн Progressive Tool Discovery + `tools.call`, #1386).
 */
export function compactToolJsonSchema(tool: AssistantToolDefinition): Record<string, unknown> {
  const schema = z.toJSONSchema(tool.input, { io: 'input' }) as Record<string, unknown>;
  delete schema.$schema;
  return Object.keys(schema).length > 0 ? schema : { type: 'object', properties: {} };
}

/**
 * Форматирует найденный инструмент для ответа `tools.search` в `tool_result` (append-only):
 * даёт модели точный `toolId`, вид действия, правила выбора, JSON-схему аргументов и пример,
 * не изменяя top-level массив `tools[]` и сохраняя KV-cache провайдера (#1386).
 */
export function formatFoundToolForModel(
  tool: AssistantToolDefinition,
  index: number,
  isNative: boolean,
): string {
  const kindTag =
    tool.kind === 'write'
      ? tool.effect === 'irreversible'
        ? 'запись — необратимое действие, карточка подтверждения'
        : 'запись — создаст карточку подтверждения'
      : 'чтение';
  const invokeTag = isNative ? 'базовый — можно вызывать напрямую' : 'вызов через tools.call';
  const schema = compactToolJsonSchema(tool);
  const requiredFields = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const requiredLine = requiredFields.length > 0 ? requiredFields.join(', ') : 'нет обязательных';
  const schemaJson = JSON.stringify(schema);
  const consequences = tool.kind === 'write' ? tool.card?.consequences : undefined;
  const lines = [
    `${index + 1}. ${tool.id} — ${tool.title} [${kindTag}; ${invokeTag}]`,
    `   Зачем: ${tool.why ?? tool.description}`,
    tool.whenToUse ? `   Когда да: ${tool.whenToUse}` : null,
    tool.whenNotToUse ? `   Когда нет: ${tool.whenNotToUse}` : null,
    consequences ? `   Последствия: ${consequences}` : null,
    `   Обязательные аргументы: ${requiredLine}`,
    `   Аргументы (JSON Schema): ${schemaJson}`,
    tool.returns ? `   Результат: ${tool.returns}` : null,
    tool.example ? `   Пример аргументов: ${JSON.stringify(tool.example.input)}` : null,
  ];
  return lines.filter((line): line is string => line !== null).join('\n');
}

/** Скалярное произведение двух L2-нормализованных векторов (= cosine similarity). */
export function dotProduct(
  a: readonly number[] | Float32Array,
  b: readonly number[] | Float32Array,
): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += a[i]! * b[i]!;
  }
  return sum;
}

/** Короткий SHA-256 хэш текста для обнаружения изменений описаний инструментов. */
export function hashToolText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** Объединяет внешний `AbortSignal` с интерактивным таймаутом. */
export function combineTimeoutSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Слияние лексической и векторной ног по Reciprocal Rank Fusion (`k = 60`). */
export function fuseToolRrf(
  lexTop: readonly AssistantToolDefinition[],
  vecTop: readonly AssistantToolDefinition[],
  topN: number,
  k = 60,
): { tool: AssistantToolDefinition; rrfScore: number }[] {
  const byId = new Map<string, { tool: AssistantToolDefinition; rrfScore: number }>();
  const addList = (list: readonly AssistantToolDefinition[]): void => {
    for (let rank = 0; rank < list.length; rank += 1) {
      const tool = list[rank]!;
      const contribution = 1 / (k + rank + 1);
      const existing = byId.get(tool.id);
      if (existing) {
        existing.rrfScore += contribution;
      } else {
        byId.set(tool.id, { tool, rrfScore: contribution });
      }
    }
  };
  addList(lexTop);
  addList(vecTop);
  return [...byId.values()]
    .sort((a, b) => b.rrfScore - a.rrfScore || a.tool.id.localeCompare(b.tool.id))
    .slice(0, topN);
}
