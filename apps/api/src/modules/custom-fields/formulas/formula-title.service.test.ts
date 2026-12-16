import type { FormulaNode } from '@nodus/contracts';
import { evaluate } from '@nodus/formula-engine';
import { describe, expect, it, vi } from 'vitest';

import type { FormulaRecordData } from '../ports/record-values.port.js';
import { FormulaTitleService } from './formula-title.service.js';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const DEPT_1 = '22222222-2222-4222-8222-222222222222';
const SECRET_PROJ = '33333333-3333-4333-8333-333333333333';
const FIELD_DEPT = '44444444-4444-4444-8444-444444444444';
const FIELD_COUNTER = '55555555-5555-4555-8555-555555555555';
const FIELD_PROJ = '66666666-6666-4666-8666-666666666666';
const FIELD_REG_ROW = '77777777-7777-4777-8777-777777777777';
const REG_ROW_ID = '88888888-8888-4888-8888-888888888888';

const actor = { id: USER_1, permissions: [] };

/** Собирает FormulaTitleService на реальном движке evaluate и моках репозиториев. */
function makeService(opts?: {
  refs?: Array<{ kind: string; id: string; name: string | null }>;
  users?: Array<{ id: string; displayName: string }>;
}) {
  const byId = new Map([
    [FIELD_DEPT, { id: FIELD_DEPT, number: 1, type: 'department' }],
    [FIELD_COUNTER, { id: FIELD_COUNTER, number: 2, type: 'counter' }],
    [FIELD_PROJ, { id: FIELD_PROJ, number: 3, type: 'project' }],
    [FIELD_REG_ROW, { id: FIELD_REG_ROW, number: 4, type: 'registry_row' }],
  ]);
  const snapshot = { byId, byNumber: new Map(), meta: {}, bindingFormulas: new Map() };
  const meta = { snapshot: vi.fn().mockResolvedValue(snapshot) };
  const context = {
    build: vi.fn().mockImplementation(async ({ hostData }: { hostData: FormulaRecordData }) => ({
      overflowed: false,
      resolver: {
        single: (source: { kind: string }) =>
          source.kind === 'self'
            ? {
                value: (num: number) => {
                  const match = [...byId.values()].find((d) => d.number === num);
                  return match ? (hostData.values[match.id] ?? null) : null;
                },
                system: (key: string) => hostData.system[key] ?? null,
              }
            : null,
        select: () => [],
      },
    })),
  };
  const hydrator = { hydrate: vi.fn().mockResolvedValue(opts?.refs ?? []) };
  const users = { findRefs: vi.fn().mockResolvedValue(opts?.users ?? []) };
  const engine = { evaluate };
  const service = new FormulaTitleService(
    engine as never,
    meta as never,
    context as never,
    hydrator as never,
    users as never,
  );
  return { service, context, hydrator };
}

const baseHost = (over: Partial<FormulaRecordData> = {}): FormulaRecordData => ({
  kind: 'task',
  id: '77777777-7777-4777-8777-777777777777',
  values: { [FIELD_DEPT]: DEPT_1, [FIELD_COUNTER]: 'ПЕР-2026-014' },
  system: { number: 482, creator: USER_1, assignee: USER_1 },
  projectId: null,
  parentId: null,
  nodeId: null,
  placeId: null,
  confidential: false,
  ...over,
});

describe('FormulaTitleService (#437)', () => {
  it('склеивает текст, счётчик, системный номер, ФИО постановщика и название подразделения', async () => {
    const { service } = makeService({
      users: [{ id: USER_1, displayName: 'Иванов А.С.' }],
      refs: [{ kind: 'department', id: DEPT_1, name: 'Отдел АР' }],
    });
    const ast: FormulaNode = {
      kind: 'op',
      op: 'concat',
      args: [
        { kind: 'field', source: { kind: 'self' }, number: 2 },
        { kind: 'literal', value: ' — ' },
        { kind: 'system', source: { kind: 'self' }, entity: 'task', key: 'creator' },
        { kind: 'literal', value: ' (' },
        { kind: 'field', source: { kind: 'self' }, number: 1 },
        { kind: 'literal', value: ')' },
      ],
    };
    const title = await service.evaluateTitle({
      ast,
      hostKind: 'task',
      hostData: baseHost(),
      actor,
    });
    expect(title).toBe('ПЕР-2026-014 — Иванов А.С. (Отдел АР)');
  });

  it('невидимая ссылка (name: null) не протекает UUID-ом и не оставляет висячий тире', async () => {
    const { service } = makeService({
      users: [{ id: USER_1, displayName: 'Иванов А.С.' }],
      refs: [{ kind: 'project', id: SECRET_PROJ, name: null }],
    });
    const ast: FormulaNode = {
      kind: 'op',
      op: 'concat',
      args: [
        { kind: 'literal', value: 'Переработка №' },
        { kind: 'system', source: { kind: 'self' }, entity: 'task', key: 'number' },
        { kind: 'literal', value: '—' },
        { kind: 'field', source: { kind: 'self' }, number: 3 },
      ],
    };
    const title = await service.evaluateTitle({
      ast,
      hostKind: 'task',
      hostData: baseHost({ values: { [FIELD_PROJ]: SECRET_PROJ } }),
      actor,
    });
    expect(title).toBe('Переработка №482');
    expect(title).not.toContain(SECRET_PROJ);
  });

  it('возвращает null при пустом результате формулы (чтобы сработал фолбэк)', async () => {
    const { service } = makeService();
    const ast: FormulaNode = { kind: 'literal', value: '   ' };
    const title = await service.evaluateTitle({
      ast,
      hostKind: 'task',
      hostData: baseHost(),
      actor,
    });
    expect(title).toBeNull();
  });

  it('гидрирует ссылку registry_row в читаемый заголовок строки вместо UUID (BIZ-13)', async () => {
    const { service } = makeService({
      refs: [{ kind: 'registry_row', id: REG_ROW_ID, name: 'Договор №42' }],
    });
    const ast: FormulaNode = {
      kind: 'field',
      source: { kind: 'self' },
      number: 4,
    };
    const title = await service.evaluateTitle({
      ast,
      hostKind: 'task',
      hostData: baseHost({ values: { [FIELD_REG_ROW]: REG_ROW_ID } }),
      actor,
    });
    expect(title).toBe('Договор №42');
  });

  it('сохраняет UUID ссылочного поля при обращении через ref_field ({Ссылка · Поле}, #1616)', async () => {
    const { service, context } = makeService({
      refs: [{ kind: 'project', id: SECRET_PROJ, name: 'ЖК Солнечный' }],
    });
    const ast: FormulaNode = {
      kind: 'system',
      source: { kind: 'ref_field', field: 3 },
      entity: 'project',
      key: 'name',
    };
    await service.evaluateTitle({
      ast,
      hostKind: 'task',
      hostData: baseHost({ values: { [FIELD_PROJ]: SECRET_PROJ } }),
      actor,
    });
    const passedHost = context.build.mock.calls[0]?.[0]?.hostData as FormulaRecordData;
    expect(passedHost.values[FIELD_PROJ]).toBe(SECRET_PROJ);
  });
});
