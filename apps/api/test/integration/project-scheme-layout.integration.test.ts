import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  PROJECT_EVENTS,
  projectInstanceSchemeResponseSchema,
  projectSchemeDocumentSchema,
  saveProjectSchemeLayoutResultSchema,
  type ProjectSchemeDocument,
} from '@nodus/contracts';

import type { Prisma } from '../../src/generated/prisma/client.js';
import { setupProjectNodeFixture, type ProjectNodeFixture } from './project-node.fixtures.js';

/**
 * Интеграционные тесты визуальной раскладки схемы типа проекта и идущего проекта (#1376):
 * - `PUT /projects/types/:id/scheme/layout`: RBAC (403/200), границы `width`/`height` (400,
 *   регрессия защиты от порчи `schemeJson`), сохранение только визуальных полей с отбрасыванием
 *   неизвестных ID без изменения бизнес-полей/`customizedAt`/версии маршрута, `Idempotency-Key`;
 * - `PUT /projects/:id/scheme/layout`: RBAC (403 чужому на открытом, 404 на секретном без оракула,
 *   200 руководителю проекта без `project.setup.manage` и без `reason`), сохранение в `scheme_json`
 *   без `PROJECT_EVENTS.SCHEME_UPDATED` и с полной сохранностью карточек/вех.
 */
describe.skipIf(!process.env.DATABASE_URL)('project scheme layout (integration, #1376)', () => {
  let f: ProjectNodeFixture;
  let customTypeId = '';
  let openProjectId = '';
  let secretProjectId = '';

  const sampleScheme = (): ProjectSchemeDocument =>
    projectSchemeDocumentSchema.parse({
      areas: [
        {
          id: 'area-1',
          treeNodeId: 'tn-1',
          condition: null,
          collapsed: false,
          position: { x: 100, y: 120 },
          width: 288,
          height: 180,
        },
      ],
      cards: [
        {
          id: 'card-1',
          areaId: 'area-1',
          typeId: '00000000-0000-4000-8000-000000000001',
          name: 'КЖ',
          title: { kind: 'literal', value: 'КЖ' },
          description: null,
          fields: [],
          deadline: { kind: 'none' },
          assignee: { kind: 'project_role', role: 'manager' },
          createdBy: 'scheme',
          quantity: { kind: 'single' },
          place: 'area_folder',
          joinMode: 'all',
          condition: null,
          enabled: true,
          portsCollapsed: true,
          position: { x: 24, y: 60 },
        },
      ],
      edges: [
        {
          id: 'edge-1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'card-1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: 'tr-1' },
          enabled: true,
          labelT: 0.5,
        },
      ],
      milestones: [
        {
          transitionId: 'tr-1',
          autoApply: true,
        },
      ],
    });

  beforeAll(async () => {
    f = await setupProjectNodeFixture();
    const baseType = await f.fx.prisma.projectType.findUniqueOrThrow({
      where: { id: f.typeId },
    });
    const createdType = await f.fx.prisma.projectType.create({
      data: {
        name: `IT-раскладка-схемы ${f.fx.runId}`,
        workflowId: baseType.workflowId,
        schemeJson: sampleScheme() as unknown as Prisma.InputJsonValue,
      },
    });
    customTypeId = createdType.id;

    // Открытый и секретный проекты с руководителем `bob` (без `project.setup.manage`).
    const openProj = await f.createProject(f.bob, {
      name: f.unique('Открытый-схема'),
      typeId: customTypeId,
      visibility: 'open',
      managerId: f.bob.id,
    });
    openProjectId = openProj.id;
    await f.fx.prisma.project.update({
      where: { id: openProjectId },
      data: { schemeJson: sampleScheme() as unknown as Prisma.InputJsonValue },
    });

    const secretProj = await f.createProject(f.bob, {
      name: f.unique('Секретный-схема'),
      typeId: customTypeId,
      visibility: 'secret',
      managerId: f.bob.id,
    });
    secretProjectId = secretProj.id;
    await f.fx.prisma.project.update({
      where: { id: secretProjectId },
      data: { schemeJson: sampleScheme() as unknown as Prisma.InputJsonValue },
    });
  }, 120_000);

  afterAll(async () => {
    if (!f) return;
    await f.cleanup();
    if (customTypeId) {
      await f.fx.prisma.projectType.deleteMany({ where: { id: customTypeId } });
    }
  });

  it('PUT /projects/types/:id/scheme/layout: RBAC, границы габаритов, merge без customizedAt и Idempotency-Key', async () => {
    const url = `/projects/types/${customTypeId}/scheme/layout`;

    // Без права `project.setup.manage` — 403.
    const denied = await f.fx.api(f.bob, 'PUT', url, {
      body: { areas: { 'area-1': { position: { x: 200, y: 200 } } }, cards: {}, edges: {} },
      key: f.unique('type-denied'),
    });
    await f.expectError(denied, 403, ErrorCode.FORBIDDEN);

    // Заниженные width/height (< 160 / < 100) отклоняются 400 и не портят schemeJson в БД.
    const badBounds = await f.fx.api(f.alice, 'PUT', url, {
      body: { areas: { 'area-1': { width: 120, height: 40 } }, cards: {}, edges: {} },
      key: f.unique('type-bad-bounds'),
    });
    expect(badBounds.status).toBe(400);

    // С правом `project.setup.manage`: сохраняет только визуальные поля существующих ID.
    const idemKey = f.unique('type-save');
    const patch = {
      areas: {
        'area-1': { position: { x: 310, y: 220 }, width: 340, height: 210, collapsed: true },
        'unknown-area': { collapsed: true },
      },
      cards: {
        'card-1': { position: { x: 48, y: 88 }, portsCollapsed: false },
        'unknown-card': { position: { x: 1, y: 1 } },
      },
      edges: {
        'edge-1': { labelT: 0.75, waypoints: [{ x: 180, y: 140 }] },
      },
    };
    const saved = await f.fx.api(f.alice, 'PUT', url, { body: patch, key: idemKey });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const parsed = saveProjectSchemeLayoutResultSchema.parse(await saved.json());
    expect(parsed.scheme.areas).toHaveLength(1);
    expect(parsed.scheme.areas[0]).toMatchObject({
      id: 'area-1',
      treeNodeId: 'tn-1',
      position: { x: 310, y: 220 },
      width: 340,
      height: 210,
      collapsed: true,
    });
    expect(parsed.scheme.cards[0]).toMatchObject({
      id: 'card-1',
      areaId: 'area-1',
      name: 'КЖ',
      position: { x: 48, y: 88 },
      portsCollapsed: false,
    });
    expect(parsed.scheme.edges[0]).toMatchObject({
      id: 'edge-1',
      labelT: 0.75,
      waypoints: [{ x: 180, y: 140 }],
    });
    expect(parsed.scheme.milestones).toHaveLength(1);

    // Повтор с тем же Idempotency-Key возвращает тот же результат.
    const replay = await f.fx.api(f.alice, 'PUT', url, { body: patch, key: idemKey });
    expect(replay.status).toBe(200);
    expect(saveProjectSchemeLayoutResultSchema.parse(await replay.json())).toEqual(parsed);

    // customizedAt не проставился (это раскладка, не кастомизация структуры).
    const row = await f.fx.prisma.projectType.findUniqueOrThrow({ where: { id: customTypeId } });
    expect(row.customizedAt).toBeNull();
  });

  it('PUT /projects/:id/scheme/layout: 403 чужому, 404 на секретном, 400 на плохих границах, 200 РП без причины и SCHEME_UPDATED', async () => {
    const openUrl = `/projects/${openProjectId}/scheme/layout`;
    const secretUrl = `/projects/${secretProjectId}/scheme/layout`;

    // Посторонний сотрудник видит открытый проект, но не может править его схему → 403.
    const forbidden = await f.fx.api(f.carol, 'PUT', openUrl, {
      body: { areas: {}, cards: { 'card-1': { position: { x: 10, y: 10 } } }, edges: {} },
      key: f.unique('inst-forbidden'),
    });
    await f.expectError(forbidden, 403, ErrorCode.FORBIDDEN);

    // Секретный проект для постороннего скрыт за 404 (анти-оракул существования).
    const hidden = await f.fx.api(f.carol, 'PUT', secretUrl, {
      body: { areas: {}, cards: { 'card-1': { position: { x: 10, y: 10 } } }, edges: {} },
      key: f.unique('inst-secret'),
    });
    await f.expectError(hidden, 404, ErrorCode.NOT_FOUND);

    // Заниженные габариты области отклоняются 400 (вехи и схема не стираются).
    const badBounds = await f.fx.api(f.bob, 'PUT', openUrl, {
      body: { areas: { 'area-1': { width: 120, height: 40 } }, cards: {}, edges: {} },
      key: f.unique('inst-bad-bounds'),
    });
    expect(badBounds.status).toBe(400);

    // Руководитель проекта `bob` (без project.setup.manage) сохраняет раскладку без причины.
    const saved = await f.fx.api(f.bob, 'PUT', openUrl, {
      body: {
        areas: { 'area-1': { position: { x: 260, y: 190 }, width: 320, height: 220 } },
        cards: { 'card-1': { position: { x: 64, y: 96 } } },
        edges: { 'edge-1': { waypoints: [{ x: 200, y: 150 }] } },
      },
      key: f.unique('inst-save'),
    });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const result = saveProjectSchemeLayoutResultSchema.parse(await saved.json());
    expect(result.scheme.cards[0]?.position).toEqual({ x: 64, y: 96 });
    expect(result.scheme.milestones).toHaveLength(1);

    // Чтение `GET /projects/:id/scheme` возвращает обновлённую раскладку и все вехи/карточки.
    const fetched = await f.fx.api(f.bob, 'GET', `/projects/${openProjectId}/scheme`);
    expect(fetched.status).toBe(200);
    const detail = projectInstanceSchemeResponseSchema.parse(await fetched.json());
    expect(detail.scheme.areas[0]?.position).toEqual({ x: 260, y: 190 });
    expect(detail.scheme.cards[0]?.position).toEqual({ x: 64, y: 96 });
    expect(detail.scheme.edges[0]?.waypoints).toEqual([{ x: 200, y: 150 }]);
    expect(detail.scheme.milestones).toHaveLength(1);

    // Событие `project.scheme_updated` НЕ эмитилось (раскладка не засоряет историю).
    const schemeUpdatedEvents = await f.fx.prisma.event.count({
      where: {
        type: PROJECT_EVENTS.SCHEME_UPDATED,
        aggregateId: openProjectId,
      },
    });
    expect(schemeUpdatedEvents).toBe(0);
  });
});
