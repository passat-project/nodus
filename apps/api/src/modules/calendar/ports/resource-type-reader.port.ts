import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Токен DI read-порта типов ресурсов для модуля `custom-fields` (ADR-0012, #470).
 * Используется для проверки привязок `target_kind = 'resource_type'`,
 * подсчёта usage перед удалением атрибута и синхронной очистки слотов форм.
 */
export const RESOURCE_TYPE_READER: InjectionToken = 'RESOURCE_TYPE_READER';

/** Короткая ссылка на тип ресурса для справочника привязок атрибутов. */
export interface ResourceTypeRef {
  id: string;
  name: string;
  icon: string;
  color: string;
  archivedAt: string | null;
}

/** Информация об использовании атрибута в форме бронирования типа ресурса. */
export interface ResourceTypeFormUsageInfo {
  resourceTypeId: string;
  name: string;
}

/** Read-порт типов ресурсов, экспортируемый из `CalendarPortsModule`. */
export interface ResourceTypeReader {
  /** Список типов ресурсов (все или по указанным id) в виде коротких ссылок. */
  listRefs(ids?: readonly string[], tx?: TransactionClient): Promise<ResourceTypeRef[]>;

  /** Проверяет, что тип ресурса существует и не архивирован (иначе 422 CUSTOM_FIELD_BINDING_INVALID). */
  assertBindable(id: string, tx?: TransactionClient): Promise<void>;

  /** Количество бронирований с заполненным значением указанного атрибута. */
  countBookingsWithField(fieldId: string, tx?: TransactionClient): Promise<number>;

  /** Количество бронирований с > 1 значением в массиве атрибута (проверка сужения `multiple`, #1748). */
  countBookingsWithMultiField?(fieldId: string, tx?: TransactionClient): Promise<number>;

  /** Нормализует `[x] → x` и удаляет `[]` в бронированиях при сужении `multiple: true → false` (#1748). */
  normalizeBookingsSingleField?(fieldId: string, tx?: TransactionClient): Promise<void>;

  /** Типы ресурсов, в чьей форме бронирования присутствует слот указанного атрибута. */
  listFormsUsingField(
    fieldId: string,
    tx?: TransactionClient,
  ): Promise<ResourceTypeFormUsageInfo[]>;

  /**
   * Синхронно удаляет слоты указанного атрибута из `form_json` типов ресурсов
   * и эмитит `resource.type_changed` с `actorId: null` в той же транзакции.
   * Выполняется безусловно даже при выключенном флаге `calendar` (I10).
   */
  removeFieldFromForms(
    fieldId: string,
    targetIds: readonly string[] | null,
    tx: TransactionClient,
  ): Promise<void>;
}
