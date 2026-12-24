import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { ProjectChatReaderProvider } from './project-chat-reader.provider.js';
import type { ProjectActor } from './project-reader.port.js';
import { ProjectReaderProvider } from './project-reader.provider.js';

const PROJECT_ID = '00000000-0000-4000-8000-000000000001';
const NODE_ID = '00000000-0000-4000-8000-000000000002';
const MEMBER_ID = '00000000-0000-4000-8000-0000000000a1';
const OUTSIDER_ID = '00000000-0000-4000-8000-0000000000a2';

const actor: ProjectActor = { id: MEMBER_ID, permissions: [] };

/** Собирает провайдеры чтения проектов с управляемым состоянием флага `projects`. */
function makeProviders(enabled: boolean) {
  const projects = {
    findById: vi.fn(async () => ({
      id: PROJECT_ID,
      typeId: 't-1',
      name: 'Проект Альфа',
      visibility: 'secret',
      status: 'active',
      type: { id: 't-1', name: 'Строительство' },
    })),
    refsByIds: vi.fn(async () => [
      {
        id: PROJECT_ID,
        typeId: 't-1',
        values: {},
        name: 'Проект Альфа',
        color: 'blue',
        visibility: 'secret',
      },
    ]),
    participantProjectIds: vi.fn(async () => [PROJECT_ID]),
    openProjectIds: vi.fn(async () => []),
    secretProjectIds: vi.fn(async () => [PROJECT_ID]),
  };
  const projectTypes = {};
  const participants = {
    rowsOfProject: vi.fn(async () => [{ userId: MEMBER_ID, source: 'member' }]),
  };
  const nodes = {
    findById: vi.fn(async () => ({ id: NODE_ID, projectId: PROJECT_ID })),
  };
  const featureFlags = {
    isEnabled: vi.fn(async () => enabled),
  };
  const moduleRef = {
    get: vi.fn(() => ({
      stateFor: vi.fn(async () => new Map()),
    })),
  };

  const reader = new ProjectReaderProvider(
    projects as never,
    projectTypes as never,
    participants as never,
    nodes as never,
    featureFlags as never,
    moduleRef as never,
  );

  const chatReader = new ProjectChatReaderProvider(
    reader,
    {} as never,
    projects as never,
    nodes as never,
    featureFlags as never,
  );

  return { reader, chatReader, projects, participants, featureFlags };
}

describe('ProjectReaderProvider и ProjectChatReaderProvider при выключенном флаге projects', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('assertTaskProjectVisible, assertProjectAttachable и assertNodeAllowed отклоняют вызовы fail-closed', async () => {
    const { reader } = makeProviders(false);

    await expect(reader.assertTaskProjectVisible(actor, PROJECT_ID)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    await expect(reader.assertProjectAttachable(PROJECT_ID)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    await expect(reader.assertNodeAllowed(PROJECT_ID, NODE_ID)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });

  it('visibilityOf и assertMembersAllowed сохраняют изоляцию секретных проектов независимо от флага', async () => {
    const { reader, projects } = makeProviders(false);

    await expect(reader.visibilityOf(PROJECT_ID)).resolves.toBe('secret');
    projects.findById.mockResolvedValueOnce(null as never);
    await expect(reader.visibilityOf(PROJECT_ID)).resolves.toBeNull();

    // Участник секретного проекта проходит, посторонний отклоняется.
    await expect(reader.assertMembersAllowed(PROJECT_ID, [MEMBER_ID])).resolves.toBeUndefined();
    await expect(reader.assertMembersAllowed(PROJECT_ID, [OUTSIDER_ID])).rejects.toMatchObject({
      code: ErrorCode.PROJECT_TASK_MEMBERS_INVALID,
    });
  });

  it('ProjectChatReaderProvider.projectTitleForChat возвращает null при выключенном флаге и имя при включённом', async () => {
    const disabled = makeProviders(false);
    await expect(disabled.chatReader.projectTitleForChat(PROJECT_ID)).resolves.toBeNull();

    const enabled = makeProviders(true);
    await expect(enabled.chatReader.projectTitleForChat(PROJECT_ID)).resolves.toBe('Проект Альфа');
  });
});
