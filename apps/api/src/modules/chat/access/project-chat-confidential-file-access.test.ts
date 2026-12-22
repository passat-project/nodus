import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { LetterChatFileAccessRepository } from '../file-access/letter-chat-file-access.repository.js';
import { ProjectChatConfidentialFileAccess } from './project-chat-confidential-file-access.js';

/** Собирает ProjectChatConfidentialFileAccess с моками репозитория связей и ProjectReader. */
function buildAccess(opts?: {
  projectIds?: string[];
  projectIdsByFile?: Map<string, string[]>;
  states?: Map<string, { visibility: string }>;
}) {
  const repository = {
    projectIdsByFileId: vi.fn(async () => opts?.projectIds ?? []),
    projectIdsByFileIds: vi.fn(async () => opts?.projectIdsByFile ?? new Map()),
  };
  const projects = {
    knowledgeStates: vi.fn(async () => opts?.states ?? new Map()),
  };
  const access = new ProjectChatConfidentialFileAccess(
    repository as unknown as LetterChatFileAccessRepository,
    projects as unknown as ProjectReader,
  );
  return { access, repository, projects };
}

describe('ProjectChatConfidentialFileAccess', () => {
  it('объявляет статический и экземплярный маркер контекста для FileAccessRegistry', () => {
    const { access } = buildAccess();
    expect(ProjectChatConfidentialFileAccess.fileAccessContext).toBe('chat_project_confidential');
    expect(access.fileAccessContext).toBe('chat_project_confidential');
  });

  it('файл без проектных бесед не блокирует текст и возвращает null из check', async () => {
    const { access, projects } = buildAccess({ projectIds: [] });
    await expect(access.isTextDenied('file-1')).resolves.toBe(false);
    await expect(access.check('file-1')).resolves.toBeNull();
    expect(projects.knowledgeStates).not.toHaveBeenCalled();
  });

  it('открытый проект (visibility=open) разрешает текст и возвращает null из check', async () => {
    const tx = { marker: 'tx' } as unknown as TransactionClient;
    const { access, repository, projects } = buildAccess({
      projectIds: ['proj-open'],
      states: new Map([['proj-open', { visibility: 'open' }]]),
    });

    await expect(access.isTextDenied('file-open', tx)).resolves.toBe(false);
    await expect(access.check('file-open')).resolves.toBeNull();
    expect(repository.projectIdsByFileId).toHaveBeenCalledWith('file-open', tx);
    expect(projects.knowledgeStates).toHaveBeenCalledWith(['proj-open'], tx);
  });

  it('секретный или отсутствующий проект поднимает textDenied=true (fail-closed)', async () => {
    const secret = buildAccess({
      projectIds: ['proj-open', 'proj-secret'],
      states: new Map([
        ['proj-open', { visibility: 'open' }],
        ['proj-secret', { visibility: 'secret' }],
      ]),
    });
    await expect(secret.access.isTextDenied('file-secret')).resolves.toBe(true);
    await expect(secret.access.check('file-secret')).resolves.toEqual({
      canView: false,
      canEdit: false,
      textDenied: true,
    });

    const missing = buildAccess({
      projectIds: ['proj-missing'],
      states: new Map(),
    });
    await expect(missing.access.isTextDenied('file-missing')).resolves.toBe(true);
    await expect(missing.access.check('file-missing')).resolves.toEqual({
      canView: false,
      canEdit: false,
      textDenied: true,
    });
  });

  it('textDeniedFileIds батчево проверяет файлы одним запросом projectIdsByFileIds + knowledgeStates', async () => {
    const tx = { marker: 'tx' } as unknown as TransactionClient;
    const empty = buildAccess();
    await expect(empty.access.textDeniedFileIds([], tx)).resolves.toEqual(new Set());
    expect(empty.repository.projectIdsByFileIds).not.toHaveBeenCalled();

    const { access, repository, projects } = buildAccess({
      projectIdsByFile: new Map([
        ['file-open', ['proj-open']],
        ['file-secret', ['proj-open', 'proj-secret']],
        ['file-missing', ['proj-missing']],
      ]),
      states: new Map([
        ['proj-open', { visibility: 'open' }],
        ['proj-secret', { visibility: 'secret' }],
      ]),
    });

    const denied = await access.textDeniedFileIds(
      ['file-open', 'file-secret', 'file-missing', 'file-none'],
      tx,
    );
    expect(denied).toEqual(new Set(['file-secret', 'file-missing']));
    expect(repository.projectIdsByFileIds).toHaveBeenCalledTimes(1);
    expect(repository.projectIdsByFileIds).toHaveBeenCalledWith(
      ['file-open', 'file-secret', 'file-missing', 'file-none'],
      tx,
    );
    expect(projects.knowledgeStates).toHaveBeenCalledTimes(1);
    expect(projects.knowledgeStates).toHaveBeenCalledWith(
      ['proj-open', 'proj-secret', 'proj-missing'],
      tx,
    );
  });
});
