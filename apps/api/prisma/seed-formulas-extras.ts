import type { FormulaNode } from '@nodus/contracts';
import type { FormulaFieldMeta } from '@nodus/formula-engine';

import type { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { assertFormula, DEMO } from './seed-formulas-support.js';

/** Демо ошибки ячейки (критерий 4 #632): своя формула `=1/0` у одного комплекта. */
export async function seedZeroDivisionDemo(
  prisma: PrismaClient,
  meta: Map<number, FormulaFieldMeta>,
  coefficientFieldId: string,
  adminId: string,
): Promise<void> {
  const zeroDivision: FormulaNode = {
    kind: 'op',
    op: 'div',
    args: [
      { kind: 'literal', value: 1 },
      { kind: 'literal', value: 0 },
    ],
  };
  assertFormula(zeroDivision, meta, 'number', false);
  await prisma.formulaCell.upsert({
    where: {
      hostKind_hostId_fieldId: {
        hostKind: 'task',
        hostId: DEMO.tasks.komplektB.id,
        fieldId: coefficientFieldId,
      },
    },
    update: {
      ast: zeroDivision as unknown as Prisma.InputJsonValue,
      error: { code: 'division_by_zero', message: 'Деление на ноль' },
    },
    create: {
      hostKind: 'task',
      hostId: DEMO.tasks.komplektB.id,
      fieldId: coefficientFieldId,
      ast: zeroDivision as unknown as Prisma.InputJsonValue,
      error: { code: 'division_by_zero', message: 'Деление на ноль' },
      createdById: adminId,
    },
  });
}
