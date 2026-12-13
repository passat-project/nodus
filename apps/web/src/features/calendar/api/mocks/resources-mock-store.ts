import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  resolveResourceTypeViewerAccess,
  type CreateResourceBody,
  type CreateResourceBookingBody,
  type CreateResourceTypeBody,
  type Resource,
  type ResourceBooking,
  type ResourceType,
  type UpdateResourceBody,
  type UpdateResourceBookingBody,
  type UpdateResourceTypeBody,
} from '@nodus/contracts';

import {
  archiveMockResource,
  createMockResource,
  listMockResources,
  updateMockResource,
} from './resources-mock-catalog.js';
import {
  cancelMockBooking,
  decideMockBooking,
  returnMockBooking,
  updateMockBooking,
} from './resources-mock-booking-actions.js';
import {
  checkMockAvailability,
  createMockBooking,
  presentMockBooking,
} from './resources-mock-bookings.js';
import {
  MockResourceError,
  createInitialResourcesState,
  intervalsOverlap,
  type MockActor,
} from './resources-mock-seed.js';

export {
  MOCK_ACTOR_ID,
  MOCK_OTHER_USER_ID,
  MOCK_RESOURCE_IDS,
  MOCK_RESOURCE_TYPE_IDS,
  MockResourceError,
  intervalsOverlap,
  type MockActor,
} from './resources-mock-seed.js';

/**
 * In-memory мок-движок ресурсов компании для MSW и parity-тестов (#470).
 * Координирует типы ресурсов, ресурсы и делегирует операции броней в `resources-mock-bookings.ts`.
 */
export class ResourcesMockStore {
  private state = createInitialResourcesState();

  /** Запись встречи и всех парных броней должна либо пройти целиком, либо не менять Гант. */
  bookForMeeting<T>(write: (draft: ResourcesMockStore) => T): T {
    const draft = new ResourcesMockStore();
    draft.state = structuredClone(this.state);
    const result = write(draft);
    this.state = draft.state;
    return result;
  }

  /** Сбрасывает хранилище к исходным демо-данным. */
  reset(): void {
    this.state = createInitialResourcesState();
  }

  /** Список типов ресурсов с вычисленными правами актёра. */
  listTypes(actor: MockActor, includeArchived = false): ResourceType[] {
    return this.state.types
      .filter((t) => includeArchived || t.archivedAt === null)
      .sort((a, b) => {
        if (a.code === 'meeting_rooms' && b.code !== 'meeting_rooms') return -1;
        if (b.code === 'meeting_rooms' && a.code !== 'meeting_rooms') return 1;
        return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru');
      })
      .map((t) => ({
        ...t,
        resourcesCount: this.state.resources.filter(
          (r) => r.typeId === t.id && r.status !== 'archived',
        ).length,
        viewer: resolveResourceTypeViewerAccess(t.access, {
          userId: actor.id,
          departmentId: null,
          roleIds: [],
          canManageAll: actor.canManageAll,
        }),
      }));
  }

  /** Создание типа ресурса. */
  createType(actor: MockActor, body: CreateResourceTypeBody): ResourceType {
    const dup = this.state.types.find(
      (t) =>
        t.archivedAt === null && t.name.trim().toLowerCase() === body.name.trim().toLowerCase(),
    );
    if (dup) throw new MockResourceError(409, ErrorCode.RESOURCE_TYPE_NAME_TAKEN, 'Имя занято');
    const now = new Date().toISOString();
    const created: ResourceType = {
      id: crypto.randomUUID(),
      code: null,
      customizedAt: now,
      catalogRevision: 1,
      name: body.name.trim(),
      icon: body.icon ?? 'Box',
      color: body.color ?? 'slate',
      defaultScale: body.defaultScale ?? 'day',
      allowOpenEnded: body.allowOpenEnded ?? false,
      allowQuantityPool: body.allowQuantityPool ?? false,
      requiresApproval: body.requiresApproval ?? false,
      linkedResourceTypeId: body.linkedResourceTypeId ?? null,
      linkedResourceOptional: body.linkedResourceOptional ?? true,
      form: body.form ?? { fields: [] },
      access: body.access ?? DEFAULT_RESOURCE_TYPE_ACCESS,
      sortOrder: body.sortOrder ?? this.state.types.length + 1,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      resourcesCount: 0,
      viewer: resolveResourceTypeViewerAccess(body.access ?? DEFAULT_RESOURCE_TYPE_ACCESS, {
        userId: actor.id,
        departmentId: null,
        roleIds: [],
        canManageAll: actor.canManageAll,
      }),
    };
    this.state.types.push(created);
    return created;
  }

  /** Обновление типа ресурса с проверкой `RESOURCE_TYPE_IN_USE`. */
  updateType(actor: MockActor, id: string, body: UpdateResourceTypeBody): ResourceType {
    const type = this.state.types.find((t) => t.id === id);
    if (!type) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
    if (body.allowQuantityPool === false) {
      const hasPool = this.state.resources.some(
        (r) => r.typeId === id && r.status !== 'archived' && r.quantity > 1,
      );
      if (hasPool) throw new MockResourceError(409, ErrorCode.RESOURCE_TYPE_IN_USE, 'Есть пулы');
    }
    if (body.allowOpenEnded === false) {
      const hasOpen = this.state.bookings.some(
        (b) =>
          b.resourceTypeId === id &&
          (b.status === 'pending' || b.status === 'confirmed') &&
          b.endsAt === null,
      );
      if (hasOpen) {
        throw new MockResourceError(409, ErrorCode.RESOURCE_TYPE_IN_USE, 'Есть бессрочные');
      }
    }
    const now = new Date().toISOString();
    Object.assign(type, body, { updatedAt: now, customizedAt: now });
    return this.listTypes(actor, true).find((t) => t.id === id)!;
  }

  /** Архивация типа ресурса. */
  archiveType(actor: MockActor, id: string): ResourceType {
    const type = this.state.types.find((t) => t.id === id);
    if (!type) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
    if (type.code === 'meeting_rooms') {
      throw new MockResourceError(
        409,
        ErrorCode.RESOURCE_TYPE_IN_USE,
        'Системный тип «Переговорные» нельзя перенести в архив',
      );
    }
    if (this.state.resources.some((r) => r.typeId === id && r.status !== 'archived')) {
      throw new MockResourceError(409, ErrorCode.RESOURCE_TYPE_IN_USE, 'У типа есть ресурсы');
    }
    type.archivedAt = new Date().toISOString();
    return this.listTypes(actor, true).find((t) => t.id === id)!;
  }

  /** Восстановление типа ресурса. */
  restoreType(actor: MockActor, id: string): ResourceType {
    const type = this.state.types.find((t) => t.id === id);
    if (!type) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
    type.archivedAt = null;
    return this.listTypes(actor, true).find((t) => t.id === id)!;
  }

  /** Список ресурсов с расчётом `activeBookingsCount` и `availableNow`. */
  listResources(
    actor: MockActor,
    filter?: { typeId?: string; includeArchived?: boolean },
  ): Resource[] {
    return listMockResources(this.state, actor, filter);
  }

  /** Создание ресурса компании. */
  createResource(actor: MockActor, body: CreateResourceBody): Resource {
    return createMockResource(this.state, actor, body);
  }

  /** Редактирование ресурса. */
  updateResource(actor: MockActor, id: string, body: UpdateResourceBody): Resource {
    return updateMockResource(this.state, actor, id, body);
  }

  /** Архивация ресурса. */
  archiveResource(actor: MockActor, id: string, cancelFutureBookings = false): Resource {
    return archiveMockResource(this.state, actor, id, cancelFutureBookings);
  }

  /** Проверка доступности. */
  checkAvailability(actor: MockActor, input: Parameters<typeof checkMockAvailability>[2]) {
    return checkMockAvailability(this.state, actor, input);
  }

  /** Список бронирований за период `[from, to]` с фильтрами типа, ресурса, держателя и ответственного. */
  listBookings(
    actor: MockActor,
    from: string,
    to: string,
    includeCancelled = false,
    filter?: {
      typeId?: string;
      resourceId?: string;
      holderUserId?: string;
      ownerUserId?: string;
    },
  ): ResourceBooking[] {
    const resourceMap = new Map(this.state.resources.map((r) => [r.id, r]));
    return this.state.bookings
      .filter((b) => includeCancelled || (b.status !== 'cancelled' && b.status !== 'rejected'))
      .filter((b) => intervalsOverlap(b.startsAt, b.endsAt, from, to))
      .filter((b) => !filter?.typeId || b.resourceTypeId === filter.typeId)
      .filter((b) => !filter?.resourceId || b.resourceId === filter.resourceId)
      .filter((b) => !filter?.holderUserId || b.holderUserId === filter.holderUserId)
      .filter((b) => {
        if (!filter?.ownerUserId) return true;
        return resourceMap.get(b.resourceId)?.ownerUserId === filter.ownerUserId;
      })
      .map((b) => presentMockBooking(this.state, b, actor));
  }

  /** Получение одной брони по ID. */
  getBooking(actor: MockActor, id: string): ResourceBooking {
    const found = this.state.bookings.find((b) => b.id === id);
    if (!found) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Бронь не найдена');
    return presentMockBooking(this.state, found, actor);
  }

  /** Создание бронирования. */
  createBooking(actor: MockActor, body: CreateResourceBookingBody, eventId?: string) {
    return createMockBooking(this.state, actor, body, eventId);
  }

  /** Редактирование бронирования. */
  updateBooking(actor: MockActor, id: string, body: UpdateResourceBookingBody): ResourceBooking {
    return updateMockBooking(this.state, actor, id, body);
  }

  /** Согласование или отклонение брони. */
  decideBooking(
    actor: MockActor,
    id: string,
    decision: 'approve' | 'reject',
    reason?: string | null,
  ) {
    return decideMockBooking(this.state, actor, id, decision, reason);
  }

  /** Досрочный возврат ресурса («Вернуть»). */
  returnBooking(actor: MockActor, id: string): ResourceBooking {
    return returnMockBooking(this.state, actor, id);
  }

  /** Отмена бронирования. */
  cancelBooking(actor: MockActor, id: string, scope: 'this' | 'following' | 'all' = 'this') {
    return cancelMockBooking(this.state, actor, id, scope);
  }
}

/** Синглтон мок-хранилища ресурсов для MSW-хендлеров. */
export const resourcesMockStore = new ResourcesMockStore();
