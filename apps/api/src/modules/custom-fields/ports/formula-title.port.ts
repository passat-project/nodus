import type { InjectionToken } from '@nestjs/common';
import type { FormulaHostKind, FormulaNode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { FormulaRecordData } from './record-values.port.js';

/**
 * Порт серверного вычисления названия записи по формуле при создании (#437):
 * используется, когда у формы создания типа включено `hideTitle: true`.
 * Считается внутри транзакции создания уже после сохранения полей и выдачи
 * системного/кастомных номеров; ссылки на сотрудников, отделы, проекты и др.
 * подставляются человеческими именами с проверкой видимости актёру.
 */
export const FORMULA_TITLE_EVALUATOR: InjectionToken = 'FORMULA_TITLE_EVALUATOR';

export interface FormulaTitleArgs {
  ast: FormulaNode;
  hostKind: FormulaHostKind;
  hostData: FormulaRecordData;
  actor: ProjectActor;
}

export interface FormulaTitleEvaluator {
  /** Вычислить готовый текст названия (≤ 200 символов) или `null` при ошибке/пустоте. */
  evaluateTitle(args: FormulaTitleArgs, tx?: TransactionClient): Promise<string | null>;
}
