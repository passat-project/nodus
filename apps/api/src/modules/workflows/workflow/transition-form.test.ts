import { describe, expect, it } from 'vitest';
import { effectiveWindowSections } from '@nodus/contracts';

import { checkFormInput, parseForm } from './transition-form.js';
import { parseRules } from './transition-rules.js';

const sectionsOf = (form: unknown, validators: unknown[] = []) =>
  effectiveWindowSections(parseForm(form), parseRules({ validators }));

describe('окно перехода на сервере (#380)', () => {
  it('parseForm: {} — выключенное окно; неизвестный вид — ошибка', () => {
    expect(parseForm({})).toEqual({ enabled: false, sections: [] });
    expect(() => parseForm({ enabled: true, sections: [{ kind: 'questions' }] })).toThrow();
  });

  it('parseForm (#496, I-P1): неизвестные свойства поля и виды оформления пропускаются', () => {
    const form = parseForm({
      enabled: true,
      sections: [
        {
          kind: 'fields',
          fields: [
            'deadline',
            { key: 'description', width: 'half', future: true },
            { kind: 'heading', id: 'dabcdef1', text: 'Кому и что', color: 'red' },
            { kind: 'divider', id: 'dabcdef2' },
          ],
        },
      ],
    });
    expect(form.sections).toEqual([
      {
        kind: 'fields',
        fields: [
          'deadline',
          { key: 'description', width: 'half' },
          { kind: 'heading', id: 'dabcdef1', text: 'Кому и что' },
        ],
      },
    ]);
  });

  it('parseForm (#496, I-P1): негодные замки — ошибка, годные читаются', () => {
    const base = { enabled: true, sections: [{ kind: 'fields', fields: ['deadline'] }] };
    expect(() => parseForm({ ...base, locks: [{ key: 'deadline' }] })).toThrow();
    expect(() =>
      parseForm({
        ...base,
        locks: [
          { key: 'deadline', editors: 'none' },
          { key: 'deadline', editors: 'owners' },
        ],
      }),
    ).toThrow();
    expect(parseForm({ ...base, locks: [{ key: 'deadline', editors: 'owners' }] }).locks).toEqual([
      { key: 'deadline', editors: 'owners' },
    ]);
  });

  it('поля письма (#463): ключи ввода окна резолюции сверяются с полями окна', () => {
    const sections = sectionsOf({
      enabled: true,
      sections: [{ kind: 'fields', fields: ['resolution', 'executor', 'project', 'readers'] }],
    });
    const input = {
      fields: {
        resolution: 'Подготовить ответ',
        executorId: '00000000-0000-4000-8000-000000000001',
        projectId: null,
        readerIds: [],
      },
    };
    expect(checkFormInput(sections, input as never).unexpected).toEqual([]);
    expect(
      checkFormInput(sections, {
        fields: { addresseeId: '00000000-0000-4000-8000-000000000002' },
      } as never).unexpected,
    ).toEqual(['fields.addresseeId']);
  });

  it('шаги окна: ввод только в шаги этой кнопки, чужой stepId — лишний (#1109)', () => {
    const sections = sectionsOf({ enabled: true, sections: [] });
    const allowed = new Set(['step-1']);
    expect(
      checkFormInput(sections, { steps: { 'step-1': {}, 'step-2': {} } } as never, allowed)
        .unexpected,
    ).toEqual(['steps.step-2']);
    expect(
      checkFormInput(sections, { steps: { 'step-1': {} } } as never, allowed).unexpected,
    ).toEqual([]);
    // Без списка шагов (личное окно сбора) любой steps — лишний.
    expect(
      checkFormInput(sections, { steps: { 'step-1': {} } } as never, new Set()).unexpected,
    ).toEqual(['steps.step-1']);
  });

  it('обязательная причина отсутствует — missing', () => {
    const sections = sectionsOf({
      enabled: true,
      sections: [{ kind: 'comment', label: 'Причина', required: true }],
    });
    expect(checkFormInput(sections, {})).toEqual({ missing: ['comment'], unexpected: [] });
    expect(checkFormInput(sections, { comment: 'Согласование' }).missing).toEqual([]);
  });

  it('parseForm (#2090): legacy result_messages удаляется; без result подставляется result', () => {
    const withResult = parseForm({
      enabled: true,
      sections: [
        { kind: 'result' },
        { kind: 'result_files', label: 'Файлы итога' },
        { kind: 'result_messages', required: false },
      ],
    });
    expect(withResult.sections).toEqual([
      { kind: 'result' },
      { kind: 'result_files', label: 'Файлы итога' },
    ]);

    const onlyMessages = parseForm({
      enabled: true,
      sections: [{ kind: 'result_messages', required: true }],
    });
    expect(onlyMessages.sections).toEqual([{ kind: 'result' }]);
  });

  it('раздел не настроен и гейта нет — ввод лишний', () => {
    const sections = sectionsOf({ enabled: false, sections: [] });
    expect(checkFormInput(sections, { comment: 'x' }).unexpected).toEqual(['comment']);
    expect(
      checkFormInput(sections, { result: { text: 'итог', messageIds: [] } }).unexpected,
    ).toEqual(['result']);
  });

  it('поля — только из раздела fields', () => {
    const sections = sectionsOf({
      enabled: true,
      sections: [{ kind: 'fields', fields: ['deadline'] }],
    });
    expect(
      checkFormInput(sections, { fields: { deadline: '2026-10-25T12:00:00.000Z' } }).unexpected,
    ).toEqual([]);
    expect(checkFormInput(sections, { fields: { description: 'x' } }).unexpected).toEqual([
      'fields.description',
    ]);
  });

  it('итог разрешён любым из разделов result/result_files', () => {
    for (const kind of ['result', 'result_files'] as const) {
      const section = kind === 'result' ? { kind } : { kind, label: 'Акт' };
      const sections = sectionsOf({ enabled: true, sections: [section] });
      expect(
        checkFormInput(sections, { result: { text: 'итог', messageIds: [] } }).unexpected,
      ).toEqual([]);
    }
  });

  it('гейт result_files даёт раздел без настройки окна', () => {
    const sections = sectionsOf({}, [{ kind: 'result_files', min: 1 }]);
    expect(sections.map((s) => s.kind)).toEqual(['result_files']);
  });

  it('разделы исходящего письма (#464): delivery_mail, delivery_other, confirm_actor', () => {
    const mailSections = sectionsOf({
      enabled: true,
      sections: [{ kind: 'delivery_mail' }],
    });
    expect(checkFormInput(mailSections, {}).missing).toEqual(['delivery_mail']);
    expect(
      checkFormInput(mailSections, {
        deliveryMail: { to: ['a@b.by'], subject: 'S', body: 'B', attachmentIds: [] },
      }),
    ).toEqual({ missing: [], unexpected: [] });

    const otherSections = sectionsOf({
      enabled: true,
      sections: [{ kind: 'delivery_other' }],
    });
    expect(checkFormInput(otherSections, {}).missing).toEqual(['delivery_other']);
    expect(
      checkFormInput(otherSections, {
        deliveryOther: { sendMethodId: crypto.randomUUID(), sentAt: '2026-12-01' },
      }),
    ).toEqual({ missing: [], unexpected: [] });

    const confirmSections = sectionsOf({
      enabled: true,
      sections: [{ kind: 'confirm_actor' }],
    });
    expect(checkFormInput(confirmSections, {}).missing).toEqual(['confirm_actor']);
    expect(
      checkFormInput(confirmSections, {
        confirmActor: { method: 'paper' },
      }),
    ).toEqual({ missing: [], unexpected: [] });
  });

  it('раздельно проверяет projectComposition.folders и workOverrides по секциям окна (#468 security)', () => {
    const folderPayload = {
      folders: [
        {
          tempId: 'f1',
          treeNodeId: 'stage',
          kindId: crypto.randomUUID(),
          name: 'С',
        },
      ],
    };
    const worksPayload = {
      folders: [],
      workOverrides: [{ cardId: 'c1', assigneeId: crypto.randomUUID() }],
    };

    // Только `project_composition` / `folder_tree_preview`: папки можно, workOverrides — unexpected.
    const onlyFolders = sectionsOf({ enabled: true, sections: [{ kind: 'folder_tree_preview' }] });
    expect(checkFormInput(onlyFolders, { projectComposition: folderPayload }).unexpected).toEqual(
      [],
    );
    expect(checkFormInput(onlyFolders, { projectComposition: worksPayload }).unexpected).toEqual([
      'projectComposition.workOverrides',
    ]);

    // Только `starter_works`: workOverrides можно, папки — unexpected.
    const onlyWorks = sectionsOf({ enabled: true, sections: [{ kind: 'starter_works' }] });
    expect(checkFormInput(onlyWorks, { projectComposition: worksPayload }).unexpected).toEqual([]);
    expect(checkFormInput(onlyWorks, { projectComposition: folderPayload }).unexpected).toEqual([
      'projectComposition.folders',
    ]);

    // Ни одной секции структуры — весь projectComposition unexpected.
    const none = sectionsOf({ enabled: true, sections: [{ kind: 'comment', required: false }] });
    expect(checkFormInput(none, { projectComposition: folderPayload }).unexpected).toEqual([
      'projectComposition',
    ]);
  });
});
