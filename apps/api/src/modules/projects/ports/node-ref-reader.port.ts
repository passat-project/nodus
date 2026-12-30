import type { InjectionToken } from '@nestjs/common';
import type { NodeKindIcon, ProjectNodePreview } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FilterTreeEvalCapability } from '../../../core/ports/filter-tree-eval.port.js';

/**
 * Read-порт узлов структуры для ссылок-значений атрибутов (Р5 #631):
 * валидатор и гидратор модуля custom-fields проверяют цель-папку и читают
 * её название через порт (I3). Критерий — план #631 §6: узел существует и
 * ПРОЕКТ виден актёру (тот же, что у project-значений: секретный проект —
 * участие или view_secret, 404 без оракула).
 */
export const NODE_REF_READER: InjectionToken = 'NODE_REF_READER';

export interface NodeRefInfo {
  id: string;
  name: string;
  /** Узлы не архивируются (физическое удаление) — всегда false. */
  deleted: boolean;
  /** Проект-владелец папки (для сверки контекста строк реестра #636). */
  projectId?: string;
}

/** Звено пути папок от корня проекта до целевой папки (для хлебных крошек, #2068). */
export interface NodePathSegment {
  id: string;
  name: string;
  /** Иконка вида папки (`NodeKind.icon`) для монохромного отображения в крошках. */
  icon?: NodeKindIcon | null;
}

export interface NodeRefReader extends FilterTreeEvalCapability {
  /** Узлы по id (удалённого нет — пусто в ответе). При передаче `tx`
   *  читает в рамках текущей транзакции. */
  refs(nodeIds: readonly string[], tx?: TransactionClient): Promise<NodeRefInfo[]>;

  /** Полный путь папок от корня проекта до узла `nodeId` включительно (#2068).
   *  Пустой массив — если папка не найдена. */
  pathOf?(nodeId: string, tx?: TransactionClient): Promise<NodePathSegment[]>;

  /** Живой вид папки по точному имени (#665): системные типы «Комплект» и
   *  «Изменение» привязываются к виду «Комплект» при посеве. null — нет вида. */
  kindIdByName(name: string): Promise<string | null>;

  /** Видим ли узел актёру: существует и проект виден (участие/надзор). */
  visibleFor(
    nodeId: string,
    viewer: { id: string; permissions: readonly string[] },
  ): Promise<boolean>;

  /** Батч видимости (#641): один запрос узлов + один расчёт scope на пачку
   *  (раньше — два запроса на каждую ссылку). `fresh` — без TTL-кэша scope:
   *  путь записи значения (#646). */
  visibleForMany(
    nodeIds: readonly string[],
    viewer: { id: string; permissions: readonly string[] },
    opts?: { fresh?: boolean },
  ): Promise<ReadonlySet<string>>;

  /** Превью папки с проверкой видимости проекта для актёра (#1395); null без оракула. */
  findVisiblePreview(
    viewer: { id: string; permissions: readonly string[] },
    nodeId: string,
  ): Promise<ProjectNodePreview | null>;
}
