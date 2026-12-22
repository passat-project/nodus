import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Проверка безопасного посева стартовых типов и защиты от коллизий имён атрибутов
 * в миграции `20261228100000_calendar_resources_core` на живой БД (#470, Р6, C9).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'calendar resources: replay посева атрибутов миграции при коллизии имён (integration)',
  () => {
    let cal: CalendarTestFixture;

    beforeAll(async () => {
      cal = await setupCalendarFixture();
    }, 120_000);

    afterAll(async () => {
      await cal?.cleanup();
    });

    it('4 стартовых типа посеяны миграцией, а DO-блок безопасно разрешает коллизию имён атрибутов', async () => {
      const types = await cal.fx.prisma.resourceType.findMany({
        where: { code: { in: ['meeting_rooms', 'vehicles', 'drivers', 'equipment'] } },
      });
      expect(types.map((t) => t.code).sort()).toEqual([
        'drivers',
        'equipment',
        'meeting_rooms',
        'vehicles',
      ]);

      // Извлекаем DO $$ ... END $$; блок из миграции и прогоняем его против временного `vehicles`
      // с предсуществующими коллизиями имён другого типа (`number`).
      const sqlPath = resolve(
        process.cwd(),
        'prisma/migrations/20261228100000_calendar_resources_core/migration.sql',
      );
      const sql = readFileSync(sqlPath, 'utf8');
      const doMatch = sql.match(/DO \$\$[\s\S]*?END \$\$;/);
      expect(doMatch).toBeTruthy();

      const suffix = runTag('replay');
      const collisionBase = `Куда (адрес) ${suffix}`;
      const collisionAlt = `${collisionBase} (поездка)`;
      // Адаптируем DO-блок старой миграции к актуальной схеме БД: после #1748 легаси-тип `users`
      // переведён в `user` с `settings.multiple = true` и запрещён CHECK-ограничением.
      const adaptedDo = doMatch![0]
        .replace("'vehicles'", `'vehicles_${suffix}'`)
        .replace("'Куда (адрес)'", `'${collisionBase}'`)
        .replace("'users'", "'user'");

      // Создаём временный тип `vehicles_<suffix>` и 2 конфликтующих атрибута типа `number`.
      const tempType = await cal.fx.prisma.resourceType.create({
        data: {
          code: `vehicles_${suffix}`,
          name: `Авто тест ${suffix}`,
          icon: 'Car',
          color: 'blue',
        },
      });
      const seq1 = await cal.fx.prisma.$queryRaw<{ n: number }[]>`
        SELECT nextval('field_definitions_number_seq')::int AS n
      `;
      const seq2 = await cal.fx.prisma.$queryRaw<{ n: number }[]>`
        SELECT nextval('field_definitions_number_seq')::int AS n
      `;
      const f1 = await cal.fx.prisma.fieldDefinition.create({
        data: { number: seq1[0]!.n, type: 'number', name: collisionBase, settings: {} },
      });
      const f2 = await cal.fx.prisma.fieldDefinition.create({
        data: { number: seq2[0]!.n, type: 'number', name: collisionAlt, settings: {} },
      });

      const createdIds: string[] = [];
      try {
        await cal.fx.prisma.$executeRawUnsafe(adaptedDo);

        const refreshed = await cal.fx.prisma.resourceType.findUniqueOrThrow({
          where: { id: tempType.id },
        });
        const fields = (refreshed.formJson as { fields: Array<{ fieldId: string }> }).fields;
        expect(fields).toHaveLength(4);

        const resolvedFirst = await cal.fx.prisma.fieldDefinition.findUniqueOrThrow({
          where: { id: fields[0]!.fieldId },
        });
        expect(resolvedFirst.type).toBe('text');
        expect(resolvedFirst.name).toMatch(
          new RegExp(`^${collisionBase.replace(/[()]/g, '\\$&')} \\(поездка · [0-9a-f]{8}\\)$`),
        );
        createdIds.push(resolvedFirst.id);
      } finally {
        await cal.fx.prisma.fieldBinding.deleteMany({
          where: { targetKind: 'resource_type', targetId: tempType.id },
        });
        await cal.fx.prisma.resourceType.delete({ where: { id: tempType.id } });
        await cal.fx.prisma.fieldDefinition.deleteMany({
          where: { id: { in: [f1.id, f2.id, ...createdIds] } },
        });
      }
    });
  },
);
