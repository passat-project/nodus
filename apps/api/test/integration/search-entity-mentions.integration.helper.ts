import { randomUUID } from 'node:crypto';
import {
  SYSTEM_FIELD_IDS,
  type AuthUser,
  type SearchRequest,
  type SearchResponse,
  type SearchSourceType,
} from '@nodus/contracts';
import { expect } from 'vitest';

import type { PrismaService } from '../../src/core/database/prisma.service.js';
import type { SearchIndexService } from '../../src/modules/search/search-index.service.js';
import type { SearchService } from '../../src/modules/search/search.service.js';

export interface SearchEntityMentionsScenarioArgs {
  prisma: PrismaService;
  index: SearchIndexService;
  search: SearchService;
  alice: AuthUser;
  bob: AuthUser;
  carol: AuthUser;
  runTag: string;
  openProjectId: string;
  secretProjectId: string;
  openTaskId: string;
  run: (
    actor: AuthUser,
    request: Partial<SearchRequest> & { q: string },
  ) => Promise<SearchResponse>;
  idsOf: (response: SearchResponse, type?: SearchSourceType) => string[];
}

/**
 * Интеграционный сценарий Пакета 3 (#1395):
 * 1) Индексация и поиск по безопасному кастомному атрибуту (`text`) + `matchedAttr`;
 * 2) Изоляция запрещённого ссылочного атрибута (`type: 'project'`) — секретный проект не утекает;
 * 3) Источник `project_node` (папки открытого и секретного проектов, видимость, архивация);
 * 4) `boostProjectId` (поднимает сущности видимого проекта; невидимый проект не оракул);
 * 5) `mentionSuggestions` (≤ 4 на группу, видимость, приоритет `projectId`).
 */
export async function runSearchEntityMentionsScenario(
  args: SearchEntityMentionsScenarioArgs,
): Promise<void> {
  const {
    prisma,
    index,
    search,
    alice,
    bob,
    carol,
    runTag,
    openProjectId,
    secretProjectId,
    openTaskId,
    run,
    idsOf,
  } = args;

  const textFieldId = randomUUID();
  const refFieldId = randomUUID();
  const nodeKindId = randomUUID();
  const openNodeId = randomUUID();
  const secretNodeId = randomUUID();
  const boostTaskOpenId = randomUUID();
  const boostTaskSecretId = randomUUID();
  const customCipher = `ШФР${runTag}`;
  const nodeCode = `КОД${runTag}`;
  const boostWord = `бст${runTag}х`;

  try {
    // Убеждаемся, что секретный проект активен (предыдущий тест мог его заархивировать).
    await prisma.project.update({
      where: { id: secretProjectId },
      data: { status: 'active', archivedAt: null },
    });
    await index.indexIds('project', [secretProjectId]);

    const maxFieldNum =
      (await prisma.fieldDefinition.aggregate({ _max: { number: true } }))._max.number ?? 100;
    await prisma.fieldDefinition.create({
      data: {
        id: textFieldId,
        number: maxFieldNum + 1,
        name: `Шифр комплекта ${runTag}`,
        type: 'text',
        settings: {},
      },
    });
    await prisma.fieldDefinition.create({
      data: {
        id: refFieldId,
        number: maxFieldNum + 2,
        name: `Связанный секретный проект ${runTag}`,
        type: 'project',
        settings: {},
      },
    });

    // Обновляем открытую задачу: добавляем безопасный text-атрибут и запрещённый project-атрибут.
    await prisma.task.update({
      where: { id: openTaskId },
      data: {
        customFields: {
          [textFieldId]: customCipher,
          [refFieldId]: secretProjectId,
        },
      },
    });
    await index.indexIds('task', [openTaskId]);

    // 1. Поиск по безопасному кастомному атрибуту находит задачу и возвращает matchedAttr.
    const attrSearch = await run(alice, { q: customCipher, types: ['task'] });
    expect(idsOf(attrSearch, 'task')).toContain(openTaskId);
    const taskHit = attrSearch.items.find((i) => i.id === openTaskId);
    expect(taskHit?.matchedAttr).toEqual({
      label: `Шифр комплекта ${runTag}`,
      value: customCipher,
    });

    // 2. Ссылочный атрибут `type: 'project'` НЕ индексируется (нет утечки секретного проекта).
    const leakSearch = await run(alice, { q: secretProjectId, types: ['task'] });
    expect(idsOf(leakSearch, 'task')).not.toContain(openTaskId);

    // 3. Папки структуры проекта (`project_node`): открытая видна всем, секретная — только участнику.
    await prisma.nodeKind.create({
      data: {
        id: nodeKindId,
        name: `Раздел ${runTag}`,
        icon: 'folder',
        color: 'blue',
      },
    });
    await prisma.projectNode.create({
      data: {
        id: openNodeId,
        projectId: openProjectId,
        kindId: nodeKindId,
        name: `Корпус открытый ${runTag}`,
        order: 'a0',
        customFields: { [SYSTEM_FIELD_IDS.nodeCode]: nodeCode },
      },
    });
    await prisma.projectNode.create({
      data: {
        id: secretNodeId,
        projectId: secretProjectId,
        kindId: nodeKindId,
        name: `Корпус секретный ${runTag}`,
        order: 'a0',
        customFields: {},
      },
    });
    await index.indexIds('project_node', [openNodeId, secretNodeId]);

    const openNodeByCode = await run(alice, { q: nodeCode, types: ['project_node'] });
    expect(idsOf(openNodeByCode, 'project_node')).toEqual([openNodeId]);
    expect(openNodeByCode.items[0]?.type).toBe('project_node');

    // Секретную папку видит Bob (участник), но НЕ видит Carol.
    const bobSecretNodes = await run(bob, {
      q: `Корпус секретный ${runTag}`,
      types: ['project_node'],
    });
    expect(idsOf(bobSecretNodes, 'project_node')).toContain(secretNodeId);
    const carolSecretNodes = await run(carol, {
      q: `Корпус секретный ${runTag}`,
      types: ['project_node'],
    });
    expect(idsOf(carolSecretNodes, 'project_node')).not.toContain(secretNodeId);

    // 4. `boostProjectId`: Bob видит оба проекта (openProject и secretProject) — буст меняет 1-е место;
    //    для Carol секретный проект невидим — передача его в boostProjectId не оракул и не ломает выдачу.
    const sharedTaskFields = {
      typeId: randomUUID(),
      workflowId: randomUUID(),
      stageId: randomUUID(),
      systemState: 'open',
      stageOrder: 'a0',
      creatorId: bob.id,
      assigneeId: bob.id,
      title: `Задача ${boostWord}`,
    };
    await prisma.task.createMany({
      data: [
        { ...sharedTaskFields, id: boostTaskOpenId, projectId: openProjectId },
        { ...sharedTaskFields, id: boostTaskSecretId, projectId: secretProjectId },
      ],
    });
    await index.indexIds('task', [boostTaskOpenId, boostTaskSecretId]);

    const boostedSecret = await run(bob, {
      q: boostWord,
      types: ['task'],
      boostProjectId: secretProjectId,
    });
    expect(boostedSecret.items[0]?.id).toBe(boostTaskSecretId);

    const boostedOpen = await run(bob, {
      q: boostWord,
      types: ['task'],
      boostProjectId: openProjectId,
    });
    expect(boostedOpen.items[0]?.id).toBe(boostTaskOpenId);

    // Секретный проект, невидимый Carol, не раскрывает скрытую задачу и не роняет запрос.
    const carolWithSecretBoost = await run(carol, {
      q: boostWord,
      types: ['task'],
      boostProjectId: secretProjectId,
    });
    const carolBoostTaskIds = idsOf(carolWithSecretBoost, 'task');
    expect(carolBoostTaskIds).toContain(boostTaskOpenId);
    expect(carolBoostTaskIds).not.toContain(boostTaskSecretId);

    // Секретный проект и его папка помечены `confidential = true` (не уходят в `excludeConfidential=true`).
    const bobNoConfNodes = await run(bob, {
      q: `Корпус секретный ${runTag}`,
      types: ['project_node'],
      excludeConfidential: 'true' as unknown as boolean,
    });
    expect(idsOf(bobNoConfNodes, 'project_node')).not.toContain(secretNodeId);

    // 5. `mentionSuggestions`: группы ≤ 4, секретная папка не утекает Carol, `projectId` поднимает свои папки,
    //    а `onlyProject=true` сужает выдачу строго до видимого проекта (для скрытого — пусто).
    const carolSuggestions = await search.mentionSuggestions(carol, openProjectId);
    expect(carolSuggestions.groups.task.length).toBeLessThanOrEqual(4);
    expect(carolSuggestions.groups.letter.length).toBeLessThanOrEqual(4);
    expect(carolSuggestions.groups.project.length).toBeLessThanOrEqual(4);
    expect(carolSuggestions.groups.project_node.length).toBeLessThanOrEqual(4);
    expect(carolSuggestions.groups.project_node.some((n) => n.id === secretNodeId)).toBe(false);
    expect(carolSuggestions.groups.project_node[0]?.id).toBe(openNodeId);

    const carolStrictSecret = await search.mentionSuggestions(carol, secretProjectId, true);
    expect(carolStrictSecret.groups).toEqual({
      task: [],
      letter: [],
      project: [],
      project_node: [],
    });

    // Архивация проекта убирает его папки из индекса (tombstone через `indexNodesByProject`).
    await prisma.project.update({
      where: { id: secretProjectId },
      data: { status: 'archived', archivedAt: new Date() },
    });
    await index.indexNodesByProject(secretProjectId);
    const bobAfterArchive = await run(bob, {
      q: `Корпус секретный ${runTag}`,
      types: ['project_node'],
    });
    expect(idsOf(bobAfterArchive, 'project_node')).not.toContain(secretNodeId);
  } finally {
    await prisma.searchDocument.deleteMany({
      where: { sourceId: { in: [openNodeId, secretNodeId, boostTaskOpenId, boostTaskSecretId] } },
    });
    await prisma.task.deleteMany({ where: { id: { in: [boostTaskOpenId, boostTaskSecretId] } } });
    await prisma.projectNode.deleteMany({ where: { id: { in: [openNodeId, secretNodeId] } } });
    await prisma.nodeKind.deleteMany({ where: { id: nodeKindId } });
    await prisma.fieldDefinition.deleteMany({ where: { id: { in: [textFieldId, refFieldId] } } });
  }
}
