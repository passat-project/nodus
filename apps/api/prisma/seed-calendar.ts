import type { PrismaClient } from '../src/generated/prisma/client.js';

/**
 * Идемпотентный сид демо-ресурсов компании для dev/night стендов (#470, Р6).
 *
 * Стартовые типы ресурсов (`meeting_rooms`, `vehicles`, `drivers`, `equipment`)
 * создаются SQL-миграцией `20261228100000_calendar_resources_core`. Этот файл
 * сеет конкретные ресурсы с фиксированными UUID (включая «Водитель» с `ownerUserId`
 * второй тестовой учётки для проверки пресета «Мои поездки» и пул «Обогреватель × 5»).
 */
const DEMO_RESOURCE_IDS = {
  confHall11: '47000000-0000-4000-8000-000000000101',
  smallRoom: '47000000-0000-4000-8000-000000000102',
  driverMain: '47000000-0000-4000-8000-000000000103',
  skoda: '47000000-0000-4000-8000-000000000104',
  transporter: '47000000-0000-4000-8000-000000000105',
  laptopBim: '47000000-0000-4000-8000-000000000106',
  heater: '47000000-0000-4000-8000-000000000107',
} as const;

/** Создаёт демо-ресурсы компании, привязанные к стартовым типам ресурсов. */
export async function seedCalendarResources(
  prisma: PrismaClient,
  adminId: string,
  driverUserId: string | null,
): Promise<void> {
  const types = await prisma.resourceType.findMany({
    where: { code: { in: ['meeting_rooms', 'vehicles', 'drivers', 'equipment'] } },
    select: { id: true, code: true },
  });
  const typeByCode = new Map(types.map((t) => [t.code, t.id]));

  const meetingRoomsId = typeByCode.get('meeting_rooms');
  const vehiclesId = typeByCode.get('vehicles');
  const driversId = typeByCode.get('drivers');
  const equipmentId = typeByCode.get('equipment');

  const specs: Array<{
    id: string;
    typeId: string | undefined;
    name: string;
    subtitle: string;
    quantity: number;
    ownerUserId: string | null;
    sortOrder: number;
  }> = [
    {
      id: DEMO_RESOURCE_IDS.confHall11,
      typeId: meetingRoomsId,
      name: 'Конференц-зал №11',
      subtitle: '2 этаж · 12 чел. · ТВ/ВКС',
      quantity: 1,
      ownerUserId: null,
      sortOrder: 1,
    },
    {
      id: DEMO_RESOURCE_IDS.smallRoom,
      typeId: meetingRoomsId,
      name: 'Малая переговорная',
      subtitle: '2 этаж · 6 чел.',
      quantity: 1,
      ownerUserId: null,
      sortOrder: 2,
    },
    {
      id: DEMO_RESOURCE_IDS.driverMain,
      typeId: driversId,
      name: 'Водитель',
      subtitle: 'Служебный водитель',
      quantity: 1,
      ownerUserId: driverUserId,
      sortOrder: 1,
    },
    {
      id: DEMO_RESOURCE_IDS.skoda,
      typeId: vehiclesId,
      name: 'Škoda Octavia',
      subtitle: '1234 AB-7 · 4 места',
      quantity: 1,
      ownerUserId: null,
      sortOrder: 1,
    },
    {
      id: DEMO_RESOURCE_IDS.transporter,
      typeId: vehiclesId,
      name: 'VW Transporter',
      subtitle: '5678 CD-7 · 7 мест',
      quantity: 1,
      ownerUserId: null,
      sortOrder: 2,
    },
    {
      id: DEMO_RESOURCE_IDS.laptopBim,
      typeId: equipmentId,
      name: 'Ноутбук BIM-01',
      subtitle: 'i9 · 64 ГБ · RTX 4070',
      quantity: 1,
      ownerUserId: null,
      sortOrder: 1,
    },
    {
      id: DEMO_RESOURCE_IDS.heater,
      typeId: equipmentId,
      name: 'Обогреватель',
      subtitle: '2 кВт · склад АХО',
      quantity: 5,
      ownerUserId: null,
      sortOrder: 2,
    },
  ];

  for (const item of specs) {
    if (!item.typeId) continue;
    await prisma.resource.upsert({
      where: { id: item.id },
      update: {},
      create: {
        id: item.id,
        typeId: item.typeId,
        name: item.name,
        subtitle: item.subtitle,
        quantity: item.quantity,
        ownerUserId: item.ownerUserId,
        status: 'available',
        sortOrder: item.sortOrder,
        createdById: adminId,
      },
    });
  }
}
