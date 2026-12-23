import type { CustomFieldValues } from '@nodus/contracts';

import { currencyIds, itemsOf, workKindIds } from './dictionaries.js';
import { fieldIds } from './field-ids.js';
import { departmentIds } from './org-ids.js';
import { projectRefs, tid } from './task-item-factory.js';
import { userIds } from './users.js';

/** id варианта справочника марок по коду СТБ (демо-значения комплектов). */
function markIdOf(code: string): string {
  return itemsOf('set-mark').find((item) => item.code === code)!.id;
}

/**
 * Значения кастомных атрибутов демо-задач (#631, #1748).
 * Вынесено из `custom-fields.ts` для соблюдения лимита строк файла (I5).
 */
export const demoTaskCustomFields: Record<string, CustomFieldValues> = {
  // Работы «Изменение» (#630): Изм. и № разрешения выданы при создании.
  [tid(630)]: {
    [fieldIds.changeNumber]: 'Изм. 1',
    [fieldIds.permitNumber]: '15-26',
  },
  [tid(631)]: {
    [fieldIds.changeNumber]: 'Изм. 2',
    [fieldIds.permitNumber]: '16-26',
  },
  [tid(632)]: {
    [fieldIds.changeNumber]: 'Изм. 1',
    [fieldIds.permitNumber]: '17-26',
  },
  [tid(2)]: {
    [fieldIds.invoiceNumber]: '№ 118-2026',
    [fieldIds.handoverDate]: '2026-10-20',
    [fieldIds.customer]: userIds.klevantovich,
    [fieldIds.contractAmount]: { amount: 128500.5, currencyId: currencyIds.byn },
    [fieldIds.workKind]: workKindIds.design,
    [fieldIds.objects]: [itemsOf('object')[0]!.id, itemsOf('object')[1]!.id],
    [fieldIds.overtime]: 240,
    [fieldIds.approved]: true,
    [fieldIds.projectFolder]: '\\\\srv\\proekt\\0359\\КЖ',
    [fieldIds.customerSite]: 'https://galurgiya.by',
    [fieldIds.applicantDepartment]: departmentIds.bim,
    [fieldIds.area]: 1240.75,
    [fieldIds.customerComment]: 'Согласовано при условии замены узлов КЖ-14 и КЖ-18.',
    [fieldIds.customerObservers]: [
      userIds.karpovich,
      userIds.matorin,
      userIds.klimovich,
      userIds.klevantovich,
      userIds.akulich,
    ],
    // 5+ проектов включая 1 архивный (p7) — демонстрация компактных чипов +N и сохранности истории.
    [fieldIds.activeProjects]: [
      '40000000-0000-4000-8000-000000000008',
      '40000000-0000-4000-8000-000000000009',
      '40000000-0000-4000-8000-000000000010',
      '40000000-0000-4000-8000-000000000011',
      '40000000-0000-4000-8000-000000000012',
      '40000000-0000-4000-8000-000000000007',
    ],
    [fieldIds.involvedDepartments]: [departmentIds.bim, departmentIds.project, departmentIds.admin],
    [fieldIds.sourceProject]: projectRefs.p4.id,
    [fieldIds.contractor]: 'd0000000-0000-4000-8000-000000000001',
    [fieldIds.legacyCode]: 'СМ-0359-14',
    [fieldIds.marka]: itemsOf('set-mark')[0]!.id,
  },
  [tid(5)]: {
    [fieldIds.invoiceNumber]: '№ 77',
    [fieldIds.handoverDate]: '2026-10-12',
    [fieldIds.workKind]: workKindIds.approval,
    [fieldIds.overtime]: 45,
    [fieldIds.area]: 86.5,
  },
  [tid(12)]: {
    [fieldIds.invoiceNumber]: '№ 121',
    [fieldIds.objects]: [itemsOf('object')[2]!.id],
    [fieldIds.approved]: true,
  },
  [tid(14)]: {
    [fieldIds.marka]: markIdOf('КЖ'),
    [fieldIds.komplektNumber]: 1,
  },
  [tid(15)]: {
    [fieldIds.marka]: markIdOf('КМ'),
    [fieldIds.komplektNumber]: 2,
  },
  [tid(17)]: {
    [fieldIds.invoiceNumber]: '№ 119-2026',
  },
};
