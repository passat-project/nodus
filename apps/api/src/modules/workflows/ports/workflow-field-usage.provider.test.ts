import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../../generated/prisma/client.js';
import { WorkflowFieldUsageProvider } from './workflow-field-usage.provider.js';

/**
 * Окно удаления атрибута (#631, #448): правило процесса — такое же место
 * использования, как окно кнопки. Запрос ищет ключ `cf.<uuid>` в событии
 * «поле изменилось», в условиях правила (предикат `field` и субъект
 * `ref_field`) и в записях шагов, включая вложенные «для каждой записи».
 * Проверяется текст SQL (живого Postgres в unit-тесте нет) и параметризация:
 * ключ уходит значением, а не склейкой строки.
 */

const FIELD = '11111111-1111-4111-8111-111111111111';
const KEY = `cf.${FIELD}`;

function make(rows: { id: string; name: string }[] = []) {
  const prisma = { $queryRaw: vi.fn(async () => rows) };
  const provider = new WorkflowFieldUsageProvider(prisma as never);
  return { provider, prisma };
}

/** Текст SQL и значения шаблона из единственного вызова `$queryRaw`. */
function sqlOf(prisma: { $queryRaw: ReturnType<typeof vi.fn> }) {
  const query = prisma.$queryRaw.mock.calls[0]![0] as Prisma.Sql;
  return { text: query.strings.join('?'), values: query.values as unknown[] };
}

describe('WorkflowFieldUsageProvider: правила как место использования (#448)', () => {
  it('событие «поле изменилось» правила — использование атрибута', async () => {
    const { provider, prisma } = make();
    await provider.workflowsUsingField(FIELD);
    const { text } = sqlOf(prisma);
    expect(text).toMatch(/jsonb_array_elements\(COALESCE\(w\.rules, '\[\]'::jsonb\)\) r/);
    expect(text).toMatch(/r->'event'->>'kind' = 'field_changed'/);
    expect(text).toMatch(/r->'event'->>'field' = \?/);
  });

  it('условия правила: предикат field и субъект ref_field', async () => {
    const { provider, prisma } = make();
    await provider.workflowsUsingField(FIELD);
    const { text } = sqlOf(prisma);
    expect(text).toMatch(/r->'conditions'/);
    expect(text).toMatch(/c->'query'->'subject'->>'field' = \?/);
    expect(text).toMatch(/c->'query'->'where'/);
  });

  it('записи шагов: writes[].field, включая вложенные «для каждой записи»', async () => {
    const { provider, prisma } = make();
    await provider.workflowsUsingField(FIELD);
    const { text } = sqlOf(prisma);
    // Шаги правила и шаги внутри for_each (единственный вложенный уровень схемы).
    expect(text).toMatch(/jsonb_array_elements\(COALESCE\(r->'steps', '\[\]'::jsonb\)\) s/);
    expect(text).toMatch(/jsonb_array_elements\(COALESCE\(f->'steps', '\[\]'::jsonb\)\) nested/);
    expect(text).toMatch(
      /jsonb_array_elements\(COALESCE\(steps\.step->'writes', '\[\]'::jsonb\)\) wr/,
    );
    expect(text).toMatch(/wr->>'field' = \?/);
  });

  it('условия шагов: субъект ref_field и предикаты field, вложенные тоже', async () => {
    const { provider, prisma } = make();
    await provider.workflowsUsingField(FIELD);
    const { text, values } = sqlOf(prisma);
    // Условие «если» шага — та же общая выборка #635: поле-ссылка субъекта…
    expect(text).toMatch(/steps\.step->'condition'->>'kind' = 'records'/);
    expect(text).toMatch(/steps\.step->'condition'->'query'->'subject'->>'field' = \?/);
    // …и предикаты field выборки шага (CTE шагов общий — вложенные видны).
    expect(text).toMatch(/COALESCE\(steps\.step->'condition'->'query'->'where', '\[\]'::jsonb\)/);
    expect(text).toMatch(/p->>'field' = \?/);
    expect(values.filter((value) => value === KEY).length).toBeGreaterThanOrEqual(3);
  });

  it('ключ атрибута — параметр запроса, а не склейка SQL', async () => {
    const { provider, prisma } = make();
    await provider.workflowsUsingField(FIELD);
    const { text, values } = sqlOf(prisma);
    expect(values).toContain(KEY);
    expect(text).not.toContain(KEY);
  });

  it('переходы не обязательны: правило попадает в выдачу без кнопок маршрута', async () => {
    const { provider, prisma } = make([{ id: 'w-1', name: 'Переработка' }]);
    await expect(provider.workflowsUsingField(FIELD)).resolves.toEqual([
      { id: 'w-1', name: 'Переработка' },
    ]);
    const { text } = sqlOf(prisma);
    // Переходы — внутри EXISTS по маршруту, а не JOIN: маршрут без переходов
    // с правилом всё равно перечисляется.
    expect(text).toMatch(/EXISTS \(\s*SELECT 1\s*FROM workflow_transitions t/);
    expect(text).toMatch(/t\.workflow_id = w\.id/);
    expect(text).not.toMatch(/JOIN workflow_transitions/);
  });

  it('фильтр по типу процесса остаётся: публикация спрашивает только свой маршрут', async () => {
    const { provider, prisma } = make();
    const TYPE = '22222222-2222-4222-8222-222222222222';
    await provider.workflowsUsingField(FIELD, { typeId: TYPE });
    const { text, values } = sqlOf(prisma);
    expect(text).toMatch(/se\.process_type_id = \?::uuid/);
    expect(values).toContain(TYPE);
    expect(text).toMatch(/w\.published_at IS NOT NULL/);
  });
});
