import { describe, expect, it } from 'vitest';

import { CatalogPlaceholderError, createCatalogRefs, resolveCatalogRefs } from './catalog-refs.js';

/** Стенд ссылок каталога (#463): свой маршрут письма, чужая кнопка — задачи. */
const refs = createCatalogRefs({
  workflowCode: 'letter.incoming',
  stages: new Map([['on_resolution', 'stage-on-resolution']]),
  transitions: new Map([['register', 'transition-register']]),
  templates: new Map([['task/instruction', 'template-instruction']]),
  types: new Map([['task', 'type-task']]),
  foreignTransition: async (workflowCode, code) =>
    workflowCode === 'task.default' && code === 'complete' ? 'transition-foreign' : null,
});

describe('ссылки каталога по кодам (#463)', () => {
  it('подменяет все четыре вида ссылок рекурсивно во вложенных шагах и условиях', async () => {
    const raw = {
      event: { kind: 'stage_reached', stageId: '@stage:on_resolution' },
      steps: [
        {
          kind: 'transition',
          to: {
            kind: 'button',
            typeId: '@type:task',
            transitionId: '@transition:task.default/complete',
          },
          nested: [{ deep: { templateId: '@template:task/instruction' } }],
          own: '@transition:register',
        },
      ],
    };

    const resolved = await resolveCatalogRefs(raw, refs);

    expect(resolved.event.stageId).toBe('stage-on-resolution');
    expect(resolved.steps[0]!.to).toEqual({
      kind: 'button',
      typeId: 'type-task',
      transitionId: 'transition-foreign',
    });
    expect(resolved.steps[0]!.nested[0]!.deep.templateId).toBe('template-instruction');
    expect(resolved.steps[0]!.own).toBe('transition-register');
    // Исходные данные не мутируются: каталог — константы кода.
    expect(raw.steps[0]!.own).toBe('@transition:register');
    expect(raw.steps[0]!.to.transitionId).toBe('@transition:task.default/complete');
  });

  it('подменяет ссылку на тип и стадию в общей выборке условия', async () => {
    const raw = {
      kind: 'records',
      query: {
        subject: { kind: 'self' },
        quantifier: 'any',
        where: [{ kind: 'type_is', typeId: '@type:task' }],
      },
    };
    const resolved = await resolveCatalogRefs(raw, refs);
    expect(resolved.query.where[0]).toEqual({ kind: 'type_is', typeId: 'type-task' });
  });

  it('обычные строки не трогает: название, ключ атрибута, текст', async () => {
    const raw = { name: 'Завершить', field: 'cf.6f1c4a2e', text: '@почта', id: 'plain' };
    await expect(resolveCatalogRefs(raw, refs)).resolves.toEqual(raw);
  });

  it('неизвестный код стадии — ошибка засева с понятным текстом', async () => {
    const error = await resolveCatalogRefs({ stageId: '@stage:missing' }, refs).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(CatalogPlaceholderError);
    expect((error as Error).message).toContain('@stage:missing');
    expect((error as Error).message).toContain('стадия не найдена');
  });

  it('неизвестная кнопка чужого маршрута — ошибка', async () => {
    await expect(
      resolveCatalogRefs({ transitionId: '@transition:task.default/missing' }, refs),
    ).rejects.toThrow(/@transition:task\.default\/missing — кнопка не найдена или в архиве/);
  });

  it('незасеянный шаблон и тип — ошибки', async () => {
    await expect(resolveCatalogRefs('@template:task/missing', refs)).rejects.toThrow(
      /шаблон задачи не засеян/,
    );
    await expect(resolveCatalogRefs('@type:letter-incoming', refs)).rejects.toThrow(
      /тип процесса не засеян/,
    );
  });

  it('неразобранная ссылка и лишний код — ошибки, а не тихий пропуск', async () => {
    await expect(resolveCatalogRefs('@stage:', refs)).rejects.toThrow(/ссылка не разобрана/);
    await expect(resolveCatalogRefs('@type:task/x', refs)).rejects.toThrow(/лишний код/);
    await expect(resolveCatalogRefs('@template:task', refs)).rejects.toThrow(/нужен код типа/);
    await expect(resolveCatalogRefs('@action:task.kit', refs)).rejects.toThrow(
      /нужен код маршрута/,
    );
    await expect(resolveCatalogRefs('@dict_item:set-mark', refs)).rejects.toThrow(
      /нужен код справочника/,
    );
  });
});
