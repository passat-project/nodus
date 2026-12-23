import type { LetterBox, LetterListPreset } from '@nodus/contracts';

/** Серверные фильтры списка и журналов писем (`GET /letters`, #55, #465). */
export interface LettersListFilters {
  search?: string;
  counterpartyId?: string;
  /** Рамка проекта вкладки-списка (#435): только письма этого проекта. */
  projectId?: string;
  /** Фильтр по портфелю проектов (#465). */
  portfolioId?: string;
  /** Встроенный серверный пресет журнала (#465). */
  preset?: LetterListPreset;
  stageId?: string;
  addresseeId?: string;
  executorId?: string;
  resolverId?: string;
  authorId?: string;
  receiptMethodId?: string;
  sendMethodId?: string;
  regDateFrom?: string;
  regDateTo?: string;
  deadlineFrom?: string;
  deadlineTo?: string;
  confidential?: boolean;
}

/** Нормализует только заданные дополнительные фильтры #465, чтобы пустой объект
 *  сохранял прежний вид ключа (обратная совместимость с существующими тестами). */
function normalizeListFilters(filters: LettersListFilters) {
  return {
    search: filters.search ?? '',
    counterpartyId: filters.counterpartyId ?? '',
    projectId: filters.projectId ?? '',
    ...(filters.portfolioId ? { portfolioId: filters.portfolioId } : {}),
    ...(filters.preset ? { preset: filters.preset } : {}),
    ...(filters.stageId ? { stageId: filters.stageId } : {}),
    ...(filters.addresseeId ? { addresseeId: filters.addresseeId } : {}),
    ...(filters.executorId ? { executorId: filters.executorId } : {}),
    ...(filters.resolverId ? { resolverId: filters.resolverId } : {}),
    ...(filters.authorId ? { authorId: filters.authorId } : {}),
    ...(filters.receiptMethodId ? { receiptMethodId: filters.receiptMethodId } : {}),
    ...(filters.sendMethodId ? { sendMethodId: filters.sendMethodId } : {}),
    ...(filters.regDateFrom ? { regDateFrom: filters.regDateFrom } : {}),
    ...(filters.regDateTo ? { regDateTo: filters.regDateTo } : {}),
    ...(filters.deadlineFrom ? { deadlineFrom: filters.deadlineFrom } : {}),
    ...(filters.deadlineTo ? { deadlineTo: filters.deadlineTo } : {}),
    ...(filters.confidential !== undefined ? { confidential: filters.confidential } : {}),
  };
}

/** Ключи кэша корреспонденции — CANONICAL в shared (образец: tasks-keys.ts):
 *  потребители — фича корреспонденции, оболочка (счётчики), вкладка «Письма»
 *  карточки контрагента и палитра Ctrl+K (без cross-feature импорта, I6). */
export const lettersKeys = {
  all: ['letters'] as const,
  /** Префикс всех списков: регистрация, правка и спам инвалидируют разом. */
  lists: () => [...lettersKeys.all, 'list'] as const,
  /** Счётчики значка «Корреспонденция» и вкладки «Новые» (`GET /letters/counters`, #465). */
  counters: () => [...lettersKeys.all, 'counters'] as const,
  /** Список вкладки (`useInfiniteQuery`): box null — зарегистрированные
   *  обоих направлений (палитра, CRM). Фильтры нормализованы — одинаковые
   *  параметры дают один ключ. */
  list: (box: LetterBox | null, filters: LettersListFilters = {}) =>
    [...lettersKeys.lists(), box ?? 'registered', normalizeListFilters(filters)] as const,
  /** Письма контрагента (вкладка «Письма» карточки CRM). */
  byCounterparty: (counterpartyId: string) => lettersKeys.list(null, { counterpartyId }),
  detail: (id: string) => [...lettersKeys.all, 'detail', id] as const,
  /** Префикс всех карточек писем (инвалидация при изменении связанного контрагента). */
  detailsAll: () => [...lettersKeys.all, 'detail'] as const,
  transitions: (id: string) => [...lettersKeys.all, 'transitions', id] as const,
  /** Действия письма без смены статуса (#633, аудит В1). */
  actions: (id: string) => [...lettersKeys.all, 'actions', id] as const,
  history: (id: string) => [...lettersKeys.all, 'history', id] as const,
  /** Дерево «ёлочки» (#461): корень — верх цепочки от письма. */
  tree: (id: string) => [...lettersKeys.all, 'tree', id] as const,
  /** Поручения письма — задачи, созданные из него (блок «Поручения» карточки, #463). */
  assignments: (id: string) => [...lettersKeys.all, 'detail', 'assignments', id] as const,
  /** Префикс всех блоков «Поручения»: перечитываются все открытые блоки разом. */
  assignmentsAll: () => [...lettersKeys.all, 'detail', 'assignments'] as const,
  /** Держатели `correspondence.resolve` — группа «Принимают решения». */
  resolvers: () => [...lettersKeys.all, 'resolvers'] as const,
  /** Типы писем (`/workflows/types?category=letter`): префикс номера, выбор типа. */
  types: () => [...lettersKeys.all, 'types'] as const,
  /** Текст тела письма по подписанной ссылке (HTML/текст, Р9). */
  bodyText: (url: string) => [...lettersKeys.all, 'body', url] as const,
};
