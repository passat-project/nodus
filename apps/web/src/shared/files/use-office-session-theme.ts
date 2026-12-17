import { useState } from 'react';
import type { OfficeTheme } from '@nodus/contracts';

import { useDocumentTheme } from '../ui/use-document-theme.js';

/**
 * Тема для сессии ONLYOFFICE: в режиме просмотра (`view`) следует за темой
 * портала в реальном времени, а при входе в редактирование (`edit`) замораживается
 * до выхода из `edit`, чтобы переключение темы портала не меняло `queryKey`,
 * не отправляло лишний GET и не размонтировало открытый `<OfficeViewer>` (#1652).
 */
export function useOfficeSessionTheme(mode: 'view' | 'edit'): OfficeTheme {
  const docTheme = useDocumentTheme();
  const [lockedTheme, setLockedTheme] = useState<OfficeTheme>(docTheme);

  if (mode === 'view' && lockedTheme !== docTheme) {
    setLockedTheme(docTheme);
  }
  return mode === 'edit' ? lockedTheme : docTheme;
}
