/* eslint-disable nodus-internal/max-lines-warn -- единый атомарный сид ролей/структуры/пользователей (#1961): разнос по модулям усложнил бы порядок зависимостей */
/**
 * > 355 строк — осознанное превышение ориентира I5: единый атомарный сид
 * > (роли → должности → отделы → люди → канал) читается как один сценарий;
 * > разнос по модулям усложнил бы порядок зависимостей.
 *
 * Сидинг (ADR-0002): пилотная группа мессенджера — Группа BIM-технологий
 * ПассатПроект (вердикт владельца 26.09.2026: 5 сотрудников + системный
 * админ, БОЛЬШЕ сотрудников и отделов на пилоте нет).
 * Идемпотентен (upsert по уникальным ключам): dev/CI-БД сеются свободно,
 * прод nodus.by — стабильные данные.
 *
 * Пароли (гигиена 26.09: известных дефолтов в git больше нет):
 * - SEED_ADMIN_PASSWORD / SEED_DEMO_PASSWORD — явная установка (обновит
 *   пароль и у существующих записей — способ ротации стенда);
 * - без env — случайный пароль на каждого НОВОГО пользователя с одноразовой
 *   печатью ниже (существующие записи не перезаписываются).
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../src/generated/prisma/client.js';
import { EXTRA_SYSTEM_ROLES, GRANTED_ADMIN_PERMISSIONS } from './all-permissions.js';
import { seedCalendarResources } from './seed-calendar.js';
import { seedNewsChannelAndDemoProject } from './seed-demo-project.js';
import { seedFormulaWorld } from './seed-formulas.js';
import { seedKb } from './seed-kb.js';
import { backfillManagerIds } from '../src/modules/directory/manager-derivation.sql.js';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL не задан (запуск — через `prisma db seed`, он подхватывает .env)');
}
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
} as const;

/** Созданные этой прогоном учётки с паролями — печать в конце сида
 * (только реально созданные записи — пуш в user()). */
const createdCredentials: { email: string; password: string }[] = [];

function newPassword(envValue: string | undefined): string {
  return envValue ?? `N-${randomBytes(9).toString('base64url')}`;
}

async function main(): Promise<void> {
  /** Идемпотентный upsert системной роли и досев обязательных прав. */
  async function ensureRole(def: {
    code: string;
    name: string;
    description: string;
    permissions: readonly string[];
    syncPermissions?: boolean;
  }) {
    const role = await prisma.role.upsert({
      where: { code: def.code },
      update: {},
      create: {
        code: def.code,
        name: def.name,
        description: def.description,
        isSystem: true,
        permissions: { create: def.permissions.map((permission) => ({ permission })) },
      },
    });
    if (def.syncPermissions) {
      for (const permission of def.permissions) {
        await prisma.rolePermission.upsert({
          where: { roleId_permission: { roleId: role.id, permission } },
          update: {},
          create: { roleId: role.id, permission },
        });
      }
    }
    return role;
  }

  // --- Роли (системные) ---
  const adminRole = await ensureRole({
    code: 'admin',
    name: 'Администратор',
    description: 'Полный доступ к порталу',
    permissions: GRANTED_ADMIN_PERMISSIONS,
    syncPermissions: true,
  });
  const supervisionRole = await ensureRole({
    code: 'system-supervision',
    name: 'Системный надзор',
    description: 'Видит секретные проекты вне участия (служебная учётка)',
    permissions: ['project.view_secret'],
  });
  const headRole = await ensureRole({
    code: 'head',
    name: 'Руководитель',
    description: 'Руководитель подразделения: постановка, контроль отдела и назначение задач',
    permissions: [
      'directory.read',
      'project.create',
      'task.create',
      'task.view_department',
      'task.assign',
      'task.assignee_participants',
      'task.assignee_checklist',
      'task.creator_edit_closed',
      'task.creator_delete',
      'task.export',
      'absence.manage_subordinates',
    ],
  });
  const employeeRole = await ensureRole({
    code: 'employee',
    name: 'Сотрудник',
    description: 'Базовая роль: чтение справочника, работа с задачами',
    permissions: [
      'directory.read',
      'project.create',
      'task.create',
      'task.assign',
      'task.assignee_participants',
      'task.assignee_checklist',
      'task.creator_edit_closed',
      'task.creator_delete',
      'task.export',
    ],
  });
  for (const spec of EXTRA_SYSTEM_ROLES) {
    await ensureRole({ ...spec, permissions: [...spec.permissions], syncPermissions: true });
  }

  // --- Должности (management; юр-структуры на пилоте нет) ---
  async function position(name: string, sortOrder = 0) {
    return prisma.position.upsert({
      where: { name_kind: { name, kind: 'management' } },
      update: {},
      create: { name, kind: 'management', sortOrder },
    });
  }

  const posHeadBim = await position('Руководитель группы BIM');
  const posBimManager = await position('BIM-менеджер', 10);
  const posBimMaster = await position('BIM-мастер', 20);

  // --- Подразделения: компания → единственная пилотная группа ---
  async function department(name: string, parentId: string | null, sortOrder = 0) {
    const existing = await prisma.department.findFirst({
      where: { name, kind: 'management', parentId },
    });
    if (existing) return existing;
    return prisma.department.create({ data: { name, kind: 'management', parentId, sortOrder } });
  }

  const company = await department('ПассатПроект', null);
  const bimGroup = await department('Группа BIM-технологий', company.id, 10);

  // --- Пользователи ---
  const demoPasswordEnv = process.env.SEED_DEMO_PASSWORD; // стенды: единый пароль
  const adminPassword = newPassword(process.env.SEED_ADMIN_PASSWORD);
  const adminHash = await argon2.hash(adminPassword, ARGON2_OPTIONS);

  const pilotHashes = new Map<string, string>();
  const pilotPasswords = new Map<string, string>();
  const pilots: {
    email: string;
    lastName: string;
    firstName: string;
    middleName?: string;
    positionId: string;
    roleId: string;
  }[] = [
    {
      email: 'a.klimovich@passatproekt.by',
      lastName: 'Климович',
      firstName: 'Александр',
      middleName: 'Геннадьевич',
      positionId: posHeadBim.id,
      roleId: headRole.id,
    },
    {
      email: 'a.matorin@passatproekt.by',
      lastName: 'Маторин',
      firstName: 'Артём',
      middleName: 'Николаевич',
      positionId: posBimManager.id,
      roleId: employeeRole.id,
    },
    {
      email: 'e.polomar@passatproekt.by',
      lastName: 'Поломар',
      firstName: 'Екатерина',
      middleName: 'Александровна',
      positionId: posBimMaster.id,
      roleId: employeeRole.id,
    },
    {
      email: 'd.klemantovich@passatproekt.by',
      lastName: 'Клемантович',
      firstName: 'Денис',
      middleName: 'Теофанович',
      positionId: posBimMaster.id,
      roleId: employeeRole.id,
    },
    {
      email: 'a.voronich@passatproekt.by',
      lastName: 'Воронич',
      firstName: 'Алина',
      middleName: 'Николаевна',
      positionId: posBimMaster.id,
      roleId: employeeRole.id,
    },
  ];
  for (const pilot of pilots) {
    const pass = newPassword(demoPasswordEnv);
    pilotPasswords.set(pilot.email, pass);
    pilotHashes.set(pilot.email, await argon2.hash(pass, ARGON2_OPTIONS));
  }

  /**
   * Upsert пользователя: пароль применяется к существующему ТОЛЬКО при явном
   * env (ротация стенда); без env — только при создании.
   */
  async function user(data: {
    email: string;
    passwordHash: string;
    updatePassword: boolean;
    /** Пароль, показанный один раз — только если запись реально создаётся. */
    generatedPassword?: string;
    lastName: string;
    firstName: string;
    middleName?: string;
    departmentId?: string;
    positionId?: string;
    roleId: string;
  }) {
    // #132: displayName без отчества («Фамилия Имя») — отчество живёт только
    // в middleName (карточка сотрудника); существующие строки чистит миграция.
    const displayName = [data.lastName, data.firstName].filter(Boolean).join(' ');
    const existing = await prisma.user.findUnique({
      where: { email: data.email },
      select: { id: true },
    });
    const record = await prisma.user.upsert({
      where: { email: data.email },
      update: data.updatePassword ? { passwordHash: data.passwordHash } : {},
      create: {
        email: data.email,
        passwordHash: data.passwordHash,
        lastName: data.lastName,
        firstName: data.firstName,
        middleName: data.middleName ?? null,
        displayName,
        departmentId: data.departmentId ?? null,
        positionId: data.positionId ?? null,
      },
    });
    if (!existing && data.generatedPassword) {
      createdCredentials.push({ email: data.email, password: data.generatedPassword });
    }
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: record.id, roleId: data.roleId } },
      update: {},
      create: { userId: record.id, roleId: data.roleId },
    });
    return record;
  }

  // Системный админ (владелец): без отдела, полные права.
  const admin = await user({
    email: 'admin@nodus.by',
    passwordHash: adminHash,
    updatePassword: Boolean(process.env.SEED_ADMIN_PASSWORD),
    generatedPassword: process.env.SEED_ADMIN_PASSWORD ? undefined : adminPassword,
    lastName: 'Администратор',
    firstName: 'Системный',
    roleId: adminRole.id,
  });
  // Системный надзор (#52): учётка Системного Администратора видит секретные
  // проекты (модель Битрикс-суперадмина; на проде — назначение матрицей).
  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: admin.id, roleId: supervisionRole.id } },
    update: {},
    create: { userId: admin.id, roleId: supervisionRole.id },
  });

  // Пилотная группа: все в Группе BIM-технологий, у группы — руководитель.
  const pilotRecords = [];
  for (const pilot of pilots) {
    pilotRecords.push(
      await user({
        ...pilot,
        passwordHash: pilotHashes.get(pilot.email)!,
        updatePassword: Boolean(demoPasswordEnv),
        generatedPassword: demoPasswordEnv ? undefined : pilotPasswords.get(pilot.email)!,
        departmentId: bimGroup.id,
      }),
    );
  }
  const head = pilotRecords[0]!;
  // #817: один человек — глава одного узла. Идемпотентный сид на живой БД:
  // снимаем прежнюю роль, если этот сотрудник был главой другого отдела.
  await prisma.department.updateMany({
    where: { headId: head.id, NOT: { id: bimGroup.id } },
    data: { headId: null },
  });
  await prisma.department.update({ where: { id: bimGroup.id }, data: { headId: head.id } });
  // #923: руководитель — производное поле; после назначения главы отделов
  // пересчитываем всех тем же правилом, что миграция (сид обходит сервисы).
  await backfillManagerIds(prisma);

  await prisma.featureFlag.upsert({
    where: { key: 'chat' },
    update: {},
    create: { key: 'chat', enabled: true },
  });
  // Модуль задач (#37): маршруты и тип сеет бутстрап api (системный каталог
  // ADR-0020), здесь — только флаг. Веб ходит в моки, пока домен tasks в
  // VITE_API_MOCK (#311 переключает).
  // Флаги модулей портала (свежая установка; на проде доезжают миграциями).
  for (const key of [
    'tasks',
    'crm',
    'absences',
    'correspondence',
    'projects',
    'reports',
    'calendar',
  ]) {
    await prisma.featureFlag.upsert({
      where: { key },
      update: {},
      create: { key, enabled: true },
    });
  }

  // Канал новостей, палитра «Марки», глобальная переменная и демо-договор «Пассат».
  await seedNewsChannelAndDemoProject(
    prisma,
    admin.id,
    head.id,
    pilotRecords.map((u) => u.id),
  );

  // ===== Демо-мир формул (#632, пакет 2c) — ТОЛЬКО песочница =====
  // Тип «Комплект» с формулой шифра, здания с «№ по ГП», окно «Изм.»,
  // конфиденциальный комплект и секретный проект: критерии 1–5 владельца.
  // Гейт внутри: nodus_night или явный SEED_FORMULA_DEMO=1 (на проде — нет).
  await seedFormulaWorld(prisma, connectionString);

  // Стартовая корпоративная БЗ «Руководство по Nodus» и проектная БЗ (#1208).
  await seedKb(prisma);

  // Демо-ресурсы компании для модуля «Календарь → Ресурсы» (#470).
  await seedCalendarResources(prisma, admin.id, head.id);

  const users = await prisma.user.count();
  const departments = await prisma.department.count();
  console.log(`Seed OK: ${users} пользователей, ${departments} подразделений`);
  console.log('Чат: флаг chat включён; канал «Новости компании» с приветствием пилоту');
  console.log('Задачи: флаг tasks включён (каталог маршрутов создаёт api при старте)');
  if (createdCredentials.length > 0) {
    console.log(
      '--- Созданные учётки (пароли показать один раз, передать лично; смена при первом входе) ---',
    );
    for (const c of createdCredentials) console.log(`${c.email} -> ${c.password}`);
  } else if (process.env.SEED_ADMIN_PASSWORD || demoPasswordEnv) {
    console.log('Пароли: применены из SEED_*_PASSWORD (в т.ч. у существующих)');
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
