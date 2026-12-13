// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition, CustomFieldRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { InviteAttributesSection } from './invite-attributes-section.js';

/**
 * #815: в форме приглашения — только обязательные кастомные атрибуты;
 * необязательные определения не рендерятся. Загрузка и ошибка реестра
 * показываются в этой же секции с повтором.
 */

const REQUIRED_ID = '00000000-0000-4000-9000-000000000031';
const OPTIONAL_ID = '00000000-0000-4000-9000-000000000032';

function field(id: string, name: string, requiredOnInvite: boolean): CustomFieldDefinition {
  return {
    id,
    number: 200,
    type: 'text',
    name,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: true,
    },
    requiredOnInvite,
    sortOrder: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

function renderSection(overrides: {
  definitions?: CustomFieldDefinition[];
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
}) {
  return render(
    <InviteAttributesSection
      definitions={overrides.definitions ?? []}
      values={{}}
      refs={[] as CustomFieldRef[]}
      errors={{}}
      loading={overrides.loading ?? false}
      error={overrides.error ?? false}
      onRetry={overrides.onRetry ?? vi.fn()}
      onCommit={vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe('InviteAttributesSection (#815)', () => {
  it('показывает только обязательные атрибуты', () => {
    renderSection({
      definitions: [
        field(REQUIRED_ID, 'Обязательная должность', true),
        field(OPTIONAL_ID, 'Необязательный куратор', false),
      ],
    });

    expect(screen.getByText(ui.employees.inviteRequiredAttributes)).toBeTruthy();
    expect(screen.getByText('Обязательная должность')).toBeTruthy();
    expect(screen.queryByText('Необязательный куратор')).toBeNull();
  });

  it('при загрузке показывает скелетон без секции', () => {
    const { container } = renderSection({ loading: true });
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryByText(ui.employees.inviteRequiredAttributes)).toBeNull();
  });

  it('ошибка реестра — сообщение и повтор', () => {
    const onRetry = vi.fn();
    renderSection({ error: true, onRetry });

    expect(screen.getByText(ui.employees.inviteAttributesLoadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
