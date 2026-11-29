import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { NodeStepTarget, ProjectStepTarget } from './project-step-target.provider.js';

/** Цели шагов кнопок проекта и папки (#634): значения атрибутов пишет
 *  штатный писатель (проект — `writeProject`, папка — `writeNode` с проектом
 *  узла), срок/приоритет — отказ, пустые значения — без записи. */

const PROJECT = '21000000-0000-4000-8000-000000000041';
const NODE = '21000000-0000-4000-8000-000000000042';
const FIELD = '35560000-0000-4000-8000-000000000041';
const OTHER_FIELD = '35560000-0000-4000-8000-000000000042';
const ACTOR = '00000000-0000-4000-8000-000000000043';

function setup(node: { id: string; projectId: string } | null = { id: NODE, projectId: PROJECT }) {
  const writer = {
    writeProject: vi.fn(async () => true),
    writeNode: vi.fn(async () => true),
  };
  const nodes = { findById: vi.fn(async () => node) };
  const project = new ProjectStepTarget(writer as never);
  const folder = new NodeStepTarget(writer as never, nodes as never);
  return { project, folder, writer, nodes };
}

const by = { actorId: ACTOR };

describe('ProjectStepTarget: запись полей шага (#634)', () => {
  it('каждый атрибут пишет писатель проекта от имени нажавшего', async () => {
    const kit = setup();
    await kit.project.writeFields(
      {} as never,
      PROJECT,
      { customFields: { [FIELD]: 'П-1', [OTHER_FIELD]: null } },
      by,
    );
    expect(kit.writer.writeProject).toHaveBeenCalledTimes(2);
    expect(kit.writer.writeProject).toHaveBeenNthCalledWith(1, {}, ACTOR, PROJECT, FIELD, 'П-1');
    expect(kit.writer.writeProject).toHaveBeenNthCalledWith(
      2,
      {},
      ACTOR,
      PROJECT,
      OTHER_FIELD,
      null,
    );
  });

  it('пустые значения — писатель не зовётся', async () => {
    const kit = setup();
    await kit.project.writeFields({} as never, PROJECT, {}, by);
    await kit.project.writeFields({} as never, PROJECT, { customFields: {} }, by);
    expect(kit.writer.writeProject).not.toHaveBeenCalled();
  });

  it('срок и приоритет у проекта отсутствуют — 422 VALIDATION_FAILED', async () => {
    const kit = setup();
    await expect(
      kit.project.writeFields({} as never, PROJECT, { deadline: null }, by),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    await expect(
      kit.project.writeFields({} as never, PROJECT, { priority: 'urgent' }, by),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(kit.writer.writeProject).not.toHaveBeenCalled();
  });
});

describe('NodeStepTarget: запись полей шага (#634)', () => {
  it('атрибуты папки пишет писатель папки парой «проект + узел»', async () => {
    const kit = setup();
    await kit.folder.writeFields({} as never, NODE, { customFields: { [FIELD]: 3 } }, by);
    expect(kit.nodes.findById).toHaveBeenCalledWith(NODE, {});
    expect(kit.writer.writeNode).toHaveBeenCalledWith({}, ACTOR, PROJECT, NODE, FIELD, 3);
  });

  it('нет узла — писать нечего', async () => {
    const kit = setup(null);
    await kit.folder.writeFields({} as never, NODE, { customFields: { [FIELD]: 3 } }, by);
    expect(kit.writer.writeNode).not.toHaveBeenCalled();
  });

  it('пустые значения — ни узла, ни писателя', async () => {
    const kit = setup();
    await kit.folder.writeFields({} as never, NODE, {}, by);
    expect(kit.nodes.findById).not.toHaveBeenCalled();
    expect(kit.writer.writeNode).not.toHaveBeenCalled();
  });

  it('срок и приоритет у папки отсутствуют — 422 VALIDATION_FAILED', async () => {
    const kit = setup();
    await expect(
      kit.folder.writeFields({} as never, NODE, { priority: 'low' }, by),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(kit.writer.writeNode).not.toHaveBeenCalled();
  });
});
