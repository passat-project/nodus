import { useMutation, useQuery } from '@tanstack/react-query';
import type {
  AuthCapabilities,
  RequestPasswordResetDto,
  RequestPasswordResetResponse,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { PUBLIC_SESSION_QUERY_META } from '../lib/query-client.js';

/** Ключ sessionStorage для передачи почты с `/login` на `/forgot-password` без утечки в URL. */
const FORGOT_PASSWORD_PREFILL_KEY = 'nodus:forgot-password-prefill';

/** Ключи TanStack Query для публичных возможностей входа (#1486). */
export const authCapabilitiesKeys = {
  capabilities: ['auth', 'capabilities'] as const,
};

/**
 * Читает публичные возможности экрана входа (`GET /api/v1/auth/capabilities`):
 * подключена ли системная почта для самостоятельного сброса пароля (#1486).
 */
export function useAuthCapabilities() {
  return useQuery({
    queryKey: authCapabilitiesKeys.capabilities,
    queryFn: () => api<AuthCapabilities>('/auth/capabilities', { auth: false }),
    meta: PUBLIC_SESSION_QUERY_META,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}

/**
 * Отправляет запрос на самостоятельный сброс пароля (`POST /api/v1/password-resets/request`).
 * Ответ всегда нейтральный `{ accepted: true }` (анти-enumeration, #1486).
 */
export function useRequestPasswordReset() {
  return useMutation({
    mutationFn: (body: RequestPasswordResetDto) =>
      api<RequestPasswordResetResponse>('/password-resets/request', {
        method: 'POST',
        body,
        auth: false,
      }),
  });
}

/** Сохраняет введённую на `/login` почту для одноразового префилла `/forgot-password`. */
export function saveForgotPasswordPrefill(email: string): void {
  const normalized = email.trim();
  if (!normalized) return;
  try {
    sessionStorage.setItem(FORGOT_PASSWORD_PREFILL_KEY, normalized);
  } catch {
    /* sessionStorage может быть недоступен в приватном режиме */
  }
}

/** Одноразово читает и сразу очищает сохранённую почту для `/forgot-password`. */
export function consumeForgotPasswordPrefill(): string {
  try {
    const value = sessionStorage.getItem(FORGOT_PASSWORD_PREFILL_KEY) ?? '';
    sessionStorage.removeItem(FORGOT_PASSWORD_PREFILL_KEY);
    return value;
  } catch {
    return '';
  }
}
