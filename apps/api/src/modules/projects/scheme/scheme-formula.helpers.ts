import type { FormulaNode } from '@nodus/contracts';

/** Контекст значений для лёгкого вычисления формулы названия/описания карточки схемы (#38). */
export interface SchemeFormulaContext {
  /** Имя самой карточки (фолбэк при пустом результате). */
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
}

/**
 * Вычисляет AST-формулу названия или описания задачи схемы проекта (#38 п.2, п.16).
 * Работает как для реального создания задач, так и для превью стартовых работ до создания проекта.
 */
export function evalSchemeTextFormula(
  node: FormulaNode | null | undefined,
  ctx: SchemeFormulaContext,
): string {
  if (!node) return ctx.cardName;
  const raw = evalNode(node as unknown as Record<string, unknown>, ctx, 0);
  const text = toDisplayText(raw, ctx.optionLabels).trim();
  return text.length > 0 ? text.slice(0, 200) : ctx.cardName;
}

function evalNode(
  node: Record<string, unknown> | null | undefined,
  ctx: SchemeFormulaContext,
  depth: number,
): unknown {
  if (!node || depth > 24) return '';
  switch (node.kind) {
    case 'literal':
      return node.value ?? '';
    case 'binary': {
      const left = evalNode(node.left as Record<string, unknown>, ctx, depth + 1);
      const right = evalNode(node.right as Record<string, unknown>, ctx, depth + 1);
      if (node.op === 'concat') {
        return `${toDisplayText(left, ctx.optionLabels)}${toDisplayText(right, ctx.optionLabels)}`;
      }
      if (node.op === 'add') return Number(left ?? 0) + Number(right ?? 0);
      if (node.op === 'sub') return Number(left ?? 0) - Number(right ?? 0);
      if (node.op === 'mul') return Number(left ?? 0) * Number(right ?? 0);
      if (node.op === 'div') return Number(right) === 0 ? 0 : Number(left ?? 0) / Number(right);
      if (node.op === 'eq') return left === right;
      if (node.op === 'ne') return left !== right;
      return '';
    }
    case 'ref':
      return evalRef(node, ctx);
    case 'system':
      return evalSystem(node, ctx);
    case 'call': {
      const fn = String(node.fn ?? '').toLowerCase();
      const args = Array.isArray(node.args)
        ? node.args.map((a) => evalNode(a as Record<string, unknown>, ctx, depth + 1))
        : [];
      if (fn === 'concat') {
        return args.map((v) => toDisplayText(v, ctx.optionLabels)).join('');
      }
      if (fn === 'join') {
        const sep = toDisplayText(args[0] ?? ' ', ctx.optionLabels);
        return args
          .slice(1)
          .map((v) => toDisplayText(v, ctx.optionLabels).trim())
          .filter(Boolean)
          .join(sep);
      }
      if (fn === 'coalesce') {
        return args.find((v) => v !== null && v !== undefined && String(v).trim() !== '') ?? '';
      }
      if (fn === 'upper') return toDisplayText(args[0], ctx.optionLabels).toUpperCase();
      if (fn === 'lower') return toDisplayText(args[0], ctx.optionLabels).toLowerCase();
      if (fn === 'if') return args[0] ? (args[1] ?? '') : (args[2] ?? '');
      return args.map((v) => toDisplayText(v, ctx.optionLabels)).join('');
    }
    default:
      return '';
  }
}

function evalRef(node: Record<string, unknown>, ctx: SchemeFormulaContext): unknown {
  const source = node.source as Record<string, unknown> | undefined;
  const fieldNum = typeof node.field === 'number' ? node.field : null;
  const fieldId = fieldNum !== null ? ctx.fieldIdByNumber?.get(fieldNum) : undefined;
  if (!fieldId) return '';
  const values = resolveSourceValues(source, ctx);
  return values?.[fieldId] ?? '';
}

function evalSystem(node: Record<string, unknown>, ctx: SchemeFormulaContext): unknown {
  const source = node.source as Record<string, unknown> | undefined;
  const field = String(node.field ?? '');
  if (field === 'name' || field === 'title') {
    const kind = source?.kind;
    if (kind === 'project') return ctx.project?.name ?? '';
    if (kind === 'folder_nearest' && typeof source?.kindId === 'string') {
      if (ctx.folder?.kindId === source.kindId) return ctx.folder.name;
      return ctx.ancestors?.find((a) => a.kindId === source.kindId)?.name ?? '';
    }
    return ctx.folder?.name ?? ctx.project?.name ?? '';
  }
  return '';
}

function resolveSourceValues(
  source: Record<string, unknown> | undefined,
  ctx: SchemeFormulaContext,
): Readonly<Record<string, unknown>> | undefined {
  const kind = source?.kind;
  if (kind === 'project') return ctx.project?.values;
  if (kind === 'folder_nearest' && typeof source?.kindId === 'string') {
    if (ctx.folder?.kindId === source.kindId) return ctx.folder.values;
    return ctx.ancestors?.find((a) => a.kindId === source.kindId)?.values;
  }
  return ctx.folder?.values ?? ctx.project?.values;
}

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
