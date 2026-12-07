import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { PrismaService } from '../../core/database/prisma.service.js';

/** Строка таблицы `registries` из Prisma. */
export type RegistryRecord = Prisma.RegistryGetPayload<Record<string, never>>;

/** Данные создания реестра. */
export interface RegistryCreateData {
  id: string;
  code?: string | null;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  accessJson: Prisma.InputJsonValue;
  formJson: Prisma.InputJsonValue;
  titleFieldId: string | null;
  appendOnly?: boolean;
  customizedAt?: Date | null;
  catalogRevision?: number;
  createdBy: string;
}

/** Данные обновления реестра. */
export type RegistryUpdateData = Partial<{
  code: string | null;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  accessJson: Prisma.InputJsonValue;
  formJson: Prisma.InputJsonValue;
  titleFieldId: string | null;
  appendOnly: boolean;
  customizedAt: Date | null;
  catalogRevision: number;
  archivedAt: Date | null;
}>;

/**
 * Репозиторий реестров (#636): единственная точка доступа к таблице `registries`.
 */
@Injectable()
export class RegistriesRepository {
  constructor(private readonly prisma: PrismaService) {}

  private db(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /** Все реестры (по умолчанию только неархивные), отсортированные по названию. */
  findAll(
    opts: { includeArchived?: boolean; ids?: readonly string[] } = {},
    tx?: TransactionClient,
  ): Promise<RegistryRecord[]> {
    return this.db(tx).registry.findMany({
      where: {
        ...(opts.includeArchived ? {} : { archivedAt: null }),
        ...(opts.ids ? { id: { in: [...opts.ids] } } : {}),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  /** Общее количество реестров в портале (контроль лимита `maxRegistries`). */
  countAll(tx?: TransactionClient): Promise<number> {
    return this.db(tx).registry.count();
  }

  /** Поиск реестра по UUID. */
  findById(id: string, tx?: TransactionClient): Promise<RegistryRecord | null> {
    return this.db(tx).registry.findUnique({ where: { id } });
  }

  /** Поиск системного/посевного реестра по стабильному коду (`code`, ADR-0021). */
  findByCode(code: string, tx?: TransactionClient): Promise<RegistryRecord | null> {
    return this.db(tx).registry.findUnique({ where: { code } });
  }

  /** Поиск активного реестра по названию без учёта регистра (проверка уникальности). */
  findActiveByName(
    name: string,
    excludeId?: string,
    tx?: TransactionClient,
  ): Promise<RegistryRecord | null> {
    return this.db(tx).registry.findFirst({
      where: {
        archivedAt: null,
        name: { equals: name, mode: 'insensitive' },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
  }

  /** Создание записи реестра. */
  create(data: RegistryCreateData, tx?: TransactionClient): Promise<RegistryRecord> {
    return this.db(tx).registry.create({ data });
  }

  /** Обновление метаданных/настроек реестра. */
  update(id: string, data: RegistryUpdateData, tx?: TransactionClient): Promise<RegistryRecord> {
    return this.db(tx).registry.update({ where: { id }, data });
  }

  /** Снимает слоты указанного атрибута из форм реестров (синхронно при отвязке/удалении). */
  async removeFieldFromForms(
    fieldId: string,
    registryIds: readonly string[] | null,
    tx: TransactionClient,
  ): Promise<void> {
    const registries = await tx.registry.findMany({
      where: registryIds ? { id: { in: [...registryIds] } } : {},
      select: { id: true, formJson: true, titleFieldId: true },
    });
    for (const reg of registries) {
      const form = reg.formJson as { fields?: Array<{ fieldId?: string }> } | null;
      const fields = Array.isArray(form?.fields) ? form.fields : [];
      const nextFields = fields.filter((slot) => slot?.fieldId !== fieldId);
      const changedForm = nextFields.length !== fields.length;
      const changedTitle = reg.titleFieldId === fieldId;
      if (!changedForm && !changedTitle) continue;
      await tx.registry.update({
        where: { id: reg.id },
        data: {
          ...(changedForm
            ? { formJson: { ...(form ?? {}), fields: nextFields } as Prisma.InputJsonValue }
            : {}),
          ...(changedTitle ? { titleFieldId: null } : {}),
        },
      });
    }
  }
}
