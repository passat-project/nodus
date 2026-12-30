import type { FormulaNode, FormulaSource } from '@nodus/contracts';

/** Контекст значений для вычисления формул карточки схемы проекта (#38 п.2, п.16). */
export interface SchemeFormulaContext {
  /** Имя самой карточки (фолбэк для заголовка при пустом результате). */
  cardName: string;
  /** Имя и значения полей папки, в которой создаётся работа. */
  folder?: { name: string; kindId?: string; values?: Readonly<Record<string, unknown>> } | null;
  /** Цепочка предков папки (для `folder_nearest`). */
  ancestors?: readonly {
    name: string;
    kindId: string;
    values?: Readonly<Record<string, unknown>>;
  }[];
  /** Имя и значения полей проекта. */
  project?: { name: string; values?: Readonly<Record<string, unknown>> } | null;
  /** Карта `fieldNumber -> fieldId` (из реестра определений атрибутов). */
  fieldIdByNumber?: ReadonlyMap<number, string>;
  /** Подписи значений справочников (`optionId -> label`) для красивого текста в названии. */
  optionLabels?: ReadonlyMap<string, string>;
  /** Признак выходного дня по производственному календарю компании (#2061). */
  isDayOff?: (isoDate: string) => boolean;
}

/** Вычисляет AST-формулу названия задачи схемы (строка ≤ 200 символов, фолбэк `cardName`). */
export function evalSchemeTextFormula(
  node: FormulaNode | null | undefined,
  ctx: SchemeFormulaContext,
): string {
  if (!node) return ctx.cardName;
  const raw = evalFormulaAst(node, ctx, 0);
  const text = toDisplayText(raw, ctx.optionLabels).trim();
  return text.length > 0 ? text.slice(0, 200) : ctx.cardName;
}

/** Вычисляет AST-формулу описания задачи схемы (без обрезки 200 и без фолбэка на `cardName`). */
export function evalSchemeDescriptionFormula(
  node: FormulaNode | null | undefined,
  ctx: SchemeFormulaContext,
): string {
  if (!node) return '';
  const raw = evalFormulaAst(node, ctx, 0);
  return toDisplayText(raw, ctx.optionLabels).trim();
}

/** Вычисляет AST-формулу значения поля карточки схемы с сохранением исходного типа значения. */
export function evalSchemeFieldFormula(
  node: FormulaNode | null | undefined,
  ctx: SchemeFormulaContext,
): unknown {
  if (!node) return null;
  return evalFormulaAst(node, ctx, 0);
}

/** Рекурсивный вычислитель канонического AST `FormulaNode` (`packages/contracts/src/custom-fields/formula.ts`). */
function evalFormulaAst(
  node: FormulaNode | null | undefined,
  ctx: SchemeFormulaContext,
  depth: number,
): unknown {
  if (!node || depth > 24) return null;
  switch (node.kind) {
    case 'literal':
      return node.value;
    case 'field':
      return evalFieldRef(node.source, node.number, ctx);
    case 'system':
      return evalSystemRef(node.source, node.key, ctx);
    case 'op':
      return evalOp(
        node.op,
        node.args.map((arg) => evalFormulaAst(arg, ctx, depth + 1)),
        ctx.optionLabels,
      );
    case 'call':
      return evalCall(
        node.fn,
        node.args.map((arg) => evalFormulaAst(arg, ctx, depth + 1)),
        ctx.optionLabels,
        ctx.isDayOff,
      );
    default:
      return null;
  }
}

/** Вычисляет бинарный/вариативный оператор канонического AST `FormulaOperator`. */
function evalOp(
  op: string,
  args: readonly unknown[],
  optionLabels?: ReadonlyMap<string, string>,
): unknown {
  if (op === 'concat') {
    return args.map((v) => toDisplayText(v, optionLabels)).join('');
  }
  const left = args[0];
  const right = args[1];
  switch (op) {
    case 'add':
      return args.reduce<number>((acc, v) => acc + toNumber(v), 0);
    case 'sub':
      return toNumber(left) - toNumber(right);
    case 'mul':
      return args.reduce<number>((acc, v) => acc * toNumber(v), 1);
    case 'div': {
      const denom = toNumber(right);
      return denom === 0 ? 0 : toNumber(left) / denom;
    }
    case 'eq':
      return left === right;
    case 'ne':
      return left !== right;
    case 'lt':
      return compareValues(left, right) < 0;
    case 'le':
      return compareValues(left, right) <= 0;
    case 'gt':
      return compareValues(left, right) > 0;
    case 'ge':
      return compareValues(left, right) >= 0;
    default:
      return null;
  }
}

/** Вычисляет вызов стандартной функции `FormulaFunctionId`. */
function evalCall(
  fn: string,
  args: readonly unknown[],
  optionLabels?: ReadonlyMap<string, string>,
  isDayOff?: (isoDate: string) => boolean,
): unknown {
  switch (fn) {
    case 'if':
      return args[0] ? (args[1] ?? null) : (args[2] ?? null);
    case 'and':
      return args.every(Boolean);
    case 'or':
      return args.some(Boolean);
    case 'not':
      return !args[0];
    case 'contains': {
      const container = args[0];
      const needle = args[1];
      if (
        container === null ||
        container === undefined ||
        needle === null ||
        needle === undefined
      ) {
        return false;
      }
      const target = toDisplayText(needle, optionLabels).toLowerCase();
      if (Array.isArray(container)) {
        return container.some((item) => toDisplayText(item, optionLabels).toLowerCase() === target);
      }
      return (
        target.length > 0 && toDisplayText(container, optionLabels).toLowerCase().includes(target)
      );
    }
    case 'round': {
      const digits = Math.max(0, Math.min(8, Math.trunc(toNumber(args[1] ?? 0))));
      const factor = 10 ** digits;
      return Math.round(toNumber(args[0]) * factor) / factor;
    }
    case 'roundup': {
      const digits = Math.max(0, Math.min(8, Math.trunc(toNumber(args[1] ?? 0))));
      const factor = 10 ** digits;
      return Math.ceil(toNumber(args[0]) * factor) / factor;
    }
    case 'rounddown': {
      const digits = Math.max(0, Math.min(8, Math.trunc(toNumber(args[1] ?? 0))));
      const factor = 10 ** digits;
      return Math.floor(toNumber(args[0]) * factor) / factor;
    }
    case 'abs':
      return Math.abs(toNumber(args[0]));
    case 'left': {
      const str = toDisplayText(args[0], optionLabels);
      const count = Math.max(0, Math.trunc(toNumber(args[1] ?? 0)));
      return str.slice(0, count);
    }
    case 'right': {
      const str = toDisplayText(args[0], optionLabels);
      const count = Math.max(0, Math.trunc(toNumber(args[1] ?? 0)));
      return count === 0 ? '' : str.slice(-count);
    }
    case 'len':
      return toDisplayText(args[0], optionLabels).length;
    case 'text':
      return toDisplayText(args[0], optionLabels);
    case 'year': {
      const d = parseDate(args[0]);
      return d ? d.getUTCFullYear() : null;
    }
    case 'month': {
      const d = parseDate(args[0]);
      return d ? d.getUTCMonth() + 1 : null;
    }
    case 'day': {
      const d = parseDate(args[0]);
      return d ? d.getUTCDate() : null;
    }
    case 'datedif': {
      const a = parseDate(args[0]);
      const b = parseDate(args[1]);
      if (!a || !b) return null;
      return Math.round((b.getTime() - a.getTime()) / 86_400_000);
    }
    case 'is_day_off': {
      const d = parseDate(args[0]);
      if (!d) return null;
      const iso = `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(
        d.getUTCMonth() + 1,
      ).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      if (isDayOff) return isDayOff(iso);
      const dow = d.getUTCDay();
      return dow === 0 || dow === 6;
    }
    default:
      return null;
  }
}

/** Читает значение атрибута по `number` и источнику `FormulaSource`. */
function evalFieldRef(
  source: FormulaSource,
  fieldNumber: number,
  ctx: SchemeFormulaContext,
): unknown {
  const fieldId = ctx.fieldIdByNumber?.get(fieldNumber);
  if (!fieldId) return null;
  const values = resolveSourceValues(source, ctx);
  return values?.[fieldId] ?? null;
}

/** Читает системное поле по ключу `key` (`name`/`title`) и источнику `FormulaSource`. */
function evalSystemRef(source: FormulaSource, key: string, ctx: SchemeFormulaContext): unknown {
  if (key === 'name' || key === 'title') {
    if (source.kind === 'project') return ctx.project?.name ?? '';
    if (source.kind === 'folder_nearest') {
      if (ctx.folder?.kindId === source.kindId) return ctx.folder.name;
      return ctx.ancestors?.find((a) => a.kindId === source.kindId)?.name ?? '';
    }
    return ctx.folder?.name ?? ctx.project?.name ?? '';
  }
  return null;
}

/** Выбирает карту значений полей в зависимости от `FormulaSource`. */
function resolveSourceValues(
  source: FormulaSource,
  ctx: SchemeFormulaContext,
): Readonly<Record<string, unknown>> | undefined {
  if (source.kind === 'project') return ctx.project?.values;
  if (source.kind === 'folder_nearest') {
    if (ctx.folder?.kindId === source.kindId) return ctx.folder.values;
    return ctx.ancestors?.find((a) => a.kindId === source.kindId)?.values;
  }
  return ctx.folder?.values ?? ctx.project?.values;
}

/** Преобразует значение в число (поддерживает денежные объекты `{ amount }`). */
function toNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  if (value !== null && typeof value === 'object' && 'amount' in value) {
    const amount = (value as { amount?: unknown }).amount;
    return typeof amount === 'number' && Number.isFinite(amount) ? amount : 0;
  }
  return 0;
}

/** Сравнивает два скаляра (числа или строки). */
function compareValues(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Парсит ISO-дату или Date. */
function parseDate(value: unknown): Date | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === 'string' && value.length > 0) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/** Приводит значение к отображаемому тексту (с подстановкой подписей справочников). */
function toDisplayText(value: unknown, optionLabels?: ReadonlyMap<string, string>): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return optionLabels?.get(value) ?? value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => toDisplayText(item, optionLabels))
      .filter(Boolean)
      .join(', ');
  }
  if (typeof value === 'object' && 'amount' in (value as Record<string, unknown>)) {
    return String((value as { amount?: unknown }).amount ?? '');
  }
  return '';
}
