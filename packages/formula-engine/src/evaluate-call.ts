import { FORMULA_FUNCTION_BY_ID, type FormulaNode } from '@nodus/contracts';

import {
  asBoolean,
  asDate,
  asNumber,
  asText,
  fail,
  formatByPattern,
  roundDownAway,
  roundHalfAway,
  roundUpAway,
} from './runtime.js';
import type { FormulaResolver, FormulaValue } from './types.js';

/** Функции каталога V1 (#632): ленивое ЕСЛИ, логика, числа, текст, даты. */

/** Максимальная длина шаблона даты `ТЕКСТ` (защита от злоупотреблений, #1616). */
const MAX_DATE_PATTERN_LENGTH = 64;
/** Допустимый шаблон даты для `ТЕКСТ`: токены дня/месяца/года (рус. и лат.) и разделители. */
const DATE_TOKEN_RE = /ГГГГ|YYYY|ГГ|YY|ММ|MM|ДД|DD/g;
const DATE_SEPARATORS_RE = /^[.\-/ ,:]*$/;

/** Линейная O(n) проверка без backtracking: шаблон содержит ≥1 токен даты и только разделители. */
function isDatePattern(pattern: string): boolean {
  if (!pattern || pattern.length > MAX_DATE_PATTERN_LENGTH) return false;
  const rest = pattern.replace(DATE_TOKEN_RE, '');
  return rest.length < pattern.length && DATE_SEPARATORS_RE.test(rest);
}

/** Форматирует UTC-дату по шаблону Excel (`ДД.ММ.ГГГГ`, `DD.MM.YYYY`, `ГГГГ-ММ-ДД` и т.п.). */
function formatDateByPattern(date: Date, pattern: string): string {
  const yyyy = String(date.getUTCFullYear()).padStart(4, '0');
  const yy = yyyy.slice(-2);
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return pattern.replace(DATE_TOKEN_RE, (token) => {
    switch (token) {
      case 'ГГГГ':
      case 'YYYY':
        return yyyy;
      case 'ГГ':
      case 'YY':
        return yy;
      case 'ММ':
      case 'MM':
        return mm;
      case 'ДД':
      case 'DD':
        return dd;
      default:
        return token;
    }
  });
}

export function evaluateCall(
  node: Extract<FormulaNode, { kind: 'call' }>,
  resolver: FormulaResolver,
  evaluateNode: (node: FormulaNode, resolver: FormulaResolver) => FormulaValue,
): FormulaValue {
  if (!FORMULA_FUNCTION_BY_ID.has(node.fn)) fail('eval_failed', `unknown function ${node.fn}`);
  const args = node.args;
  switch (node.fn) {
    case 'if': {
      const condition = asBoolean(args[0] ? evaluateNode(args[0], resolver) : null);
      const branch = condition ? args[1] : args[2];
      return branch ? evaluateNode(branch, resolver) : null;
    }
    // И/ИЛИ — ленивые: правая часть не вычисляется, если исход уже определён
    // левой. Иначе идиома-гард `И(x<>0; y/x>1)` падает делением на ноль.
    case 'and': {
      for (const arg of args) {
        if (!asBoolean(evaluateNode(arg, resolver))) return false;
      }
      return true;
    }
    case 'or': {
      for (const arg of args) {
        if (asBoolean(evaluateNode(arg, resolver))) return true;
      }
      return false;
    }
    case 'not':
      if (args.length !== 1) fail('type_mismatch', 'НЕ expects one argument');
      return !asBoolean(evaluateNode(args[0]!, resolver));
    case 'contains': {
      // `СОДЕРЖИТ` (#1808 Р1): вхождение в список (`roles` / `multiple`-атрибут) или подстрока.
      const container = args[0] ? evaluateNode(args[0], resolver) : null;
      const needle = args[1] ? evaluateNode(args[1], resolver) : null;
      if (container === null || needle === null) return false;
      const target = asText(needle).toLowerCase();
      if (Array.isArray(container)) {
        return container.some((item) => String(item).toLowerCase() === target);
      }
      if (typeof container === 'string') {
        return target.length > 0 && container.toLowerCase().includes(target);
      }
      return fail('type_mismatch', 'СОДЕРЖИТ expects a list or string');
    }
    case 'len': {
      const value = args[0] ? evaluateNode(args[0], resolver) : null;
      return value === null ? 0 : asText(value).length;
    }
    case 'round':
    case 'roundup':
    case 'rounddown': {
      const value = args[0] ? evaluateNode(args[0], resolver) : null;
      if (value === null) return null;
      const digits = args[1] ? asNumber(evaluateNode(args[1], resolver)) : 0;
      const number = asNumber(value);
      if (node.fn === 'round') return roundHalfAway(number, digits);
      if (node.fn === 'roundup') return roundUpAway(number, digits);
      return roundDownAway(number, digits);
    }
    case 'abs': {
      const value = args[0] ? evaluateNode(args[0], resolver) : null;
      return value === null ? null : Math.abs(asNumber(value));
    }
    case 'left':
    case 'right': {
      const value = args[0] ? evaluateNode(args[0], resolver) : null;
      if (value === null) return null;
      const text = asText(value);
      const count = args[1] ? asNumber(evaluateNode(args[1], resolver)) : 1;
      const size = Math.max(0, Math.trunc(count));
      return node.fn === 'left' ? text.slice(0, size) : text.slice(Math.max(0, text.length - size));
    }
    case 'text': {
      const value = args[0] ? evaluateNode(args[0], resolver) : null;
      if (value === null) return null;
      const pattern = args[1] ? asText(evaluateNode(args[1], resolver)) : '';
      if (/^[0#]+(\.[0#]+)?$/.test(pattern)) {
        return formatByPattern(asNumber(value), pattern);
      }
      // Форматирование дат по шаблону Excel (ДД.ММ.ГГГГ, DD.MM.YYYY, ГГГГ-ММ-ДД и т.п., #1616).
      if (isDatePattern(pattern)) {
        return formatDateByPattern(asDate(value), pattern);
      }
      return fail(
        'type_mismatch',
        'ТЕКСТ expects a numeric (00, 0.00) or date (ДД.ММ.ГГГГ) format',
      );
    }
    case 'year':
    case 'month':
    case 'day': {
      const value = args[0] ? evaluateNode(args[0], resolver) : null;
      if (value === null) return null;
      const date = asDate(value);
      if (node.fn === 'year') return date.getUTCFullYear();
      if (node.fn === 'month') return date.getUTCMonth() + 1;
      return date.getUTCDate();
    }
    case 'datedif': {
      const startValue = args[0] ? evaluateNode(args[0], resolver) : null;
      const endValue = args[1] ? evaluateNode(args[1], resolver) : null;
      if (startValue === null || endValue === null) return null;
      const start = asDate(startValue);
      const end = asDate(endValue);
      const unit = args[2] ? asText(evaluateNode(args[2], resolver)).toLowerCase() : 'days';
      switch (unit) {
        case 'days':
        case 'дни':
          return Math.floor((end.getTime() - start.getTime()) / 86_400_000);
        case 'months':
        case 'месяцы': {
          const months =
            (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
            (end.getUTCMonth() - start.getUTCMonth()) -
            (end.getUTCDate() < start.getUTCDate() ? 1 : 0);
          return months;
        }
        case 'years':
        case 'годы': {
          const months =
            (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
            (end.getUTCMonth() - start.getUTCMonth()) -
            (end.getUTCDate() < start.getUTCDate() ? 1 : 0);
          return Math.trunc(months / 12);
        }
        default:
          return fail('type_mismatch', 'РАЗНДАТ expects days, months or years');
      }
    }
    case 'is_day_off': {
      // Проверка выходного дня с учётом производственного календаря компании (#2061).
      const value = args[0] ? evaluateNode(args[0], resolver) : null;
      if (value === null) return null;
      const date = asDate(value);
      const iso = `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(
        date.getUTCMonth() + 1,
      ).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
      if (resolver.isDayOff) return resolver.isDayOff(iso);
      const dow = date.getUTCDay();
      return dow === 0 || dow === 6;
    }
  }
}
