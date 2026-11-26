import { http, HttpResponse } from 'msw';
import type { CustomFieldUsage, UpdateCustomFieldBody } from '@nodus/contracts';
import {
  checkDefinitionShape,
  customFieldCompanyValueBodySchema,
  customFieldValueSchemaOf,
  ErrorCode,
  isCompatibleTypeChange,
  updateCustomFieldBodySchema,
  isFieldFormSlot,
} from '@nodus/contracts';

import { counterUpdateResponse } from './numbering-responses.js';

import { demoCustomFieldDefinitions, demoFieldById } from '../../mocks/data/custom-fields.js';
import { demoUserCards } from '../../mocks/data/users.js';
import { demoNodeKinds } from '../../mocks/data/project-nodes.js';
import { demoProjectTypes } from '../../mocks/data/projects.js';
import { mockTypes } from '../../mocks/data/process-types-store.js';
import { workflowsUsingField } from '../../mocks/data/workflows-store.js';
import {
  applyBindingsChange,
  removeCreationFormSlot,
  removeFormSlot,
  removeUnboundSlot,
} from './custom-fields-form-slots.js';
import {
  bindingTargetState,
  canManageFields,
  definitionValueIssue,
  dto,
  employeeKindIssue,
  entitiesWithValue,
  error,
  forbidden,
  formsUsingField,
  nameTaken,
  settingsIssue,
  validateBindingTargets,
} from './custom-fields-mock-utils.js';

/** Хендлеры одного атрибута реестра (#631): точечные привязки
 *  (идемпотентны, снятие всегда разрешено), значение глобальной
 *  переменной, правка (белый список смены типа, имя уникально), агрегат
 *  последствий usage и удаление (всегда разрешено, значения и формы
 *  чистятся). Общий каркас — custom-fields-handlers.ts; утилиты —
 *  custom-fields-mock-utils.ts. */
export const definitionHandlers = [
  // Точечная привязка к месту (#631, Р3) — идемпотентна и всегда разрешена
  // (запрет снят: unbind мягче delete, В4/О3). Путь с bindings раньше
  // `:id`-маршрутов, gotcha msw-query.
  http.put('/api/v1/custom-fields/definitions/:id/bindings/:kind/:targetId', ({ params }) => {
    if (!canManageFields()) return forbidden();
    const definition = demoFieldById(String(params.id));
    if (!definition) return error(ErrorCode.NOT_FOUND, 'Field not found', 404);
    const kind = String(params.kind);
    const targetId = String(params.targetId);
    // Порядок проверок как у сервера (#646): вид цели (400) → глобальная
    // переменная (422) → существование/архив цели (404/422).
    if (!['process-type', 'project-type', 'node-kind'].includes(kind)) {
      return error(ErrorCode.VALIDATION_FAILED, 'Unknown binding kind', 400);
    }
    if (definition.isCompany) {
      return error(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Company variable has no bindings',
        422,
        {
          targetKind: kind,
          targetId,
        },
      );
    }
    // Атрибут сотрудника (#814): привязок нет — точечный API тоже отказывает.
    if (definition.isEmployee) {
      return error(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Employee attribute has no bindings',
        422,
        { reason: 'employee' },
      );
    }
    const state = bindingTargetState(kind, targetId);
    if (state === 'missing') {
      // Сервер не раскрывает чужие справочники: неизвестная цель — 404.
      return error(ErrorCode.NOT_FOUND, 'Binding target not found', 404, {
        targetKind: kind,
        targetId,
      });
    }
    if (state === 'archived') {
      return error(ErrorCode.CUSTOM_FIELD_BINDING_INVALID, 'Target is archived', 422, {
        targetKind: kind,
        targetId,
      });
    }
    const list =
      kind === 'process-type'
        ? definition.bindings.processTypeIds
        : kind === 'project-type'
          ? definition.bindings.projectTypeIds
          : definition.bindings.nodeKindIds;
    if (!list.includes(targetId)) list.push(targetId);
    definition.updatedAt = new Date().toISOString();
    return HttpResponse.json(dto(definition));
  }),

  http.delete('/api/v1/custom-fields/definitions/:id/bindings/:kind/:targetId', ({ params }) => {
    if (!canManageFields()) return forbidden();
    const definition = demoFieldById(String(params.id));
    if (!definition) return error(ErrorCode.NOT_FOUND, 'Field not found', 404);
    const kind = String(params.kind);
    const targetId = String(params.targetId);
    if (!['process-type', 'project-type', 'node-kind'].includes(kind)) {
      return error(ErrorCode.VALIDATION_FAILED, 'Unknown binding kind', 400);
    }
    if (definition.isCompany) {
      return error(ErrorCode.CUSTOM_FIELD_BINDING_INVALID, 'Company variable has no bindings', 422);
    }
    if (definition.isEmployee) {
      return error(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Employee attribute has no bindings',
        422,
        {
          reason: 'employee',
        },
      );
    }
    if (kind === 'process-type') {
      definition.bindings.processTypeIds = definition.bindings.processTypeIds.filter(
        (id) => id !== targetId,
      );
      // Снятие привязки к типу снимает слот из формы создания маршрута
      // (#646): иначе required-слот нельзя заполнить (not_in_type).
      removeUnboundSlot(kind, targetId, definition.id, definition.bindings.processTypeIds);
    } else if (kind === 'project-type') {
      definition.bindings.projectTypeIds = definition.bindings.projectTypeIds.filter(
        (id) => id !== targetId,
      );
    } else {
      definition.bindings.nodeKindIds = definition.bindings.nodeKindIds.filter(
        (id) => id !== targetId,
      );
    }
    removeFormSlot(kind, targetId, definition.id);
    definition.updatedAt = new Date().toISOString();
    return HttpResponse.json(dto(definition));
  }),

  // Значение глобальной переменной (Р7): одно на компанию, грамматика типа.
  http.put('/api/v1/custom-fields/definitions/:id/company-value', async ({ params, request }) => {
    if (!canManageFields()) return forbidden();
    const definition = demoFieldById(String(params.id));
    if (!definition) return error(ErrorCode.NOT_FOUND, 'Field not found', 404);
    if (!definition.isCompany) {
      return error(ErrorCode.CUSTOM_FIELD_VALUE_INVALID, 'Not a company variable', 422);
    }
    const parsed = customFieldCompanyValueBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return error(ErrorCode.VALIDATION_FAILED, 'Invalid body', 400, parsed.error.issues);
    }
    if (
      parsed.data.value !== null &&
      !customFieldValueSchemaOf(definition).safeParse(parsed.data.value).success
    ) {
      return error(ErrorCode.CUSTOM_FIELD_VALUE_INVALID, 'Value does not match field type', 422);
    }
    // Ссылки — как сервер без актёра (#646): записи не принимаются, остальные
    // цели проверяются по демо-справочникам.
    if (parsed.data.value !== null) {
      const rejected = definitionValueIssue(definition, parsed.data.value);
      if (rejected) return rejected;
    }
    definition.companyValue = parsed.data.value;
    definition.updatedAt = new Date().toISOString();
    return HttpResponse.json(dto(definition));
  }),

  http.patch('/api/v1/custom-fields/definitions/:id', async ({ params, request }) => {
    if (!canManageFields()) return forbidden();
    const definition = demoFieldById(String(params.id));
    if (!definition) return error(ErrorCode.NOT_FOUND, 'Field not found', 404);
    const parsed = updateCustomFieldBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return error(ErrorCode.VALIDATION_FAILED, 'Invalid body', 400, parsed.error.issues);
    }
    const body: UpdateCustomFieldBody = parsed.data;
    // Атрибут сотрудника (#814): механики записей недоступны и на PATCH.
    if (definition.isEmployee) {
      const employeeIssue = employeeKindIssue({
        type: body.type ?? definition.type,
        defaultValue: body.defaultValue,
        reportIndexed: body.reportIndexed,
        bindings: body.bindings,
        bindingFormulas: body.bindingFormulas,
        numbering: body.numbering,
        numberingOnCreate: body.numberingOnCreate,
      });
      if (employeeIssue) return employeeIssue;
    }
    if (body.type && !isCompatibleTypeChange(definition.type, body.type)) {
      return error(
        ErrorCode.CUSTOM_FIELD_TYPE_CHANGE_INCOMPATIBLE,
        'Type change is incompatible',
        409,
        {
          from: definition.type,
          to: body.type,
        },
      );
    }
    if (body.name) {
      const existing = nameTaken(body.name, definition.id);
      if (existing) {
        return error(ErrorCode.CUSTOM_FIELD_NAME_TAKEN, 'Name is taken', 409, {
          suggestion: { definitionId: existing.id, name: existing.name },
        });
      }
    }
    // Всё валидируем ДО мутации: отказ не должен оставлять частичных правок
    // (сервер делает это в транзакции).
    const nextType = body.type ?? definition.type;
    const nextSettings = { ...definition.settings, ...(body.settings ?? {}) };
    const nextDefault =
      body.defaultValue !== undefined ? body.defaultValue : definition.defaultValue;
    const shape = checkDefinitionShape(nextType, nextSettings, nextDefault);
    if (shape.length > 0) {
      return error(ErrorCode.VALIDATION_FAILED, 'Invalid custom field shape', 400, {
        issues: shape,
      });
    }
    // Справочник/валюта настроек (#646): сервер проверяет их и на PATCH, а не
    // только при создании.
    const settingsRejected = settingsIssue(nextType, nextSettings);
    if (settingsRejected) return settingsRejected;
    if (
      nextDefault?.kind === 'static' &&
      !customFieldValueSchemaOf({ type: nextType, settings: nextSettings }).safeParse(
        nextDefault.value,
      ).success
    ) {
      return error(ErrorCode.CUSTOM_FIELD_VALUE_INVALID, 'Default value is invalid', 422);
    }
    // Ссылочная часть умолчания (#646): грамматики мало — сервер проверяет
    // существование/активность цели, а записи без актёра не принимает.
    if (nextDefault?.kind === 'static') {
      const rejected = definitionValueIssue(
        { id: definition.id, type: nextType, settings: nextSettings },
        nextDefault.value,
      );
      if (rejected) return rejected;
    }
    if (body.bindings !== undefined) {
      if (definition.isCompany) {
        return error(
          ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
          'Company variable has no bindings',
          422,
          { reason: 'company' },
        );
      }
      const invalidTargets = validateBindingTargets(definition, body.bindings);
      if (invalidTargets) return invalidTargets;
    }

    if (definition.type === 'counter') {
      // Счётчик (#630): заморозка после выдач и совместимость — как сервер.
      const counterError = counterUpdateResponse(definition, body);
      if (counterError) return counterError;
    }
    if (body.name !== undefined) definition.name = body.name;
    if (body.hint !== undefined) definition.hint = body.hint;
    if (body.type !== undefined) definition.type = body.type;
    if (body.reportIndexed !== undefined) definition.reportIndexed = body.reportIndexed;
    if (body.defaultValue !== undefined) definition.defaultValue = body.defaultValue;
    if (body.settings !== undefined) definition.settings = nextSettings;
    if (body.bindingFormulas !== undefined) definition.bindingFormulas = body.bindingFormulas;
    if (body.bindings !== undefined) {
      applyBindingsChange(definition, definition.bindings, body.bindings);
      definition.bindings = body.bindings;
    }
    definition.updatedAt = new Date().toISOString();
    return HttpResponse.json(dto(definition));
  }),

  // Агрегат последствий удаления (Р8): окно показывает, что сотрётся.
  http.get('/api/v1/custom-fields/definitions/:id/usage', ({ params }) => {
    if (!canManageFields()) return forbidden();
    const definition = demoFieldById(String(params.id));
    if (!definition) return error(ErrorCode.NOT_FOUND, 'Field not found', 404);
    const values = entitiesWithValue(definition.id);
    const usage: CustomFieldUsage = {
      values: {
        task: values.task.length,
        letter: values.letter.length,
        // Значения контрагентов мок-мир не заводит (пути записи — Н2 CRM),
        // но контракт usage требует честный счётчик (#646).
        counterparty: 0,
        project: values.project.length,
        node: values.node.length,
        employee: demoUserCards.filter((card) => card.customFields[definition.id] !== undefined)
          .length,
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
      },
      companyValue: definition.isCompany && definition.companyValue !== null,
    };
    return HttpResponse.json(usage);
  }),

  // Удаление всегда разрешено (Р8): значения всех носителей стираются,
  // формы видов теряют слот, маршруты продолжают работать (толерантность).
  http.delete('/api/v1/custom-fields/definitions/:id', ({ params }) => {
    if (!canManageFields()) return forbidden();
    const definition = demoFieldById(String(params.id));
    if (!definition) return error(ErrorCode.NOT_FOUND, 'Field not found', 404);
    const values = entitiesWithValue(definition.id);
    for (const task of values.task) {
      const next = { ...task.customFields };
      delete next[definition.id];
      task.customFields = next;
    }
    for (const letter of values.letter) {
      const next = { ...letter.customFields };
      delete next[definition.id];
      letter.customFields = next;
    }
    for (const project of values.project) {
      const next = { ...project.customFields };
      delete next[definition.id];
      project.customFields = next;
    }
    for (const node of values.node) {
      const next = { ...node.customFields };
      delete next[definition.id];
      node.customFields = next;
    }
    // Карточки сотрудников (#814): значение удалённого атрибута не остаётся
    // осиротевшим ключом (сервер чистит тем же событием, пачками).
    for (const card of demoUserCards) {
      if (card.customFields[definition.id] === undefined) continue;
      const next = { ...card.customFields };
      delete next[definition.id];
      card.customFields = next;
    }
    for (const kind of demoNodeKinds) {
      kind.form = {
        ...kind.form,
        fields: kind.form.fields.filter(
          (slot) => !isFieldFormSlot(slot) || slot.fieldId !== definition.id,
        ),
      };
    }
    for (const type of demoProjectTypes) {
      if (!type.form) continue;
      type.form = {
        ...type.form,
        fields: type.form.fields.filter(
          (slot) => !isFieldFormSlot(slot) || slot.fieldId !== definition.id,
        ),
      };
    }
    // Формы создания маршрутов (#646): required-слот удалённого атрибута
    // блокировал бы создание записи типа.
    removeCreationFormSlot(definition.id);
    demoCustomFieldDefinitions.splice(demoCustomFieldDefinitions.indexOf(definition), 1);
    return new HttpResponse(null, { status: 204 });
  }),
];
