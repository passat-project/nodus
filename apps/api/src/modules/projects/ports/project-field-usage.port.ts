import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Порт использования атрибутов в проектах (#556 Р11; ревизия #631): окно
 * последствий удаления спрашивает, сколько значений живёт в проектах и
 * папках (привязки и формы видов реестр атрибутов читает из своих таблиц).
 * Потребитель — модуль custom-fields (`usage`), владелец данных — projects
 * (I3): чужие таблицы читаются только через порт, не запросом.
 */
export const PROJECT_FIELD_USAGE_READER: InjectionToken = 'PROJECT_FIELD_USAGE_READER';

/** Где живут значения: проекты и папки структуры. */
export type ProjectFieldScope = 'project' | 'node';

/** Форма места в проектах, где атрибут стоит слотом (Р8/Р10 #631). */
export interface ProjectFormUsage {
  kind: 'project_type' | 'node_kind';
  name: string;
  /** У форм проектов и видов папок черновиков нет — всегда false (поле
   *  общее с формами процессов, чтобы окно удаления читало один список). */
  draft: boolean;
}

export interface ProjectFieldUsageReader {
  /** Сущностей области со значением атрибута (значение — любой непустой
   *  ключ JSONB; `null` в JSONB не хранится — очистка удаляет ключ). */
  countValues(scope: ProjectFieldScope, fieldId: string): Promise<number>;

  /** Сущностей области с > 1 значением в массиве атрибута (проверка сужения `multiple`, #1748). */
  countMultiValues?(
    scope: ProjectFieldScope,
    fieldId: string,
    tx?: TransactionClient,
  ): Promise<number>;

  /** Нормализует `[x] → x` и удаляет `[]` при сужении `multiple: true → false` (#1748). */
  normalizeSingleValues?(
    scope: ProjectFieldScope,
    fieldId: string,
    tx?: TransactionClient,
  ): Promise<void>;

  /** Формы типов проектов и видов папок со слотом атрибута: удаление
   *  чистит слоты, поэтому окно последствий обязано их показать. */
  formsUsingField(fieldId: string): Promise<ProjectFormUsage[]>;
}
