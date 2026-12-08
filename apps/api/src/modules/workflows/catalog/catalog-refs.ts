/**
 * Ссылки по кодам в системном каталоге «Процессов» (#463). id стадий, кнопок,
 * шаблонов задач и типов неизвестны до засева, поэтому данные каталога
 * адресуют их плейсхолдерами строк:
 *
 * - `@stage:<code>` — стадия своего маршрута;
 * - `@transition:<workflowCode>/<code>` (или `@transition:<code>` — кнопка
 *   своего маршрута);
 * - `@template:<typeCode>/<templateCode>` — шаблон задачи типа (#436);
 * - `@type:<typeCode>` — тип процесса.
 *
 * Засев подменяет их на id рекурсивно по JSON шагов, условий, проверок и
 * событий. Неизвестный код — ошибка засева: тихая ссылка «в никуда» всплыла бы
 * только на публикации или, хуже, в рантайме нажатия.
 */

/** Резолвер ссылок каталога: id по коду или исключение. */
export interface CatalogRefs {
  /** Стадия своего маршрута (`@stage:<code>`) или чужого (`@stage:<workflowCode>/<code>`). */
  stage(code: string, workflowCode?: string | null): string | Promise<string>;
  /** `workflowCode` — null: кнопка своего маршрута. */
  transition(workflowCode: string | null, code: string): string | Promise<string>;
  /** Действие маршрута (`@action:<workflowCode>/<code>`, #638). */
  action?: (workflowCode: string, code: string) => string | Promise<string>;
  template(typeCode: string, code: string): string | Promise<string>;
  type(code: string): string | Promise<string>;
  /** Внутренний номер портального атрибута по его UUID (`@field_number:<uuid>`, #557). */
  fieldNumber?: (fieldId: string) => number | Promise<number>;
  /** UUID элемента справочника по коду справочника и коду элемента (`@dict_item:<dict>/<code>`, #638). */
  dictItem?: (dictCode: string, itemCode: string) => string | Promise<string>;
}

/** Неизвестный/неразобранный код ссылки каталога — старт не поднимается. */
export class CatalogPlaceholderError extends Error {
  constructor(
    readonly placeholder: string,
    reason: string,
  ) {
    super(`Системный каталог: ${placeholder} — ${reason}`);
    this.name = 'CatalogPlaceholderError';
  }
}

export interface CatalogRefsSource {
  /** Код своего маршрута: `@transition:<code>` без префикса — про него. */
  workflowCode: string;
  /** Код стадии → id (стадии маршрута уже засеяны). */
  stages: ReadonlyMap<string, string>;
  /** Код кнопки → id (id новых кнопок каталог вычисляет до записи). */
  transitions: ReadonlyMap<string, string>;
  /** Ключ — `<typeCode>/<templateCode>` (шаблон задачи типа, #436). */
  templates: ReadonlyMap<string, string>;
  types: ReadonlyMap<string, string>;
  /** Кнопка чужого маршрута: id или null — маршрут/кнопка не найдены. */
  foreignTransition: (workflowCode: string, code: string) => Promise<string | null>;
  /** Стадия чужого маршрута: id или null — маршрут/стадия не найдены (#638). */
  foreignStage?: (workflowCode: string, code: string) => Promise<string | null>;
  /** Действие чужого маршрута: id или null — маршрут/действие не найдены (#638). */
  foreignAction?: (workflowCode: string, code: string) => Promise<string | null>;
  /** Карта UUID атрибута → его внутренний `FieldDefinition.number` (#557). */
  fieldNumbers?: ReadonlyMap<string, number>;
  /** Резолвер активного элемента справочника по кодам (`@dict_item:<dict>/<code>`, #638). */
  dictItem?: (dictCode: string, itemCode: string) => Promise<string | null>;
}

export function createCatalogRefs(source: CatalogRefsSource): CatalogRefs {
  return {
    stage: (code, workflowCode) => {
      if (!workflowCode || workflowCode === source.workflowCode) {
        return found(source.stages.get(code), `@stage:${code}`, 'стадия не найдена в маршруте');
      }
      if (!source.foreignStage) {
        throw new CatalogPlaceholderError(
          `@stage:${workflowCode}/${code}`,
          'резолвер стадий чужих маршрутов недоступен',
        );
      }
      return source
        .foreignStage(workflowCode, code)
        .then((id) =>
          found(id, `@stage:${workflowCode}/${code}`, 'стадия чужого маршрута не найдена'),
        );
    },
    transition: (workflowCode, code) => {
      if (workflowCode === null || workflowCode === source.workflowCode) {
        return found(
          source.transitions.get(code),
          `@transition:${code}`,
          'кнопка не найдена в маршруте',
        );
      }
      return source
        .foreignTransition(workflowCode, code)
        .then((id) =>
          found(id, `@transition:${workflowCode}/${code}`, 'кнопка не найдена или в архиве'),
        );
    },
    action: (workflowCode, code) => {
      if (!source.foreignAction) {
        throw new CatalogPlaceholderError(
          `@action:${workflowCode}/${code}`,
          'резолвер действий маршрутов недоступен',
        );
      }
      return source
        .foreignAction(workflowCode, code)
        .then((id) =>
          found(id, `@action:${workflowCode}/${code}`, 'действие не найдено или в архиве'),
        );
    },
    template: (typeCode, code) =>
      found(
        source.templates.get(`${typeCode}/${code}`),
        `@template:${typeCode}/${code}`,
        'шаблон задачи не засеян у типа',
      ),
    type: (code) => found(source.types.get(code), `@type:${code}`, 'тип процесса не засеян'),
    fieldNumber: (fieldId) => {
      const num = source.fieldNumbers?.get(fieldId);
      if (num === undefined) {
        throw new CatalogPlaceholderError(
          `@field_number:${fieldId}`,
          'атрибут не найден в реестре',
        );
      }
      return num;
    },
    dictItem: (dictCode, itemCode) => {
      if (!source.dictItem) {
        throw new CatalogPlaceholderError(
          `@dict_item:${dictCode}/${itemCode}`,
          'резолвер элементов справочников недоступен',
        );
      }
      return source
        .dictItem(dictCode, itemCode)
        .then((id) =>
          found(id, `@dict_item:${dictCode}/${itemCode}`, 'элемент справочника не найден'),
        );
    },
  };
}

function found(id: string | null | undefined, placeholder: string, reason: string): string {
  if (!id) throw new CatalogPlaceholderError(placeholder, reason);
  return id;
}

const PLACEHOLDER =
  /^@(stage|transition|action|template|type|field_number|dict_item):([^/\s]+)(?:\/([^/\s]+))?$/;
const PLACEHOLDER_HEAD = /^@(stage|transition|action|template|type|field_number|dict_item):/;

/** Рекурсивная подмена ссылок в JSON каталога (шаги, условия, проверки, события, формулы). */
export async function resolveCatalogRefs<T>(value: T, refs: CatalogRefs): Promise<T> {
  return (await resolveValue(value, refs)) as T;
}

async function resolveValue(value: unknown, refs: CatalogRefs): Promise<unknown> {
  if (typeof value === 'string') return resolveString(value, refs);
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => resolveValue(item, refs)));
  }
  if (isPlainObject(value)) {
    const entries = await Promise.all(
      Object.entries(value).map(
        async ([key, item]) => [key, await resolveValue(item, refs)] as const,
      ),
    );
    return Object.fromEntries(entries);
  }
  return value;
}

/** Только данные JSON: Date/классы/буферы не обходим и не пересобираем. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

async function resolveString(value: string, refs: CatalogRefs): Promise<string | number> {
  if (!value.startsWith('@')) return value;
  const match = PLACEHOLDER.exec(value);
  if (!match) {
    if (PLACEHOLDER_HEAD.test(value)) {
      throw new CatalogPlaceholderError(value, 'ссылка не разобрана');
    }
    return value;
  }
  const kind = match[1];
  const head = match[2]!;
  const tail = match[3];
  switch (kind) {
    case 'stage':
      return tail === undefined ? refs.stage(head) : refs.stage(tail, head);
    case 'type':
      if (tail !== undefined) {
        throw new CatalogPlaceholderError(value, 'лишний код: у типа его нет');
      }
      return refs.type(head);
    case 'field_number':
      if (tail !== undefined || !refs.fieldNumber) {
        throw new CatalogPlaceholderError(value, 'номер атрибута недоступен в контексте каталога');
      }
      return refs.fieldNumber(head);
    case 'transition':
      return tail === undefined ? refs.transition(null, head) : refs.transition(head, tail);
    case 'action':
      if (tail === undefined || !refs.action) {
        throw new CatalogPlaceholderError(
          value,
          'нужен код маршрута: @action:<workflowCode>/<code>',
        );
      }
      return refs.action(head, tail);
    case 'dict_item':
      if (tail === undefined || !refs.dictItem) {
        throw new CatalogPlaceholderError(
          value,
          'нужен код справочника: @dict_item:<dictCode>/<itemCode>',
        );
      }
      return refs.dictItem(head, tail);
    case 'template':
      if (tail === undefined) {
        throw new CatalogPlaceholderError(
          value,
          'нужен код типа: @template:<typeCode>/<templateCode>',
        );
      }
      return refs.template(head, tail);
    default:
      throw new CatalogPlaceholderError(value, 'неизвестный вид ссылки');
  }
}
