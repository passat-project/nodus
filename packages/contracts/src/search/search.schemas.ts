import { z } from 'zod';

import { conversationTypeSchema } from '../chat/chat.schemas.js';
import { kbSpaceKindSchema } from '../kb/kb-primitives.schemas.js';
import { nodeKindIconSchema } from '../projects/node-kind.schemas.js';
import { projectColorSchema } from '../projects/project-primitives.schemas.js';
import { letterDirectionSchema } from '../workflows/process-type.schemas.js';

/**
 * Поиск по порталу (#952): единое окно по проекции `search_documents`.
 *
 * Контракт — форма запроса и выдачи; семантика полей:
 * - `score` — относительная уверенность 0..1, НЕ сырой `ts_rank` и не число
 *   «релевантности» для показа пользователю: интерфейс объясняет результат
 *   причинами (`reasons`), а не процентами (защита от STRESS-разбора, #272).
 * - `snippet` — текст с маркерами `SEARCH_SNIPPET_START`/`SEARCH_SNIPPET_END`
 *   вокруг совпадения; фронт рендерит только текстовые узлы, HTML не
 *   допускается (безопасность вывода).
 * - `match` — `exact` (точное совпадение/префикс ноги или FTS) и `similar`
 *   (триграммы: «похоже на», ответ владельца В1, без автозамены).
 * - `sourceCreatedAt` — дата создания источника (не правки): по ней
 *   сортировка `newest` и фильтр периода.
 *
 * Заголовки/имена (`projectName`, `counterpartyName`, `conversationLabel`,
 * `authorName`) резолвит сервер при выдаче портами модулей-владельцев;
 * в поисковой проекции хранятся только id (переименования не требуют
 * переиндексации, #952 Р9).
 */

export const SEARCH_LIMITS = {
  /** Минимум символов запроса: односимвольный запрос — шум и полный скан. */
  queryMin: 2,
  queryMax: 256,
  /** Страница выдачи (до 50, как все списки портала). */
  limitMax: 50,
  /** Окно релевантности: глубже не листаем (курсор без offset). */
  windowMax: 100,
  /** Потолок total: счётчик останавливается, флаг `totalCapped`. */
  totalCap: 1_000,
} as const;

/** Маркеры подсветки в сниппете (управляющие символы, которых нет в данных:
 *  при индексации C0-символы вырезаются, #952 Р8). */
export const SEARCH_SNIPPET_START = '\u0001';
export const SEARCH_SNIPPET_END = '\u0002';

/** Источники единого поиска (закрытое множество, #952 Р1 + #1208 БЗ + #1395 папки + #1833 файлы). */
export const searchSourceTypeSchema = z.enum([
  'task',
  'letter',
  'message',
  'project',
  'project_node',
  'employee',
  'kb_page',
  'file',
]);
export type SearchSourceType = z.infer<typeof searchSourceTypeSchema>;

/** Режим поиска (#1252): мгновенный лексический (`instant`) или гибридный смысловой (`semantic`). */
export const searchModeSchema = z.enum(['instant', 'semantic']);
export type SearchMode = z.infer<typeof searchModeSchema>;

/** Тип совпадения: точное/полнотекстовое или триграммное «похоже на». */
export const searchMatchSchema = z.enum(['exact', 'similar']);
export type SearchMatch = z.infer<typeof searchMatchSchema>;

/** Источник лучшего совпадения для UI-меток (`[стр. N · скан]`, `[скриншот]`, `[голосовое]`, `[глава БЗ]`, #1252). */
export const searchMatchSourceSchema = z.enum([
  'title',
  'body',
  'attachment_pdf',
  'attachment_image',
  'voice',
  'kb_section',
  'semantic',
]);
export type SearchMatchSource = z.infer<typeof searchMatchSourceSchema>;

/** Метаданные точки совпадения для прямой навигации к странице/главе (#1252). */
export const searchMatchMetaSchema = z.object({
  page: z.number().int().positive().optional(),
  fileName: z.string().optional(),
  headingSlug: z.string().optional(),
  headingTitle: z.string().optional(),
});
export type SearchMatchMeta = z.infer<typeof searchMatchMetaSchema>;

/** Почему результат оказался в выдаче (человеческие подписи — в i18n). */
export const searchReasonSchema = z.enum([
  'title',
  'body',
  'number',
  'counterparty',
  'recent',
  'participant',
]);
export type SearchReason = z.infer<typeof searchReasonSchema>;

/** Порядок выдачи: по релевантности (курсор score) или по дате источника. */
export const searchSortSchema = z.enum(['relevance', 'newest']);
export type SearchSort = z.infer<typeof searchSortSchema>;

/** Подсказка вместо «ничего не найдено»: стоп-слова или пустая проекция. */
export const searchHintSchema = z.enum(['stopwords', 'index_empty']);
export type SearchHint = z.infer<typeof searchHintSchema>;

/** `types` в query: `task,letter` (одно значение — тоже строка, не массив;
 *  принят и готовый массив — прямые вызовы схемы и тесты). */
const searchTypesParam = z.preprocess(
  (value) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((part) => part.trim())
          .filter((part) => part !== '')
      : value,
  z
    .array(searchSourceTypeSchema)
    .min(1)
    .max(8)
    // Дубли не расширяют фильтр, но ломают фасеты/подписи — массив уникален.
    .refine((types) => new Set(types).size === types.length, {
      message: 'types must be unique',
    })
    .optional(),
);

/** `spaceIds` в query (#1250): CSV-список UUID баз знаний или массив.
 *  На сервере пересекается с `KB_VISIBILITY_READER.readableSpaceIds` в pre-filter,
 *  поэтому передача чужого UUID никогда не раскрывает закрытую базу знаний. */
const searchSpaceIdsParam = z.preprocess(
  (value) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((part) => part.trim())
          .filter((part) => part !== '')
      : value,
  z
    .array(z.uuid())
    .min(1)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'spaceIds must be unique',
    })
    .optional(),
);

/** Проверяет, что год границы периода поиска лежит в диапазоне `0001..9999` (PostgreSQL не поддерживает год `0000`, #1918). */
function isValidSearchBoundaryYear(raw: string): boolean {
  const match = /^(\d{4})-/.exec(raw);
  if (!match) return false;
  const year = Number(match[1]);
  return year >= 1 && year <= 9999;
}

/**
 * Граница периода поиска (#1264): календарная дата `YYYY-MM-DD` (трактуется как
 * UTC-день) или точный ISO-момент (например, локальная полночь пользователя в UTC,
 * чтобы фильтр «Сегодня» работал корректно с 00:00 до 02:59 в часовых поясах UTC+N).
 */
const searchBoundarySchema = z
  .union([z.iso.datetime({ offset: true }), z.iso.date()])
  .refine(isValidSearchBoundaryYear, { message: 'Date year must be between 0001 and 9999' });

/**
 * Запрос `GET /api/v1/search`. `q` обязателен (2..256, trim);
 * `types` — фильтр по источникам (`types=task,letter`), `projectId` — по
 * проекту (задачи, письма, проекты; сообщения в v1 проектом не фильтруются —
 * #952 N7), `conversationId` — по сообщениям одной беседы (поиск внутри
 * открытого чата, #956): строки других типов без `conversation_id` в такую
 * выдачу не попадают; `spaceIds` — фильтр по конкретным базам знаний (#1250,
 * пересекается с правами `KB_VISIBILITY_READER` в pre-filter: при передаче без
 * `types` сужает выдачу до этих БЗ, при явном выборе нескольких `types` сужает
 * ветку `kb_page`); `from`/`to` — по `sourceCreatedAt` (день UTC или ISO-момент),
 * `cursor` — из `nextCursor`.
 */
export const searchRequestSchema = z.object({
  q: z
    .string()
    .trim()
    .min(SEARCH_LIMITS.queryMin)
    .max(SEARCH_LIMITS.queryMax)
    .refine((value) => !value.includes('\u0000'), {
      message: 'Query must not contain null byte',
    }),
  types: searchTypesParam,
  projectId: z.uuid().optional(),
  /** Мягкий буст ранжирования для сущностей указанного проекта (для `++`/`@@` и окна скрепки, #1395).
   *  Если проект не виден зрителю, сервер молча игнорирует параметр (без оракула). */
  boostProjectId: z.uuid().optional(),
  /** Фильтр «сообщения этой беседы» (#956). Видимость по-прежнему
   *  pre-filter членства: чужая беседа даёт пустую выдачу (не 403). */
  conversationId: z.uuid().optional(),
  /** Исключить конфиденциальные тексты из выдачи (#1277, ADR-0044/0050):
   *  ИИ-ассистент не отправляет их облачной LLM. UI не передаёт — поведение
   *  поиска портала не меняется. */
  excludeConfidential: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  /** Фильтр по конкретным базам знаний (#1250); пересекается с доступными БЗ в pre-filter. */
  spaceIds: searchSpaceIdsParam,
  from: searchBoundarySchema.optional(),
  to: searchBoundarySchema.optional(),
  /** Режим поиска (#1252): `instant` (< 80 мс) по умолчанию или `semantic` (FTS + pgvector + RRF + реранкер). */
  mode: searchModeSchema.default('instant'),
  sort: searchSortSchema.default('relevance'),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(SEARCH_LIMITS.limitMax).default(20),
});
export type SearchRequest = z.infer<typeof searchRequestSchema>;

/** Общие поля результата любого типа. */
const searchHitBase = {
  /** id источника (задача/письмо/сообщение/проект/сотрудник). */
  id: z.uuid(),
  /** Название строки: номер + тема письма, ФИО, имя проекта, заголовок задачи. */
  title: z.string(),
  /** Сниппет с маркерами `SEARCH_SNIPPET_START`/`SEARCH_SNIPPET_END`. */
  snippet: z.string(),
  /** Относительная уверенность 0..1 (наружу не сырой скор). */
  score: z.number().min(0).max(1),
  /** Откалиброванная оценка кросс-энкодера (0.00–0.99); заполняется ТОЛЬКО в `mode=semantic` (#1252). */
  relevanceScore: z.number().min(0).max(1).nullable().optional(),
  /** Источник совпадения для компактных меток UI (#1252). */
  matchSource: searchMatchSourceSchema.optional(),
  /** Метаданные совпадения (страница вложения, файл, глава БЗ) для прямой навигации (#1252). */
  matchMeta: searchMatchMetaSchema.optional(),
  match: searchMatchSchema,
  /** Причины попадания (дедуплицированы сервером). */
  reasons: z.array(searchReasonSchema),
  /** Дата создания источника — строка «12 ноя» и сортировка `newest`. */
  sourceCreatedAt: z.iso.datetime(),
  /** Первый совпавший кастомный атрибут (например, шифр), если запрос не совпал в заголовке (#1395). */
  matchedAttr: z.object({ label: z.string(), value: z.string() }).nullable().optional(),
};

export const searchTaskHitSchema = z.object({
  ...searchHitBase,
  type: z.literal('task'),
  meta: z.object({
    /** Номер задачи («ПП-123» → 123); null — номер ещё не присвоен. */
    number: z.number().int().positive().nullable(),
    projectId: z.uuid().nullable(),
    projectName: z.string().nullable(),
    deadline: z.iso.datetime().nullable(),
  }),
});
export type SearchTaskHit = z.infer<typeof searchTaskHitSchema>;

export const searchLetterHitSchema = z.object({
  ...searchHitBase,
  type: z.literal('letter'),
  meta: z.object({
    regNumber: z.string().nullable(),
    counterpartyId: z.uuid().nullable(),
    counterpartyName: z.string().nullable(),
    direction: letterDirectionSchema,
  }),
});
export type SearchLetterHit = z.infer<typeof searchLetterHitSchema>;

export const searchMessageHitSchema = z.object({
  ...searchHitBase,
  type: z.literal('message'),
  meta: z.object({
    conversationId: z.uuid(),
    conversationType: conversationTypeSchema,
    /** Подпись беседы: «чат задачи ПП-123», «чат письма Вх-2026/431», название. */
    conversationLabel: z.string(),
    taskNumber: z.number().int().positive().nullable(),
    regNumber: z.string().nullable(),
    messageId: z.uuid(),
    seq: z.number().int().positive(),
    threadRootId: z.uuid().nullable(),
    authorId: z.uuid().nullable(),
    authorName: z.string().nullable(),
    createdAt: z.iso.datetime(),
  }),
});
export type SearchMessageHit = z.infer<typeof searchMessageHitSchema>;

export const searchProjectHitSchema = z.object({
  ...searchHitBase,
  type: z.literal('project'),
  meta: z.object({
    code: z.string().nullable(),
    status: z.string(),
  }),
});
export type SearchProjectHit = z.infer<typeof searchProjectHitSchema>;

/** Результат поиска — папка структуры проекта (#1395). */
export const searchProjectNodeHitSchema = z.object({
  ...searchHitBase,
  type: z.literal('project_node'),
  meta: z.object({
    projectId: z.uuid(),
    projectName: z.string().nullable(),
    code: z.string().nullable(),
    kindName: z.string().nullable(),
    kindIcon: nodeKindIconSchema.nullable().optional(),
    kindColor: projectColorSchema.nullable().optional(),
  }),
});
export type SearchProjectNodeHit = z.infer<typeof searchProjectNodeHitSchema>;

export const searchEmployeeHitSchema = z.object({
  ...searchHitBase,
  type: z.literal('employee'),
  meta: z.object({
    positionName: z.string().nullable(),
    departmentName: z.string().nullable(),
    email: z.string().nullable(),
  }),
});
export type SearchEmployeeHit = z.infer<typeof searchEmployeeHitSchema>;

/** Результат поиска — опубликованная статья базы знаний (#1208). */
export const searchKbPageHitSchema = z.object({
  ...searchHitBase,
  type: z.literal('kb_page'),
  meta: z.object({
    spaceId: z.uuid(),
    spaceName: z.string(),
    spaceKind: kbSpaceKindSchema,
    projectId: z.uuid().nullable(),
    /** Хлебные крошки пути папок внутри базы знаний. */
    pathLabel: z.string(),
  }),
});
export type SearchKbPageHit = z.infer<typeof searchKbPageHitSchema>;

/** Типы родительских сущностей, к которым может быть привязан файл в выдаче поиска (#1833). */
export const searchFileContextTypeSchema = z.enum(['task', 'letter', 'message', 'kb_page']);
export type SearchFileContextType = z.infer<typeof searchFileContextTypeSchema>;

/** Результат поиска — прикреплённый файл портала (#1833). */
export const searchFileHitSchema = z.object({
  ...searchHitBase,
  type: z.literal('file'),
  meta: z.object({
    /** Расширение файла в нижнем регистре без точки (например, `pdf`, `xlsx`). */
    ext: z.string().nullable(),
    mime: z.string(),
    size: z.number().int().nonnegative(),
    /** Тип видимого текущему пользователю родительского источника (для перехода к сущности). */
    contextType: searchFileContextTypeSchema.nullable(),
    /** ID видимого родительского источника (задачи, письма, сообщения или статьи БЗ). */
    contextId: z.uuid().nullable(),
    /** Человеческая подпись видимого источника («Письмо Вх-2026/12», «Задача ПП-123», «Чат …»). */
    contextLabel: z.string().nullable(),
    projectId: z.uuid().nullable(),
    projectName: z.string().nullable(),
    /** Идентификатор беседы и корня треда, если источник — сообщение чата. */
    conversationId: z.uuid().nullable().optional(),
    threadRootId: z.uuid().nullable().optional(),
  }),
});
export type SearchFileHit = z.infer<typeof searchFileHitSchema>;

/** Результат поиска — дискриминированный union по `type` (UI-ветки по типу). */
export const searchHitSchema = z.discriminatedUnion('type', [
  searchTaskHitSchema,
  searchLetterHitSchema,
  searchMessageHitSchema,
  searchProjectHitSchema,
  searchProjectNodeHitSchema,
  searchEmployeeHitSchema,
  searchKbPageHitSchema,
  searchFileHitSchema,
]);
export type SearchHit = z.infer<typeof searchHitSchema>;

/**
 * Фасеты по типам: количества считаются по всем фильтрам, КРОМЕ выбранного
 * `types` (чипы показывают, что ещё доступно), и по полному предикату
 * совпадения — `total`/фасеты не режутся окнами поисковых ног. Выключенные
 * модулем типы отсутствуют в фасетах; панель фильтров при этом показывает
 * все пять источников портала постоянно (вердикт владельца 18.11.2026):
 * нулевые строки приглушены, а не скрыты.
 */
export const searchFacetsSchema = z.object({
  types: z.partialRecord(searchSourceTypeSchema, z.number().int().nonnegative()),
});
export type SearchFacets = z.infer<typeof searchFacetsSchema>;

export const searchResponseSchema = z.object({
  items: z.array(searchHitSchema),
  nextCursor: z.string().nullable(),
  /** Всего совпадений; счёт останавливается на `SEARCH_LIMITS.totalCap`. */
  total: z.number().int().nonnegative(),
  /** true — совпадений больше потолка счёта (`total` = потолок). */
  totalCapped: z.boolean(),
  facets: searchFacetsSchema,
  hint: searchHintSchema.nullable(),
  /** Фактический режим, в котором сформирован ответ (`instant` или `semantic`, #1252). */
  mode: searchModeSchema,
  /** Доступен ли локальный контур умного поиска (эмбеддер + реранкер) на сервере (#1252). */
  semanticAvailable: z.boolean(),
  /** true — запрошен `mode=semantic`, но локальный сервис был недоступен/упал по таймауту и выполнен fallback на `instant` (#1252). */
  degradedToInstant: z.boolean().optional(),
  /** Фактический запрос в переключённой раскладке, по которому сформирована выдача при пустом исходном поиске (#1807). */
  correctedQuery: z.string().optional(),
  tookMs: z.number().int().nonnegative(),
});
export type SearchResponse = z.infer<typeof searchResponseSchema>;

/** Query-параметры свежих подсказок для `++`/`@@` и окна «Ссылка» (`GET /api/v1/search/mention-suggestions`, #1395). */
export const mentionSuggestionsQuerySchema = z.object({
  projectId: z.uuid().optional(),
  /** Строго ограничить подсказки сущностями указанного видимого проекта (тоггл «Текущий проект» в окне скрепки). */
  onlyProject: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
export type MentionSuggestionsQuery = z.infer<typeof mentionSuggestionsQuerySchema>;

/** Сгруппированные свежие подсказки сущностей (≤ 4 на группу, при `q.length < 2`, #1395). */
export const mentionSuggestionsResponseSchema = z.object({
  groups: z.object({
    task: z.array(searchTaskHitSchema),
    letter: z.array(searchLetterHitSchema),
    project: z.array(searchProjectHitSchema),
    project_node: z.array(searchProjectNodeHitSchema),
  }),
});
export type MentionSuggestionsResponse = z.infer<typeof mentionSuggestionsResponseSchema>;
