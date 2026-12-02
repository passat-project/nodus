import { customFieldKey, OUTGOING_FIELD_IDS } from '@nodus/contracts';

import { commentWindow } from './catalog-forms.js';
import { LETTER_CATALOG_REVISION } from './catalog-revisions.js';
import {
  ANNULLED,
  CANCELLED,
  DRAFT,
  ON_APPROVAL,
  ON_REGISTRATION,
  ON_SIGNATURE,
  READY_TO_SEND,
  SENDING,
  SENT,
  catalogAdmin,
  confirmActorWindow,
  deliveryMailWindow,
  deliveryOtherWindow,
  fieldsWindow,
  notifyRoles,
  pressParticipant,
  registerPermission,
  requireFields,
  requireRecords,
  role,
} from './system-catalog-letters-shared.js';
import type { CatalogWorkflow } from './system-catalog.js';

/** Ключи системных атрибутов исходящего письма (`cf.<uuid>`, #464). */
const APPROVERS_KEY = customFieldKey(OUTGOING_FIELD_IDS.approvers);
const SIGNERS_KEY = customFieldKey(OUTGOING_FIELD_IDS.signers);

/**
 * Посев маршрута исходящего письма (#464, ADR-0027 «Дополнение (16.11)»,
 * `core-recipes.md` «Исходящее письмо»):
 * «Черновик» → («На согласовании») → «На подписи» → «На регистрации» →
 * «Готово к отправке» → «Отправляется» → «Отправлено»; «Отменено» / «Аннулировано».
 *
 * Согласование (кворум `all`) и подпись (кворум `any` — достаточно одного)
 * собраны на общем механизме «Кнопку жмут несколько» (#434), номер «Исх»
 * выдаётся в самом конце после подписи шагом `assign_number`. Всё — обычная
 * настройка маршрута, которую владелец может изменить в «Процессах».
 */
export const OUTGOING_WORKFLOW: CatalogWorkflow = {
  code: 'letter.outgoing',
  name: 'Исходящее письмо',
  kind: 'letter',
  revision: LETTER_CATALOG_REVISION,
  stages: [
    DRAFT,
    ON_APPROVAL,
    ON_SIGNATURE,
    ON_REGISTRATION,
    READY_TO_SEND,
    SENDING,
    SENT,
    CANCELLED,
    ANNULLED,
  ],
  transitions: [
    {
      code: 'to_signature',
      name: 'На подпись',
      from: 'draft',
      to: 'on_signature',
      display: 'primary',
      rules: {
        conditions: [role('author')],
        validators: [
          requireRecords('У письма указан проект', { kind: 'project' }),
          requireFields(SIGNERS_KEY),
        ],
      },
      // Уведомление подписантам уходит при старте раунда `sign` (`LETTER_PRESS_STARTED`).
      form: fieldsWindow('project', SIGNERS_KEY),
    },
    {
      code: 'to_approval',
      name: 'На согласование',
      from: 'draft',
      to: 'on_approval',
      display: 'button',
      rules: {
        conditions: [role('author')],
        validators: [
          requireRecords('У письма указан проект', { kind: 'project' }),
          requireFields(APPROVERS_KEY, SIGNERS_KEY),
        ],
      },
      // Уведомление согласующим уходит при старте раунда `approve` (`LETTER_PRESS_STARTED`).
      form: fieldsWindow('project', APPROVERS_KEY, SIGNERS_KEY),
    },
    {
      code: 'cancel',
      name: 'Отменить',
      from: 'draft',
      to: 'cancelled',
      display: 'button',
      intent: 'service',
      rules: { conditions: [role('author')] },
      form: commentWindow('Причина отмены', true),
    },
    {
      code: 'approve',
      name: 'Согласовать',
      from: 'on_approval',
      to: 'on_signature',
      display: 'primary',
      rules: { conditions: [pressParticipant] },
      press: {
        sources: [{ kind: 'field', field: APPROVERS_KEY }],
        quorum: { kind: 'all' },
        order: 'parallel',
        excludeAuthor: false,
      },
      // Уведомление подписантам уходит при старте раунда `sign` (`LETTER_PRESS_STARTED`).
      form: commentWindow('Комментарий', false),
    },
    {
      code: 'return_from_approval',
      name: 'Вернуть автору',
      from: 'on_approval',
      to: 'draft',
      display: 'button',
      intent: 'service',
      rules: { conditions: [pressParticipant] },
      steps: [notifyRoles(['author'], 'Письмо вернули на доработку')],
      form: commentWindow('Причина возврата', true),
    },
    {
      code: 'recall_from_approval',
      name: 'Отозвать',
      from: 'on_approval',
      to: 'draft',
      display: 'button',
      intent: 'service',
      rules: { conditions: [role('author')] },
    },
    {
      code: 'sign',
      name: 'Подписать',
      from: 'on_signature',
      to: 'on_registration',
      display: 'primary',
      rules: { conditions: [pressParticipant] },
      press: {
        sources: [{ kind: 'field', field: SIGNERS_KEY }],
        quorum: { kind: 'any' },
        order: 'parallel',
        excludeAuthor: false,
      },
      form: confirmActorWindow(),
    },
    {
      code: 'signed_on_paper',
      name: 'Подписано на бумаге',
      from: 'on_signature',
      to: 'on_registration',
      display: 'button',
      intent: 'service',
      rules: { conditions: [registerPermission] },
      form: confirmActorWindow(),
    },
    {
      code: 'return_from_signature',
      name: 'Вернуть автору',
      from: 'on_signature',
      to: 'draft',
      display: 'button',
      intent: 'service',
      rules: { conditions: [pressParticipant] },
      steps: [notifyRoles(['author'], 'Письмо вернули на доработку')],
      form: commentWindow('Причина возврата', true),
    },
    {
      code: 'recall_from_signature',
      name: 'Отозвать',
      from: 'on_signature',
      to: 'draft',
      display: 'button',
      intent: 'service',
      rules: { conditions: [role('author')] },
    },
    {
      code: 'register_outgoing',
      name: 'Зарегистрировать',
      from: 'on_registration',
      to: 'ready_to_send',
      display: 'primary',
      rules: { conditions: [registerPermission] },
      steps: [{ kind: 'assign_number' }],
    },
    {
      code: 'return_from_registration',
      name: 'Вернуть автору',
      from: 'on_registration',
      to: 'draft',
      display: 'button',
      intent: 'service',
      rules: { conditions: [registerPermission] },
      steps: [notifyRoles(['author'], 'Письмо вернули на доработку')],
      form: commentWindow('Причина возврата', true),
    },
    {
      code: 'send_mail',
      name: 'Отправить по почте',
      from: 'ready_to_send',
      to: 'sending',
      display: 'primary',
      rules: { conditions: [registerPermission] },
      form: deliveryMailWindow(),
    },
    {
      code: 'send_other',
      name: 'Отправлено иначе',
      from: 'ready_to_send',
      to: 'sent',
      display: 'button',
      rules: { conditions: [registerPermission] },
      form: deliveryOtherWindow(),
    },
    {
      code: 'annul',
      name: 'Аннулировать',
      from: 'ready_to_send',
      to: 'annulled',
      display: 'menu',
      intent: 'service',
      rules: { conditions: [registerPermission] },
      form: commentWindow('Причина аннулирования', true),
    },
    {
      code: 'confirm_sent',
      name: 'Отправлено',
      from: 'sending',
      to: 'sent',
      display: 'menu',
      intent: 'service',
      rules: { conditions: [catalogAdmin] },
    },
    {
      code: 'fail_send',
      name: 'Ошибка отправки',
      from: 'sending',
      to: 'ready_to_send',
      display: 'menu',
      intent: 'service',
      rules: { conditions: [catalogAdmin] },
    },
  ],
};
