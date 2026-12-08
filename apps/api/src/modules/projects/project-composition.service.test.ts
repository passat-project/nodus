import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, PROJECT_EVENTS, type NodeKind, type ProjectFolderTree } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { ProjectCompositionService } from './project-composition.service.js';
import type { ProjectNodeRow } from './project-nodes.repository.js';

const P_ID = '00000000-0000-4000-8000-000000000101';
const TYPE_ID = '00000000-0000-4000-8000-000000000201';
const KIND_A = '00000000-0000-4000-8000-000000000301';
const KIND_B = '00000000-0000-4000-8000-000000000302';
const ACTOR = { id: '00000000-0000-4000-8000-000000000901', permissions: [] };
const TX = {} as TransactionClient;

const TREE: ProjectFolderTree = [
  {
    id: 't_root_always',
    parentId: null,
    kindId: KIND_A,
    name: 'Общее',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 't_stage',
    parentId: null,
    kindId: KIND_A,
    name: 'Этап',
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 1,
  },
  {
    id: 't_child_always',
    parentId: 't_stage',
    kindId: KIND_B,
    name: 'Автораздел',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  },
];

function makeKind(id: string, name: string, withIndicators = false): NodeKind {
  return {
    id,
    name,
    icon: 'folder',
    color: 'blue',
    form: { fields: [] },
    capabilities: [],
    indicators: withIndicators ? ([{ id: 'ind1' }] as unknown as NodeKind['indicators']) : [],
    titleFormula: null,
    archivedAt: null,
  } as unknown as NodeKind;
}

function makeHarness(opts?: {
  status?: string;
  folderTree?: ProjectFolderTree | null;
  existing?: ProjectNodeRow[];
  prepareCreateImpl?: (
    kind: NodeKind,
    input: { customFields?: Record<string, unknown> },
  ) => Promise<Record<string, unknown>>;
  issuedNumbers?: Record<string, string>;
  typeKindIds?: string[] | null;
}) {
  let seq = 0;
  const createdRows: ProjectNodeRow[] = [];
  const emitted: { event: string; payload: unknown }[] = [];

  const eventBus = {
    emit: vi.fn(async (_tx: unknown, event: string, payload: unknown) => {
      emitted.push({ event, payload });
    }),
  };
  const projects = {
    findById: vi.fn(async () => ({
      id: P_ID,
      typeId: TYPE_ID,
      portfolioId: null,
      managerId: ACTOR.id,
      visibility: 'open',
      customFields: {},
    })),
  };
  const participants = {
    rowsOfProject: vi.fn(async () => [{ userId: ACTOR.id, source: 'manager' }]),
  };
  const nodes = {
    lockStructure: vi.fn(async () => ({
      id: P_ID,
      typeId: TYPE_ID,
      status: opts?.status ?? 'active',
      folderTreeJson: opts?.folderTree === undefined ? TREE : opts.folderTree,
    })),
    listByProject: vi.fn(async () => opts?.existing ?? []),
    create: vi.fn(async (_tx: unknown, data: Record<string, unknown>) => {
      seq += 1;
      const row = {
        id: `00000000-0000-4000-8000-00000000100${seq}`,
        projectId: P_ID,
        parentId: (data.parentId as string | null) ?? null,
        kindId: data.kindId as string,
        treeNodeId: (data.treeNodeId as string | null) ?? null,
        name: data.name as string,
        order: data.order as string,
        customFields: data.customFields ?? {},
        indicatorValues: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      } as unknown as ProjectNodeRow;
      createdRows.push(row);
      return row;
    }),
    update: vi.fn(async () => ({})),
  };
  const kinds = {
    findActiveForShare: vi.fn(async (_tx: unknown, id: string) =>
      id === KIND_A ? makeKind(KIND_A, 'A', true) : makeKind(KIND_B, 'B', false),
    ),
    findById: vi.fn(async () => null),
  };
  const types = {
    findById: vi.fn(async () => ({ id: TYPE_ID, kindIds: opts?.typeKindIds ?? [] })),
  };
  const policy = {
    prepareCreate: vi.fn(
      opts?.prepareCreateImpl ??
        (async (_kind: NodeKind, input: { customFields?: Record<string, unknown> }) => ({
          ...(input.customFields ?? {}),
        })),
    ),
  };
  const formulaRecalc = { materializeBindings: vi.fn(async () => {}) };
  const numberIssue = {
    planOnCreate: vi.fn(async () => ({
      ok: true as const,
      issue: vi.fn(async () => opts?.issuedNumbers ?? {}),
    })),
  };
  const indicatorRecalc = {
    recalcNode: vi.fn(async () => ({ values: { ind1: 42 } })),
  };

  const service = new ProjectCompositionService(
    eventBus as never,
    projects as never,
    participants as never,
    nodes as never,
    kinds as never,
    types as never,
    policy as never,
    formulaRecalc as never,
    numberIssue as never,
    indicatorRecalc as never,
  );

  return {
    service,
    createdRows,
    emitted,
    nodes,
    types,
    formulaRecalc,
    indicatorRecalc,
  };
}

describe('ProjectCompositionService', () => {
  it('создаёт папки, разворачивает always, выдаёт номера, материализует формулы/показатели и шлёт события', async () => {
    const h = makeHarness({
      issuedNumbers: { code_field: 'К-01' },
      // В текущем типе проекта kindIds пустой — собственная копия дерева проекта не должна падать!
      typeKindIds: [],
    });

    const res = await h.service.applyCompositionInTx(
      TX,
      ACTOR,
      P_ID,
      {
        folders: [{ tempId: 'f1', treeNodeId: 't_stage', kindId: KIND_A, name: 'Этап' }],
      },
      { includeRootAlways: true },
    );

    expect(res.createdNodes.map((n) => n.name)).toEqual(['Этап', 'Общее', 'Автораздел']);
    expect(res.tempIdToNodeId.get('f1')).toBe(res.createdNodes[0]!.id);
    expect(h.nodes.update).toHaveBeenCalledTimes(3);
    expect(h.formulaRecalc.materializeBindings).toHaveBeenCalledTimes(3);
    expect(h.indicatorRecalc.recalcNode).toHaveBeenCalledTimes(2);
    expect(h.types.findById).not.toHaveBeenCalled();
    expect(h.emitted.filter((e) => e.event === PROJECT_EVENTS.NODE_CREATED)).toHaveLength(3);
    expect(h.emitted.filter((e) => e.event === PROJECT_EVENTS.COMPOSITION_CREATED)).toHaveLength(1);
  });

  it('отклоняет архивный проект с PROJECT_ARCHIVED', async () => {
    const h = makeHarness({ status: 'archived' });
    await expect(
      h.service.applyCompositionInTx(TX, ACTOR, P_ID, { folders: [] }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_ARCHIVED });
  });

  it('сохраняет httpStatus и добавляет details.folderName при ошибке в одной из папок', async () => {
    const h = makeHarness({
      prepareCreateImpl: async () => {
        throw new DomainException(
          ErrorCode.PROJECT_NODE_FIELDS_REQUIRED,
          'Missing required fields',
          { fields: ['cf.f1'] },
          422,
        );
      },
    });

    try {
      await h.service.applyCompositionInTx(TX, ACTOR, P_ID, {
        folders: [
          { tempId: 'f1', treeNodeId: 't_stage', kindId: KIND_A, name: 'Проблемная папка' },
        ],
      });
      expect.unreachable('Должна быть выброшена ошибка');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainException);
      const de = err as DomainException;
      expect(de.code).toBe(ErrorCode.PROJECT_NODE_FIELDS_REQUIRED);
      expect(de.httpStatus).toBe(422);
      expect(de.details).toMatchObject({ folderName: 'Проблемная папка', fields: ['cf.f1'] });
    }
  });

  it('createAlwaysChildrenInTx создаёт вложенные always-папки без summary-события', async () => {
    const parentRow = {
      id: '00000000-0000-4000-8000-000000005001',
      projectId: P_ID,
      parentId: null,
      kindId: KIND_A,
      treeNodeId: 't_stage',
      name: 'Этап',
      order: 'a0',
      customFields: {},
    } as unknown as ProjectNodeRow;
    const h = makeHarness({ existing: [parentRow] });

    const created = await h.service.createAlwaysChildrenInTx(
      TX,
      ACTOR,
      P_ID,
      TREE,
      parentRow.id,
      't_stage',
    );
    expect(created.map((n) => n.name)).toEqual(['Автораздел']);
    expect(h.emitted.filter((e) => e.event === PROJECT_EVENTS.COMPOSITION_CREATED)).toHaveLength(0);
  });
});
