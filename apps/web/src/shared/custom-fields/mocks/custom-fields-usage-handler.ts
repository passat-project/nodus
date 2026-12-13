import { http, HttpResponse } from 'msw';
import type { CustomFieldUsage } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';

import { demoFieldById } from '../../mocks/data/custom-fields.js';
import { demoNodeKinds } from '../../mocks/data/project-nodes.js';
import { demoProjectTypes } from '../../mocks/data/projects.js';
import { demoUserCards } from '../../mocks/data/users.js';
import { mockTypes } from '../../mocks/data/process-types-store.js';
import { workflowsUsingField } from '../../mocks/data/workflows-store.js';
import {
  canManageFields,
  entitiesWithValue,
  error,
  forbidden,
  formsUsingField,
} from './custom-fields-mock-utils.js';

/** Агрегат последствий удаления (Р8, #814): значения всех носителей,
 *  формы, маршруты, привязки, глобальное значение. Вынесено из
 *  `custom-fields-definition-handlers.ts` (I5); карточки сотрудников считает
 *  тот же агрегат (`values.employee`). */
export const usageHandlers = [
  http.get('/api/v1/custom-fields/definitions/:id/usage', ({ params }) => {
    if (!canManageFields()) return forbidden();
    const definition = demoFieldById(String(params.id));
    if (!definition) return error(ErrorCode.NOT_FOUND, 'Field not found', 404);
    // demoCustomFieldDefinitions держит реестр живым для подсчёта.
    const values = entitiesWithValue(definition.id);
    const usage: CustomFieldUsage = {
      values: {
        task: values.task.length,
        letter: values.letter.length,
        counterparty: 0,
        project: values.project.length,
        node: values.node.length,
        employee: demoUserCards.filter((card) => card.customFields[definition.id] !== undefined)
          .length,
        registryRow: 0,
        resourceBooking: 0,
      },
      forms: formsUsingField(definition.id),
      workflows: workflowsUsingField(definition.id),
      bindings: {
        processTypes: definition.bindings.processTypeIds
          .map((id) => mockTypes.find((type) => type.id === id))
          .filter((type): type is NonNullable<typeof type> => type !== undefined)
          .map((type) => ({ id: type.id, name: type.name })),
        projectTypes: definition.bindings.projectTypeIds
          .map((id) => demoProjectTypes.find((type) => type.id === id))
          .filter((type): type is NonNullable<typeof type> => type !== undefined)
          .map((type) => ({ id: type.id, name: type.name })),
        nodeKinds: definition.bindings.nodeKindIds
          .map((id) => demoNodeKinds.find((kind) => kind.id === id))
          .filter((kind): kind is NonNullable<typeof kind> => kind !== undefined)
          .map((kind) => ({ id: kind.id, name: kind.name })),
        registries: [],
        resourceTypes: [],
        employeeCard: definition.bindings.employeeCard,
      },
      companyValue: definition.isCompany && definition.companyValue !== null,
    };
    return HttpResponse.json(usage);
  }),
];
