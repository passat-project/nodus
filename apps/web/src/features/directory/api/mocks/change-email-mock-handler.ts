import { http, HttpResponse } from 'msw';
import { changeUserEmailSchema, ErrorCode, Permission } from '@nodus/contracts';

import { rememberRuntimeUser } from '../../../../shared/mocks/data/runtime-users.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import type { InvitationMockState } from './invitation-handlers.js';
import type { createInvitationTokenState } from './invitation-token-state.js';

/** MSW-обработчик смены рабочей почты (логина) сотрудника администратором (#2043). */
export function changeEmailMockHandler(
  state: InvitationMockState,
  tokens: ReturnType<typeof createInvitationTokenState>,
) {
  return http.post('/api/v1/directory/users/:id/change-email', async ({ params, request }) => {
    const id = String(params.id);
    const actor = getMockActor();
    if (!actor.permissions.includes(Permission.CORE_ADMIN)) {
      return HttpResponse.json(
        { code: ErrorCode.FORBIDDEN, message: 'Active administrator mode required' },
        { status: 403 },
      );
    }
    const parsed = changeUserEmailSchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid email' },
        { status: 400 },
      );
    }
    const card = state.cards.find((user) => user.id === id);
    if (!card) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'User not found' },
        { status: 404 },
      );
    }
    const oldEmail = card.email;
    const newEmail = parsed.data.email;
    if (oldEmail.toLowerCase() === newEmail) {
      return HttpResponse.json(
        { code: ErrorCode.DIRECTORY_EMAIL_UNCHANGED, message: 'Email unchanged' },
        { status: 409 },
      );
    }
    if (state.getUserState().some((user) => user.email.toLowerCase() === newEmail)) {
      return HttpResponse.json(
        { code: ErrorCode.DIRECTORY_EMAIL_TAKEN, message: 'Email already exists' },
        { status: 409 },
      );
    }
    card.email = newEmail;
    state.setUserState(
      state.getUserState().map((user) => (user.id === id ? { ...user, email: newEmail } : user)),
    );
    rememberRuntimeUser({
      id: card.id,
      email: newEmail,
      displayName: card.displayName,
      status: card.status,
    });
    tokens.revokeForUser(id);
    return HttpResponse.json({
      id,
      user: { ...card },
      oldEmail,
      newEmail,
      revokedSessions: card.status === 'active',
      ...(id === actor.id && card.status === 'active' ? { keptCurrentSession: true } : {}),
      ...(card.status === 'active' ? { mailDelivery: { status: 'stub' } } : {}),
    });
  });
}
