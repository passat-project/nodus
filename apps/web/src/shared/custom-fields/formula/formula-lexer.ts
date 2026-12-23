import { ui, type FormulaOperator } from '@nodus/contracts';

/** Лексер строки формулы (#632): числа, строки в кавычках, идентификаторы
 *  (функции/ИСТИНА/ЛОЖЬ), операторы, скобки и маркеры плашек. */

export class SyntaxProblem extends Error {}

type LexToken =
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'ident'; value: string }
  | { kind: 'chip'; index: number }
  | { kind: 'op'; value: FormulaOperator }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'semi' }
  | { kind: 'eof' };

const CHIP_START = '\uE000';
const CHIP_END = '\uE001';

/** Типографские операторы из подсказок/копипаста → язык формул. */
const UNICODE_OPERATORS: Record<string, FormulaOperator> = {
  '−': 'sub',
  '×': 'mul',
  '÷': 'div',
  '≠': 'ne',
  '≤': 'le',
  '≥': 'ge',
};

/** Проверяет, есть ли точка с запятой на верхнем уровне скобок (до парной `)`),
 *  игнорируя строковые литералы, плашки и вложенные скобки. */
function hasTopLevelSemicolon(source: string, openParenIndex: number): boolean {
  let depth = 0;
  let inString = false;
  let i = openParenIndex + 1;
  while (i < source.length) {
    const ch = source[i]!;
    if (inString) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          i += 2;
          continue;
        }
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      i += 1;
      continue;
    }
    if (ch === CHIP_START) {
      const end = source.indexOf(CHIP_END, i);
      if (end < 0) return false;
      i = end + 1;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      if (depth === 0) return false;
      depth -= 1;
    } else if (ch === ';' && depth === 0) {
      return true;
    }
    i += 1;
  }
  return false;
}

function lex(source: string): LexToken[] {
  const tokens: LexToken[] = [];
  // Стек скобок: отслеживаем, открыт ли вызов функции и есть ли на его уровне `;`,
  // чтобы в `ROUND(1.5, 2)` и `MAX(1,2)` запятая отделяла аргументы, а в
  // `1,5 + 2,5` и `ОКРУГЛ(1,5; 2)` работала как русская десятичная запятая.
  const parenStack: Array<{ isCall: boolean; hasSemi: boolean }> = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    const unicodeOp = UNICODE_OPERATORS[char];
    if (unicodeOp) {
      tokens.push({ kind: 'op', value: unicodeOp });
      index += 1;
      continue;
    }
    if (char === CHIP_START) {
      const end = source.indexOf(CHIP_END, index);
      if (end < 0) throw new SyntaxProblem(ui.formulas.editor.syntaxError);
      tokens.push({ kind: 'chip', index: Number(source.slice(index + 1, end)) });
      index = end + 1;
      continue;
    }
    if (char === '"') {
      let value = '';
      index += 1;
      let closed = false;
      while (index < source.length) {
        const current = source[index]!;
        if (current === '"') {
          if (source[index + 1] === '"') {
            value += '"';
            index += 2;
            continue;
          }
          index += 1;
          closed = true;
          break;
        }
        value += current;
        index += 1;
      }
      if (!closed) throw new SyntaxProblem(ui.formulas.editor.syntaxHint);
      tokens.push({ kind: 'string', value });
      continue;
    }
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(source[index + 1] ?? ''))) {
      let raw = '';
      let hasDecimal = false;
      let hasExponent = false;
      const top = parenStack.at(-1);
      const commaIsArgSeparator = top?.isCall === true && !top.hasSemi;
      while (index < source.length) {
        const current = source[index]!;
        if (/[0-9]/.test(current)) {
          raw += current;
          index += 1;
          continue;
        }
        if (current === '.') {
          if (hasDecimal || hasExponent) {
            throw new SyntaxProblem(ui.formulas.editor.syntaxError);
          }
          hasDecimal = true;
          raw += current;
          index += 1;
          continue;
        }
        if (current === ',') {
          if (commaIsArgSeparator) break;
          if (hasDecimal || hasExponent) {
            throw new SyntaxProblem(ui.formulas.editor.syntaxError);
          }
          if (!/[0-9]/.test(source[index + 1] ?? '')) break;
          hasDecimal = true;
          raw += current;
          index += 1;
          continue;
        }
        if (current === 'e' || current === 'E') {
          if (hasExponent) break;
          const nextChar = source[index + 1] ?? '';
          const afterNext = source[index + 2] ?? '';
          if (
            /[0-9]/.test(nextChar) ||
            ((nextChar === '+' || nextChar === '-') && /[0-9]/.test(afterNext))
          ) {
            hasExponent = true;
            raw += current;
            index += 1;
            continue;
          }
          break;
        }
        // Знак входит в число только сразу после экспоненты.
        if ((current === '+' || current === '-') && /[eE]/.test(raw.at(-1) ?? '')) {
          raw += current;
          index += 1;
          continue;
        }
        break;
      }
      const normalized = raw.replace(',', '.');
      const value = Number(normalized);
      if (!Number.isFinite(value)) throw new SyntaxProblem(ui.formulas.editor.syntaxError);
      tokens.push({ kind: 'number', value });
      continue;
    }
    if (/[A-Za-zА-Яа-яЁё_]/.test(char)) {
      let word = '';
      while (index < source.length && /[A-Za-zА-Яа-яЁё_0-9]/.test(source[index]!)) {
        word += source[index]!;
        index += 1;
      }
      const upper = word.toUpperCase();
      if (upper === 'ИСТИНА' || upper === 'TRUE') {
        tokens.push({ kind: 'boolean', value: true });
        continue;
      }
      if (upper === 'ЛОЖЬ' || upper === 'FALSE') {
        tokens.push({ kind: 'boolean', value: false });
        continue;
      }
      tokens.push({ kind: 'ident', value: word });
      continue;
    }
    if (char === '(') {
      const isCall = tokens.at(-1)?.kind === 'ident';
      parenStack.push({ isCall, hasSemi: isCall ? hasTopLevelSemicolon(source, index) : false });
      tokens.push({ kind: 'lparen' });
      index += 1;
      continue;
    }
    if (char === ')') {
      parenStack.pop();
      tokens.push({ kind: 'rparen' });
      index += 1;
      continue;
    }
    if (char === ';' || char === ',') {
      tokens.push({ kind: 'semi' });
      index += 1;
      continue;
    }
    const two = source.slice(index, index + 2);
    if (two === '<>') {
      tokens.push({ kind: 'op', value: 'ne' });
      index += 2;
      continue;
    }
    if (two === '<=') {
      tokens.push({ kind: 'op', value: 'le' });
      index += 2;
      continue;
    }
    if (two === '>=') {
      tokens.push({ kind: 'op', value: 'ge' });
      index += 2;
      continue;
    }
    if (two === '!=') {
      tokens.push({ kind: 'op', value: 'ne' });
      index += 2;
      continue;
    }
    const single: Record<string, FormulaOperator> = {
      '+': 'add',
      '-': 'sub',
      '*': 'mul',
      '/': 'div',
      '&': 'concat',
      '=': 'eq',
      '<': 'lt',
      '>': 'gt',
    };
    const op = single[char];
    if (op) {
      tokens.push({ kind: 'op', value: op });
      index += 1;
      continue;
    }
    throw new SyntaxProblem(ui.formulas.editor.syntaxError);
  }
  tokens.push({ kind: 'eof' });
  return tokens;
}

export { lex, CHIP_START, CHIP_END };
export type { LexToken };
