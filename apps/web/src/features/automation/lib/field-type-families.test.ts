import { describe, expect, it } from 'vitest';

import {
  FIELD_FAMILIES,
  baseTypeOf,
  familyModifier,
  familyOf,
  modifierOf,
  typeWithModifier,
} from './field-type-families.js';

describe('семейства типов полей (#431, #1748)', () => {
  it('18 плиток «Нового поля», 19 базовых типов сводятся в семейства', () => {
    expect(FIELD_FAMILIES).toHaveLength(18);
    expect(familyOf('registry_row')).toBe('registry_row');
    expect(familyOf('text')).toBe('text');
    expect(familyOf('long_text')).toBe('text');
    expect(familyOf('enum')).toBe('list');
    expect(familyOf('user')).toBe('employee');
    expect(familyOf('department')).toBe('department');
    expect(familyOf('project')).toBe('project');
    expect(familyOf('task')).toBe('task');
    expect(familyOf('letter')).toBe('letter');
    expect(familyOf('node')).toBe('node');
  });

  it('базовый тип семейства — простой вид', () => {
    expect(baseTypeOf('text')).toBe('text');
    expect(baseTypeOf('list')).toBe('enum');
    expect(baseTypeOf('employee')).toBe('user');
    expect(baseTypeOf('project')).toBe('project');
  });

  it('модификаторы: многострочность меняет тип, множественность живёт в settings.multiple', () => {
    expect(modifierOf('long_text')).toBe('multiline');
    expect(modifierOf('enum')).toBeNull();
    expect(modifierOf('user')).toBeNull();
    expect(modifierOf('text')).toBeNull();
    expect(typeWithModifier('text', 'multiline')).toBe('long_text');
    expect(typeWithModifier('list', 'multiple')).toBe('enum');
    expect(typeWithModifier('employee', 'multiple')).toBe('user');
    expect(typeWithModifier('project', 'multiple')).toBe('project');
  });

  it('модификатор multiple доступен всем 9 списковым и ссылочным семействам', () => {
    expect(familyModifier('text')).toBe('multiline');
    for (const family of [
      'list',
      'employee',
      'department',
      'project',
      'counterparty',
      'task',
      'letter',
      'node',
      'registry_row',
    ] as const) {
      expect(familyModifier(family)).toBe('multiple');
    }
    expect(familyModifier('money')).toBeNull();
    expect(familyModifier('number')).toBeNull();
  });
});
