import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  Permission,
  REPORT_EVENTS,
  type AuthUser,
  type CreateReportFolderBody,
  type ReportFolder,
  type UpdateReportFolderBody,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { ReportsRepository, type ReportFolderRecord } from './reports.repository.js';

const MAX_FOLDER_DEPTH = 5;

/**
 * Сервис управления деревом папок отчётов (#1466):
 * - сериализация мутаций через `pg_advisory_xact_lock` на `(section, owner_id)` против циклов A↔B (C1);
 * - проверка максимальной глубины ≤ 5 и отсутствия циклов;
 * - при удалении папки вложенные отчёты и подпапки переносятся на уровень выше (`parentId`).
 */
@Injectable()
export class ReportFoldersService {
  constructor(
    private readonly repo: ReportsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
  ) {}

  /** Создаёт папку в дереве указанной секции с проверкой прав, глубины и уникальности имени. */
  async create(body: CreateReportFolderBody, actor: AuthUser): Promise<ReportFolder> {
    this.assertCanManageSection(body.section, actor);
    const ownerId = body.section === 'personal' ? actor.id : null;

    try {
      const created = await this.txRunner.run(async (tx) => {
        await this.repo.lockFolderTree(tx, body.section, ownerId);
        const all = await this.repo.listFolders({ section: body.section, ownerId }, tx);
        const parentId = body.parentId ?? null;
        if (parentId !== null) {
          const depth = computeDepthOfParent(all, parentId);
          if (depth === -1) {
            throw new DomainException(
              ErrorCode.REPORT_FOLDER_NOT_FOUND,
              'Родительская папка не найдена',
              undefined,
              404,
            );
          }
          if (depth + 1 > MAX_FOLDER_DEPTH) {
            throw new DomainException(
              ErrorCode.REPORT_FOLDER_DEPTH_LIMIT,
              `Максимальная вложенность папок — ${MAX_FOLDER_DEPTH} уровней`,
              { maxDepth: MAX_FOLDER_DEPTH },
              422,
            );
          }
        }
        const folder = await this.repo.createFolder(
          {
            section: body.section,
            ownerId,
            parentId,
            name: body.name.trim(),
            sortOrder: 0,
          },
          tx,
        );
        await this.emitFolderChanged(tx, folder, actor.id);
        return folder;
      });
      return this.toDto(created, true);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DomainException(
          ErrorCode.REPORT_FOLDER_NAME_TAKEN,
          'Папка с таким названием уже есть в этом разделе',
          undefined,
          409,
        );
      }
      throw error;
    }
  }

  /** Переименование или перенос папки в дереве под xact-локом (защита от циклов и глубины > 5). */
  async update(
    folderId: string,
    body: UpdateReportFolderBody,
    actor: AuthUser,
  ): Promise<ReportFolder> {
    const existing = await this.repo.findFolderById(folderId);
    if (!existing || !this.canManageFolder(existing, actor)) {
      throw new DomainException(
        ErrorCode.REPORT_FOLDER_NOT_FOUND,
        'Папка не найдена',
        undefined,
        404,
      );
    }

    try {
      const updated = await this.txRunner.run(async (tx) => {
        await this.repo.lockFolderTree(tx, existing.section, existing.ownerId);
        const current = await this.repo.findFolderById(folderId, tx);
        if (!current) {
          throw new DomainException(
            ErrorCode.REPORT_FOLDER_NOT_FOUND,
            'Папка не найдена',
            undefined,
            404,
          );
        }
        const nextParentId = body.parentId !== undefined ? body.parentId : current.parentId;
        if (nextParentId !== current.parentId && nextParentId !== null) {
          const all = await this.repo.listFolders(
            { section: current.section, ownerId: current.ownerId },
            tx,
          );
          if (nextParentId === folderId || isDescendant(all, folderId, nextParentId)) {
            throw new DomainException(
              ErrorCode.REPORT_FOLDER_CYCLE,
              'Нельзя перенести папку внутрь самой себя или своей подпапки',
              undefined,
              422,
            );
          }
          const parentDepth = computeDepthOfParent(all, nextParentId);
          if (parentDepth === -1) {
            throw new DomainException(
              ErrorCode.REPORT_FOLDER_NOT_FOUND,
              'Целевая папка не найдена',
              undefined,
              404,
            );
          }
          const subHeight = computeSubtreeHeight(all, folderId);
          if (parentDepth + subHeight > MAX_FOLDER_DEPTH) {
            throw new DomainException(
              ErrorCode.REPORT_FOLDER_DEPTH_LIMIT,
              `Максимальная вложенность папок — ${MAX_FOLDER_DEPTH} уровней`,
              { maxDepth: MAX_FOLDER_DEPTH },
              422,
            );
          }
        }
        const folder = await this.repo.updateFolder(
          folderId,
          {
            ...(body.name !== undefined ? { name: body.name.trim() } : {}),
            ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
            ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
          },
          tx,
        );
        await this.emitFolderChanged(tx, folder, actor.id);
        return folder;
      });
      return this.toDto(updated, true);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DomainException(
          ErrorCode.REPORT_FOLDER_NAME_TAKEN,
          'Папка с таким названием уже есть в этом разделе',
          undefined,
          409,
        );
      }
      throw error;
    }
  }

  /** Удаляет папку и синхронно переносит дочерние папки и отчёты на уровень выше. */
  async delete(folderId: string, actor: AuthUser): Promise<void> {
    const existing = await this.repo.findFolderById(folderId);
    if (!existing || !this.canManageFolder(existing, actor)) {
      throw new DomainException(
        ErrorCode.REPORT_FOLDER_NOT_FOUND,
        'Папка не найдена',
        undefined,
        404,
      );
    }

    try {
      await this.txRunner.run(async (tx) => {
        await this.repo.lockFolderTree(tx, existing.section, existing.ownerId);
        const current = await this.repo.findFolderById(folderId, tx);
        if (!current) return;
        await this.repo.deleteFolderLiftChildren(tx, current.id, current.parentId);
        await this.emitFolderChanged(tx, current, actor.id);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DomainException(
          ErrorCode.REPORT_FOLDER_NAME_TAKEN,
          'Невозможно удалить папку: в родительском разделе уже есть папка с таким же названием, как у вложенной',
          undefined,
          409,
        );
      }
      throw error;
    }
  }

  canManageFolder(folder: ReportFolderRecord, actor: AuthUser): boolean {
    if (folder.section === 'personal') return folder.ownerId === actor.id;
    return (
      actor.permissions.includes(Permission.REPORTS_MANAGE_SHARED) ||
      actor.permissions.includes(Permission.REPORTS_MANAGE_ALL)
    );
  }

  toDto(folder: ReportFolderRecord, canManage: boolean): ReportFolder {
    return {
      id: folder.id,
      section: folder.section as ReportFolder['section'],
      parentId: folder.parentId,
      name: folder.name,
      sortOrder: folder.sortOrder,
      canManage,
    };
  }

  private assertCanManageSection(
    section: 'shared' | 'personal' | 'templates',
    actor: AuthUser,
  ): void {
    if (section === 'personal') return;
    if (
      !actor.permissions.includes(Permission.REPORTS_MANAGE_SHARED) &&
      !actor.permissions.includes(Permission.REPORTS_MANAGE_ALL)
    ) {
      throw new DomainException(
        ErrorCode.REPORT_FORBIDDEN,
        'Нет прав на управление общими папками',
        undefined,
        403,
      );
    }
  }

  private async emitFolderChanged(
    tx: Parameters<Parameters<TransactionRunner['run']>[0]>[0],
    folder: ReportFolderRecord,
    actorId: string,
  ): Promise<void> {
    const realtimeBroadcast = folder.section !== 'personal';
    const audience = folder.section === 'personal' && folder.ownerId ? [folder.ownerId] : undefined;
    await this.eventBus.emit(
      tx,
      REPORT_EVENTS.FOLDER_CHANGED,
      {
        folderId: folder.id,
        section: folder.section,
        ...(realtimeBroadcast ? { realtimeBroadcast: true } : {}),
        ...(audience ? { audience } : {}),
      },
      { actorId, aggregateType: 'report_folder', aggregateId: folder.id },
    );
  }
}

/** Глубина существующей родительской папки (1 = корень; -1 = не найдена). */
function computeDepthOfParent(all: readonly ReportFolderRecord[], targetId: string): number {
  const byId = new Map(all.map((f) => [f.id, f]));
  let curr = byId.get(targetId);
  if (!curr) return -1;
  let depth = 1;
  const visited = new Set<string>([curr.id]);
  while (curr.parentId) {
    if (visited.has(curr.parentId)) return MAX_FOLDER_DEPTH + 1;
    visited.add(curr.parentId);
    const parent = byId.get(curr.parentId);
    if (!parent) break;
    depth += 1;
    curr = parent;
  }
  return depth;
}

/** Проверяет, является ли `candidateId` потомком `ancestorId`. */
function isDescendant(
  all: readonly ReportFolderRecord[],
  ancestorId: string,
  candidateId: string,
): boolean {
  const byId = new Map(all.map((f) => [f.id, f]));
  let curr = byId.get(candidateId);
  const visited = new Set<string>();
  while (curr?.parentId) {
    if (curr.parentId === ancestorId) return true;
    if (visited.has(curr.parentId)) return true;
    visited.add(curr.parentId);
    curr = byId.get(curr.parentId);
  }
  return false;
}

/** Высота поддерева папки (1 = лист без детей). */
function computeSubtreeHeight(all: readonly ReportFolderRecord[], rootId: string): number {
  const children = all.filter((f) => f.parentId === rootId);
  if (children.length === 0) return 1;
  return 1 + Math.max(...children.map((c) => computeSubtreeHeight(all, c.id)));
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
