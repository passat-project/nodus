import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import { activeChildOf, type BookingWithRelations } from './booking-include.js';
import type { PlannedBookingUpdate } from './resource-booking-update.helper.js';

/** Метаданные типа ресурса, необходимые для вычисления получателей согласования. */
export interface ApprovalTypeMeta {
  requiresApproval: boolean;
  accessJson: unknown;
}

/** Внутренний расчёт получателей согласования для одной `pending`-брони с переиспользуемым кэшем. */
async function resolveManagersForOneRow(input: {
  row: BookingWithRelations;
  type: ApprovalTypeMeta;
  linkedType: ApprovalTypeMeta | null;
  activeOwners: ReadonlySet<string>;
  getManagers: (accessJson: unknown) => Promise<string[]>;
}): Promise<string[]> {
  const activeChild = activeChildOf(input.row);
  const effectiveLinkedType = activeChild ? (activeChild.resource.type ?? input.linkedType) : null;
  const mainNeeds = input.type.requiresApproval;
  const linkedNeeds = Boolean(activeChild && effectiveLinkedType?.requiresApproval);
  if (!mainNeeds && !linkedNeeds) return [];

  const mainOwner = input.row.resource.ownerUserId;
  const childOwner = activeChild?.resource.ownerUserId ?? null;

  if (mainNeeds && linkedNeeds && effectiveLinkedType) {
    const [mainManagers, linkedManagers] = await Promise.all([
      input.getManagers(input.type.accessJson),
      input.getManagers(effectiveLinkedType.accessJson),
    ]);
    const mainEligible = new Set(mainManagers);
    if (mainOwner && input.activeOwners.has(mainOwner)) mainEligible.add(mainOwner);
    const linkedEligible = new Set(linkedManagers);
    if (childOwner && input.activeOwners.has(childOwner)) linkedEligible.add(childOwner);
    return [...mainEligible].filter((uid) => linkedEligible.has(uid));
  }

  if (mainNeeds) {
    if (mainOwner && input.activeOwners.has(mainOwner)) return [mainOwner];
    return input.getManagers(input.type.accessJson);
  }
  if (childOwner && input.activeOwners.has(childOwner)) return [childOwner];
  return effectiveLinkedType ? input.getManagers(effectiveLinkedType.accessJson) : [];
}

/**
 * Вычисляет активных получателей уведомления о согласовании для одной `pending`-брони:
 * - один контур с `requiresApproval` → активный `ownerUserId` этого контура, иначе менеджеры типа;
 * - оба контура (`main` и активный `linked`) → пересечение правомочных; пустое пересечение возвращает `[]`
 *   для штатного fallback на держателей `calendar.manage_all`.
 */
export async function resolvePendingApprovalManagers(input: {
  first: BookingWithRelations;
  type: ApprovalTypeMeta;
  linkedType: ApprovalTypeMeta | null;
  access: CalendarAccessService;
  tx: TransactionClient;
}): Promise<string[] | undefined> {
  if (input.first.status !== 'pending') return undefined;
  const activeChild = activeChildOf(input.first);
  const effectiveLinkedType = activeChild ? (activeChild.resource.type ?? input.linkedType) : null;
  const ownerCandidates = [
    input.type.requiresApproval ? input.first.resource.ownerUserId : null,
    activeChild && effectiveLinkedType?.requiresApproval ? activeChild.resource.ownerUserId : null,
  ].filter((v): v is string => Boolean(v));
  const activeOwners = new Set(
    ownerCandidates.length > 0
      ? await input.access.filterActiveUserIds(ownerCandidates, input.tx)
      : [],
  );
  return resolveManagersForOneRow({
    row: input.first,
    type: input.type,
    linkedType: input.linkedType,
    activeOwners,
    getManagers: (accessJson) => input.access.resolveApprovalManagerUserIds(accessJson, input.tx),
  });
}

/**
 * Собирает объединённый список получателей согласования по всем `pending`-вхождениям серии за O(1) SQL:
 * одним батчем проверяет активность всех владельцев и мемоизирует `resolveApprovalManagerUserIds` по матрице доступа.
 */
export async function resolvePendingApprovalManagersForMany(input: {
  rows: readonly BookingWithRelations[];
  type: ApprovalTypeMeta;
  linkedType: ApprovalTypeMeta | null;
  access: CalendarAccessService;
  tx: TransactionClient;
}): Promise<string[] | undefined> {
  const pendingRows = input.rows.filter((r) => r.status === 'pending');
  if (pendingRows.length === 0) return undefined;

  const ownerCandidates: string[] = [];
  for (const row of pendingRows) {
    if (input.type.requiresApproval && row.resource.ownerUserId) {
      ownerCandidates.push(row.resource.ownerUserId);
    }
    const activeChild = activeChildOf(row);
    const effectiveLinkedType = activeChild
      ? (activeChild.resource.type ?? input.linkedType)
      : null;
    if (activeChild && effectiveLinkedType?.requiresApproval && activeChild.resource.ownerUserId) {
      ownerCandidates.push(activeChild.resource.ownerUserId);
    }
  }
  const activeOwners = new Set(
    ownerCandidates.length > 0
      ? await input.access.filterActiveUserIds(ownerCandidates, input.tx)
      : [],
  );
  const managersCache = new Map<string, Promise<string[]>>();
  const getManagers = (accessJson: unknown): Promise<string[]> => {
    const key = JSON.stringify(accessJson ?? null);
    let promise = managersCache.get(key);
    if (!promise) {
      promise = input.access.resolveApprovalManagerUserIds(accessJson, input.tx);
      managersCache.set(key, promise);
    }
    return promise;
  };

  const recipients = new Set<string>();
  let needsManageAllFallback = false;
  for (const row of pendingRows) {
    const rowManagers = await resolveManagersForOneRow({
      row,
      type: input.type,
      linkedType: input.linkedType,
      activeOwners,
      getManagers,
    });
    if (rowManagers.length > 0) {
      for (const uid of rowManagers) recipients.add(uid);
    } else {
      needsManageAllFallback = true;
    }
  }
  if (needsManageAllFallback && recipients.size > 0) {
    for (const uid of await input.access.resolveManageAllUserIds(input.tx)) {
      recipients.add(uid);
    }
  }
  return [...recipients];
}

/** Собирает владельцев снятых или заменённых связанных ресурсов до применения `PATCH`. */
export function collectRemovedLinkedOwnerIds(
  planned: readonly PlannedBookingUpdate[],
  remainingActiveChildOwnerIds: ReadonlySet<string>,
): string[] {
  const removed = new Set<string>();
  for (const p of planned) {
    const prevOwner = p.activeChild?.resource.ownerUserId ?? null;
    if (!prevOwner) continue;
    const isCancelled = p.linkedAction.kind === 'cancel';
    const isReplaced =
      p.linkedAction.kind === 'update' && p.linkedAction.resourceId !== p.activeChild?.resourceId;
    if ((isCancelled || isReplaced) && !remainingActiveChildOwnerIds.has(prevOwner)) {
      removed.add(prevOwner);
    }
  }
  return [...removed];
}

/** Загружает указанные `pending`-вхождения серии и вычисляет общий список получателей согласования. */
export async function resolveApprovalManagersForBookingIds(input: {
  pendingIds: readonly string[];
  firstRow: BookingWithRelations;
  firstRowId?: string;
  bookingsRepo: {
    findById(id: string, tx?: TransactionClient): Promise<BookingWithRelations | null>;
    findByIds?(ids: readonly string[], tx?: TransactionClient): Promise<BookingWithRelations[]>;
  };
  type: ApprovalTypeMeta;
  linkedType: ApprovalTypeMeta | null;
  access: CalendarAccessService;
  tx: TransactionClient;
}): Promise<string[] | undefined> {
  if (input.pendingIds.length === 0) return undefined;
  const firstId = input.firstRowId ?? input.firstRow.id;
  let pendingRows: BookingWithRelations[];
  if (input.pendingIds.length === 1 && input.pendingIds[0] === firstId) {
    pendingRows = [input.firstRow];
  } else if (typeof input.bookingsRepo.findByIds === 'function') {
    pendingRows = await input.bookingsRepo.findByIds(input.pendingIds, input.tx);
  } else {
    const loaded = await Promise.all(
      input.pendingIds.map((pid) => input.bookingsRepo.findById(pid, input.tx)),
    );
    pendingRows = loaded.filter((row): row is BookingWithRelations => Boolean(row));
  }
  return resolvePendingApprovalManagersForMany({
    rows: pendingRows,
    type: input.type,
    linkedType: input.linkedType,
    access: input.access,
    tx: input.tx,
  });
}

/** Вычисляет снятых/заменённых владельцев дочерних ресурсов после применения `planned`. */
export function collectRemovedOwnersAfterUpdate(
  planned: readonly PlannedBookingUpdate[],
  fresh: BookingWithRelations,
  lockedMap: ReadonlyMap<string, { owner_user_id: string | null }>,
): string[] {
  const remaining = new Set<string>();
  const freshChildOwner = activeChildOf(fresh)?.resource.ownerUserId;
  if (freshChildOwner) remaining.add(freshChildOwner);
  for (const p of planned) {
    if (p.linkedAction.kind === 'create' || p.linkedAction.kind === 'update') {
      const owner = lockedMap.get(p.linkedAction.resourceId)?.owner_user_id;
      if (owner) remaining.add(owner);
    }
  }
  return collectRemovedLinkedOwnerIds(planned, remaining);
}
