import type { ProcessCategory } from '@nodus/contracts';

/** Ключи кэша «Автоматизации» (#378, #428): библиотека типов процессов
 *  (архив и категория — параметрами). Живут в shared: потребители — фича
 *  automation, задачные хуки (типы категории `task`) и WS-инвалидация
 *  каталожных событий (shared → features запрещён). */
export const automationKeys = {
  all: ['automation'] as const,
  types: (archived?: 'exclude' | 'include' | 'only', category?: ProcessCategory) =>
    [...automationKeys.all, 'types', archived ?? 'exclude', category ?? 'all'] as const,
  /** Шаблоны задач типа (#436): раздел «Шаблоны» настройки типа задачи и
   *  выбор шаблона в шаге «Создать задачи по шаблону». `archived` — вариант
   *  списка (живые или вместе с архивом): у них разные данные в кэше. */
  templates: (typeId: string, archived?: 'include') =>
    [...automationKeys.all, 'templates', typeId, archived ?? 'exclude'] as const,
};
