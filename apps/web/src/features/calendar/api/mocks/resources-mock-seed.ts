import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  type Resource,
  type ResourceBooking,
  type ResourceType,
} from '@nodus/contracts';

import { demoVehicleTypeId, tripFields } from '../../../../shared/mocks/data/calendar.js';

/** Фиксированные UUID демо-типов ресурсов для детерминированных тестов и моков. */
export const MOCK_RESOURCE_TYPE_IDS = {
  meetingRooms: '47000000-0000-4000-8000-000000000001',
  vehicles: demoVehicleTypeId,
  drivers: '47000000-0000-4000-8000-000000000003',
  equipment: '47000000-0000-4000-8000-000000000004',
} as const;

/** Фиксированные UUID демо-ресурсов. */
export const MOCK_RESOURCE_IDS = {
  confHall11: '47000000-0000-4000-8000-000000000101',
  smallRoom: '47000000-0000-4000-8000-000000000102',
  driverMain: '47000000-0000-4000-8000-000000000103',
  skoda: '47000000-0000-4000-8000-000000000104',
  transporter: '47000000-0000-4000-8000-000000000105',
  laptopBim: '47000000-0000-4000-8000-000000000106',
  heater: '47000000-0000-4000-8000-000000000107',
} as const;

/** Фиксированный UUID демо-пользователя по умолчанию в моках. */
export const MOCK_ACTOR_ID = '11111111-1111-4111-8111-111111111111';
/** Фиксированный UUID второго демо-пользователя (водителя/коллеги). */
export const MOCK_OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';

/** Ошибка доменной логики в мок-хранилище (переводится в HTTP-ответ хендлером). */
export class MockResourceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Актёр мок-запроса для проверки прав и маскировки `hideDetails`. */
export interface MockActor {
  id: string;
  displayName: string;
  canManageAll: boolean;
  canManageWorkflow: boolean;
  canPublish?: boolean;
  canReadDirectory?: boolean;
}

/** Внутренняя запись бронирования в памяти мок-хранилища. */
export interface StoredBooking extends Omit<ResourceBooking, 'permissions' | 'detailsHidden'> {
  linkedChildId: string | null;
}

/** Состояние in-memory мок-хранилища ресурсов. */
export interface MockResourcesState {
  types: ResourceType[];
  resources: Resource[];
  bookings: StoredBooking[];
}

/** Пересекаются ли два полуоткрытых интервала `[aStart, aEnd)` и `[bStart, bEnd)`. */
export function intervalsOverlap(
  aStart: string,
  aEnd: string | null,
  bStart: string,
  bEnd: string | null,
): boolean {
  const a0 = Date.parse(aStart);
  const a1 = aEnd === null ? Number.POSITIVE_INFINITY : Date.parse(aEnd);
  const b0 = Date.parse(bStart);
  const b1 = bEnd === null ? Number.POSITIVE_INFINITY : Date.parse(bEnd);
  return a0 < b1 && b0 < a1;
}

/** Построитель демо-типа ресурса с общими значениями по умолчанию. */
function seedType(
  now: string,
  patch: Pick<ResourceType, 'id' | 'code' | 'name' | 'icon' | 'color' | 'sortOrder'> &
    Partial<ResourceType>,
): ResourceType {
  return {
    customizedAt: null,
    catalogRevision: 1,
    defaultScale: 'day',
    allowOpenEnded: false,
    allowQuantityPool: false,
    requiresApproval: false,
    linkedResourceTypeId: null,
    linkedResourceOptional: true,
    form: { fields: [] },
    access: DEFAULT_RESOURCE_TYPE_ACCESS,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    resourcesCount: 0,
    viewer: { canBook: true, canManageResources: true },
    ...patch,
  };
}

/** Построитель демо-ресурса с общими значениями по умолчанию. */
function seedResource(
  now: string,
  patch: Pick<Resource, 'id' | 'typeId' | 'name' | 'subtitle' | 'sortOrder'> & Partial<Resource>,
): Resource {
  const quantity = patch.quantity ?? 1;
  return {
    description: null,
    color: null,
    quantity,
    ownerUserId: null,
    owner: null,
    status: 'available',
    statusReason: null,
    unavailableUntil: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    activeBookingsCount: 0,
    availableNow: quantity,
    canManage: true,
    ...patch,
  };
}

/** Сборка начального демо-мира ресурсов, совпадающего с сидом БД (Р6). */
export function createInitialResourcesState(): MockResourcesState {
  const now = new Date().toISOString();
  const types: ResourceType[] = [
    seedType(now, {
      id: MOCK_RESOURCE_TYPE_IDS.meetingRooms,
      code: 'meeting_rooms',
      name: 'Переговорные',
      icon: 'DoorOpen',
      color: 'emerald',
      sortOrder: 1,
      resourcesCount: 2,
    }),
    seedType(now, {
      id: MOCK_RESOURCE_TYPE_IDS.vehicles,
      code: 'vehicles',
      name: 'Автомобили',
      icon: 'Car',
      color: 'blue',
      sortOrder: 2,
      linkedResourceTypeId: MOCK_RESOURCE_TYPE_IDS.drivers,
      form: {
        fields: tripFields.map(({ id }, i) => ({
          fieldId: id,
          label: null,
          state: i === 0 ? 'required' : 'optional',
          width: i < 2 ? 'full' : 'half',
        })),
      },
      resourcesCount: 2,
    }),
    seedType(now, {
      id: MOCK_RESOURCE_TYPE_IDS.drivers,
      code: 'drivers',
      name: 'Водители',
      icon: 'UserCheck',
      color: 'amber',
      sortOrder: 3,
      resourcesCount: 1,
    }),
    seedType(now, {
      id: MOCK_RESOURCE_TYPE_IDS.equipment,
      code: 'equipment',
      name: 'Техника и инвентарь',
      icon: 'Package',
      color: 'violet',
      sortOrder: 4,
      defaultScale: 'month',
      allowOpenEnded: true,
      allowQuantityPool: true,
      resourcesCount: 2,
    }),
  ];

  const resources: Resource[] = [
    seedResource(now, {
      id: MOCK_RESOURCE_IDS.confHall11,
      typeId: MOCK_RESOURCE_TYPE_IDS.meetingRooms,
      name: 'Конференц-зал №11',
      subtitle: '2 этаж · 12 чел. · ТВ/ВКС',
      description: 'Основная переговорная с экраном и видеосвязью',
      sortOrder: 1,
    }),
    seedResource(now, {
      id: MOCK_RESOURCE_IDS.smallRoom,
      typeId: MOCK_RESOURCE_TYPE_IDS.meetingRooms,
      name: 'Малая переговорная',
      subtitle: '2 этаж · 6 чел.',
      sortOrder: 2,
    }),
    seedResource(now, {
      id: MOCK_RESOURCE_IDS.skoda,
      typeId: MOCK_RESOURCE_TYPE_IDS.vehicles,
      name: 'Škoda Octavia',
      subtitle: '1234 AB-7 · 4 места',
      sortOrder: 1,
    }),
    seedResource(now, {
      id: MOCK_RESOURCE_IDS.transporter,
      typeId: MOCK_RESOURCE_TYPE_IDS.vehicles,
      name: 'VW Transporter',
      subtitle: '5678 CD-7 · 7 мест',
      sortOrder: 2,
    }),
    seedResource(now, {
      id: MOCK_RESOURCE_IDS.driverMain,
      typeId: MOCK_RESOURCE_TYPE_IDS.drivers,
      name: 'Водитель (служебный)',
      subtitle: 'Категории B/C · Минск и область',
      ownerUserId: MOCK_OTHER_USER_ID,
      owner: { id: MOCK_OTHER_USER_ID, displayName: 'Петров Пётр', avatarUrl: null },
      sortOrder: 1,
    }),
    seedResource(now, {
      id: MOCK_RESOURCE_IDS.laptopBim,
      typeId: MOCK_RESOURCE_TYPE_IDS.equipment,
      name: 'Ноутбук BIM-01',
      subtitle: 'i9 · 64 ГБ · RTX 4070',
      sortOrder: 1,
    }),
    seedResource(now, {
      id: MOCK_RESOURCE_IDS.heater,
      typeId: MOCK_RESOURCE_TYPE_IDS.equipment,
      name: 'Обогреватель',
      subtitle: '2 кВт · склад АХО',
      quantity: 5,
      sortOrder: 2,
    }),
  ];

  return { types, resources, bookings: [] };
}
