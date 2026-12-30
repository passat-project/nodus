import { describe, expect, it, vi } from 'vitest';
import type { ModuleRef } from '@nestjs/core';
import { SYSTEM_FIELD_IDS, type AuthUser } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  CUSTOM_FIELD_REGISTRY,
  asCustomFieldValues,
  extractSearchableAttrsViaModuleRef,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { ProjectNodePreviewController } from '../project-node-preview.controller.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import type { ProjectsService } from '../projects.service.js';
import { NodeRefReaderProvider } from './node-ref-reader.provider.js';
import { ProjectNodeSearchSourceProvider } from './project-node-search-source.provider.js';
import { ProjectSearchSourceProvider } from './project-search-source.provider.js';
import type { ProjectReaderProvider } from './project-reader.provider.js';

const NODE_ID = '11111111-1111-4111-8111-111111111111';
const ARCHIVED_NODE_ID = '22222222-2222-4222-8222-222222222222';
const MISSING_ID = '33333333-3333-4333-8333-333333333333';
const PROJECT_ID = '44444444-4444-4444-8444-444444444444';

const ACTOR: AuthUser = {
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'a@test.local',
  displayName: 'Алиса',
  permissions: [],
};

describe('ProjectNodeSearchSourceProvider, превью и безопасные атрибуты (#1395)', () => {
  it('load/loadByProject/scan индексируют папки, ставят tombstone архивным и отсутствующим', async () => {
    const now = new Date('2026-12-11T10:00:00.000Z');
    const rows = [
      {
        id: NODE_ID,
        projectId: PROJECT_ID,
        name: 'Корпус А',
        description: '**НРР-2022** · `\\\\fileserver\\demo\\estimates\\object-01`',
        code: 'LEGACY',
        customFields: { [SYSTEM_FIELD_IDS.nodeCode]: 'КР-01' },
        createdAt: now,
        updatedAt: now,
        project: { status: 'active', visibility: 'secret' },
        kind: { name: 'Раздел', icon: 'folder', color: 'blue' },
      },
      {
        id: ARCHIVED_NODE_ID,
        projectId: PROJECT_ID,
        name: 'Архивная папка',
        description: '',
        code: null,
        customFields: {},
        createdAt: now,
        updatedAt: now,
        project: { status: 'archived', visibility: 'open' },
        kind: { name: 'Раздел', icon: 'folder', color: 'blue' },
      },
    ];
    const findMany = vi.fn(async () => rows);
    const prisma = { projectNode: { findMany } } as unknown as PrismaService;
    const moduleRef = {
      get: vi.fn((token) =>
        token === CUSTOM_FIELD_REGISTRY
          ? {
              extractSearchableAttrs: vi.fn(async () => [
                { keywords: '2053-КР', attrs: [{ label: 'Шифр', value: '2053-КР' }] },
              ]),
            }
          : undefined,
      ),
    } as unknown as ModuleRef;

    const provider = new ProjectNodeSearchSourceProvider(prisma, moduleRef);

    expect(await provider.load([])).toEqual([]);
    const loaded = await provider.load([NODE_ID, ARCHIVED_NODE_ID, MISSING_ID]);
    expect(loaded).toHaveLength(3);
    expect(loaded[0]).toMatchObject({
      type: 'project_node',
      id: NODE_ID,
      title: 'Корпус А',
      body: 'НРР-2022 · \\\\fileserver\\demo\\estimates\\object-01',
      keywords: 'КР-01 2053-КР',
      confidential: true,
      aclKind: 'project',
      payload: {
        projectId: PROJECT_ID,
        code: 'КР-01',
        kindName: 'Раздел',
        attrs: [{ label: 'Шифр', value: '2053-КР' }],
      },
    });
    expect(loaded[1]).toMatchObject({ type: 'project_node', id: ARCHIVED_NODE_ID, deleted: true });
    expect(loaded[2]).toMatchObject({ type: 'project_node', id: MISSING_ID, deleted: true });

    const byProject = await provider.loadByProject(PROJECT_ID);
    expect(byProject).toHaveLength(2);

    const page = await provider.scan({ sourceUpdatedAt: now, id: NODE_ID }, 2);
    expect(page.rows).toHaveLength(2);
    expect(page.next).toEqual({ sourceUpdatedAt: now, id: ARCHIVED_NODE_ID });
  });

  it('ProjectSearchSourceProvider подмешивает безопасные кастомные атрибуты в keywords и payload.attrs', async () => {
    const now = new Date('2026-12-11T10:00:00.000Z');
    const prisma = {
      project: {
        findMany: vi.fn(async () => [
          {
            id: PROJECT_ID,
            name: 'ЖК Парк',
            description: 'Описание',
            status: 'active',
            visibility: 'secret',
            customFields: { f1: 'Ш-2053' },
            createdAt: now,
            updatedAt: now,
          },
        ]),
      },
    } as unknown as PrismaService;
    const reader = {
      refs: vi.fn(async () => [{ id: PROJECT_ID, code: '2053' }]),
    } as unknown as ProjectReaderProvider;
    const moduleRef = {
      get: vi.fn(() => ({
        extractSearchableAttrs: vi.fn(async () => [
          { keywords: 'Ш-2053', attrs: [{ label: 'Код', value: 'Ш-2053' }] },
        ]),
      })),
    } as unknown as ModuleRef;

    const provider = new ProjectSearchSourceProvider(prisma, reader, moduleRef);
    const docs = await provider.load([PROJECT_ID]);
    expect(docs[0]).toMatchObject({
      type: 'project',
      confidential: true,
      keywords: '2053 Ш-2053',
      payload: { code: '2053', attrs: [{ label: 'Код', value: 'Ш-2053' }] },
    });
  });

  it('ProjectNodePreviewController, ProjectNodesRepository.findPreviewById и NodeRefReaderProvider.findVisiblePreview', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce({
        id: NODE_ID,
        projectId: PROJECT_ID,
        name: 'Раздел АР',
        code: null,
        customFields: { [SYSTEM_FIELD_IDS.nodeCode]: 'АР-1' },
        project: { name: 'ЖК Парк' },
        kind: { name: 'Раздел', icon: 'folder', color: 'blue' },
        parent: { name: 'Очередь 1' },
      })
      .mockResolvedValueOnce(null);

    const nodesRepo = new ProjectNodesRepository({
      projectNode: { findUnique },
    } as unknown as PrismaService);

    const preview = await nodesRepo.findPreviewById(NODE_ID);
    expect(preview).toMatchObject({
      id: NODE_ID,
      code: 'АР-1',
      projectName: 'ЖК Парк',
      parentName: 'Очередь 1',
    });
    expect(await nodesRepo.findPreviewById(MISSING_ID)).toBeNull();

    const projects = { assertVisible: vi.fn(async () => undefined) } as unknown as ProjectsService;
    const controller = new ProjectNodePreviewController(
      {
        findPreviewById: vi.fn(async (id: string) => (id === NODE_ID ? preview : null)),
      } as unknown as ProjectNodesRepository,
      projects,
    );
    expect(await controller.getPreview(NODE_ID, ACTOR)).toEqual(preview);
    await expect(controller.getPreview(MISSING_ID, ACTOR)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Project node not found',
    });

    // Скрытый проект даёт идентичный 404 без оракула (message не выдаёт «Project not found»).
    const secretController = new ProjectNodePreviewController(
      { findPreviewById: vi.fn(async () => preview) } as unknown as ProjectNodesRepository,
      {
        assertVisible: vi.fn(async () => {
          throw DomainException.notFound('Project not found');
        }),
      } as unknown as ProjectsService,
    );
    await expect(secretController.getPreview(NODE_ID, ACTOR)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Project node not found',
    });

    const nodePrisma = {
      projectNode: {
        findUnique: vi.fn(async () => ({
          id: NODE_ID,
          projectId: PROJECT_ID,
          name: 'Раздел АР',
          code: 'LEGACY',
          customFields: { [SYSTEM_FIELD_IDS.nodeCode]: 'АР-1' },
          project: { name: 'ЖК Парк' },
          kind: { name: 'Раздел', icon: 'folder', color: 'blue' },
          parent: { name: 'Очередь 1' },
        })),
      },
    } as unknown as PrismaService;
    const nodeReader = new NodeRefReaderProvider(nodePrisma, {
      viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [PROJECT_ID], hiddenProjectIds: [] })),
    } as never);
    expect(await nodeReader.findVisiblePreview(ACTOR, NODE_ID)).toMatchObject({
      id: NODE_ID,
      projectId: PROJECT_ID,
      code: 'АР-1',
    });

    const hiddenReader = new NodeRefReaderProvider(nodePrisma, {
      viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [], hiddenProjectIds: [PROJECT_ID] })),
    } as never);
    expect(await hiddenReader.findVisiblePreview(ACTOR, NODE_ID)).toBeNull();
  });

  it('asCustomFieldValues и extractSearchableAttrsViaModuleRef безопасно обрабатывают ошибки DI', async () => {
    expect(asCustomFieldValues(null)).toEqual({});
    expect(asCustomFieldValues(['bad'])).toEqual({});
    expect(asCustomFieldValues({ a: 'b' })).toEqual({ a: 'b' });

    const brokenRef = {
      get: vi.fn(() => {
        throw new Error('DI missing');
      }),
    } as unknown as ModuleRef;
    expect(await extractSearchableAttrsViaModuleRef(brokenRef, [{ a: 'b' }])).toEqual([
      { keywords: '', attrs: [] },
    ]);
    expect(await extractSearchableAttrsViaModuleRef(undefined, [])).toEqual([]);
  });
});
