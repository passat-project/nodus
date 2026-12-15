import type { ReactNode } from 'react';

import { PublicAuthShell } from '../../../app/shell/public-auth-shell.js';

/**
 * Публичный каркас страниц приглашения и сброса пароля (#101, #1486):
 * делегирует общему `PublicAuthShell` с `ShellPanel` для десктоп-оболочки
 * и переключателем светлой/тёмной темы.
 */
export function PublicTokenShell({ children }: { children: ReactNode }) {
  return <PublicAuthShell>{children}</PublicAuthShell>;
}
