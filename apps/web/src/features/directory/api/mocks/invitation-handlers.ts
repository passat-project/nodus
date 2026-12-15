import { http, HttpResponse } from 'msw';
import type { Department, Position, UserCard, UserListItem } from '@nodus/contracts';
import {
  acceptInvitationSchema,
  acceptPasswordResetSchema,
  createInvitationSchema,
  ErrorCode,
  requestPasswordResetSchema,
  missingRequiredOnInvite,
} from '@nodus/contracts';

import { demoCustomFieldDefinitions } from '../../../../shared/mocks/data/custom-fields.js';
import {
  patchRuntimeUser,
  rememberRuntimeUser,
  removeRuntimeUser,
} from '../../../../shared/mocks/data/runtime-users.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import {
  applyEmployeeFieldsPatch,
  invalidCustomFieldResponse,
} from './directory-mock-custom-fields.js';
import { createInvitationTokenState } from './invitation-token-state.js';

/** Состояние directory-мока для приглашений (#101): список, карточки и
 *  справочники живут в `directory-handlers.ts`; фабрика получает геттеры. */
export interface InvitationMockState {
  getUserState: () => UserListItem[];
  setUserState: (items: UserListItem[]) => void;
  cards: UserCard[];
  getDepartments: () => Department[];
  getPositions: () => Position[];
}

export function invitationHandlers(state: InvitationMockState) {
  const tokens = createInvitationTokenState();

  return [
    http.post('/api/v1/directory/invitations', async ({ request }) => {
      const parsed = createInvitationSchema.safeParse(await request.json());
      if (!parsed.success) {
        return HttpResponse.json(
          {
            code: 'VALIDATION_FAILED',
            message: 'Invalid invitation payload',
            details: {
              issues: parsed.error.issues.map((issue) => ({
                path: issue.path.join('.'),
                code: issue.code,
                message: issue.message,
              })),
            },
          },
          { status: 400 },
        );
      }
      const email = parsed.data.email.trim().toLowerCase();
      if (state.getUserState().some((user) => user.email.toLowerCase() === email)) {
        return HttpResponse.json(
          { code: ErrorCode.DIRECTORY_EMAIL_TAKEN, message: 'Email already exists' },
          { status: 409 },
        );
      }
      const department = state
        .getDepartments()
        .find(
          (entry) =>
            entry.id === parsed.data.departmentId && entry.kind === 'management' && entry.isActive,
        );
      const position = state
        .getPositions()
        .find((entry) => entry.id === parsed.data.positionId && entry.kind === 'management');
      if (!department || !position) {
        return HttpResponse.json(
          { code: ErrorCode.DIRECTORY_REFERENCE_INVALID, message: 'Invalid reference' },
          { status: 400 },
        );
      }
      // Атрибуты сотрудника (#815) — как сервер: та же грамматика значений и
      // обязательность без умолчаний (карточка сотрудника их не исполняет).
      const prepared = applyEmployeeFieldsPatch({}, parsed.data.customFields ?? {});
      if (prepared.issues.length > 0) return invalidCustomFieldResponse(prepared.issues);
      const missing = missingRequiredOnInvite(demoCustomFieldDefinitions, prepared.next);
      if (missing.length > 0) {
        return HttpResponse.json(
          {
            code: ErrorCode.CUSTOM_FIELD_REQUIRED,
            message: 'Required custom fields are missing',
            details: {
              fields: missing.map((definition) => ({
                fieldId: definition.id,
                name: definition.name,
              })),
            },
          },
          { status: 422 },
        );
      }
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const displayName = [parsed.data.lastName, parsed.data.firstName]
        .filter((part): part is string => Boolean(part))
        .join(' ');
      const template = state.cards[0]!;
      const card: UserCard = {
        ...template,
        id,
        email,
        lastName: parsed.data.lastName,
        firstName: parsed.data.firstName,
        middleName: parsed.data.middleName,
        displayName,
        status: 'invited',
        avatarUrl: null,
        managerId: null,
        departmentId: department.id,
        positionId: position.id,
        mobilePhone: null,
        city: null,
        officeLocation: null,
        isRemote: false,
        workRate: parsed.data.workRate,
        gender: null,
        birthDate: null,
        hiredAt: parsed.data.hiredAt,
        workdayStart: null,
        customFields: prepared.next,
        roles: [],
        invitedAt: now,
        activatedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      state.cards.push(card);
      state.setUserState([
        {
          id,
          displayName,
          status: 'invited',
          avatarUrl: null,
          positionName: position.name,
          departmentName: department.name,
          email,
          managerId: null,
          departmentId: department.id,
          positionId: position.id,
        },
        ...state.getUserState(),
      ]);
      rememberRuntimeUser({ id, email, displayName, status: 'invited' });
      return HttpResponse.json(tokens.issueToken(id, email, 'invite'), { status: 201 });
    }),

    http.post('/api/v1/directory/invitations/:id/reissue', ({ params }) => {
      const card = state.cards.find(
        (user) => user.id === String(params.id) && user.status === 'invited',
      );
      if (!card) {
        return HttpResponse.json(
          { code: ErrorCode.CONFLICT, message: 'Invitation not found' },
          { status: 409 },
        );
      }
      return HttpResponse.json(tokens.issueToken(card.id, card.email, 'invite'));
    }),

    http.delete('/api/v1/directory/invitations/:id', ({ params }) => {
      const id = String(params.id);
      const card = state.cards.find((user) => user.id === id && user.status === 'invited');
      if (!card) {
        return HttpResponse.json(
          { code: ErrorCode.CONFLICT, message: 'Invitation not found' },
          { status: 409 },
        );
      }
      state.cards.splice(state.cards.indexOf(card), 1);
      state.setUserState(state.getUserState().filter((user) => user.id !== id));
      removeRuntimeUser(id);
      tokens.revokeForUser(id);
      return new HttpResponse(null, { status: 204 });
    }),

    http.post('/api/v1/directory/users/:id/password-reset', ({ params }) => {
      const id = String(params.id);
      if (id === getMockActor().id) {
        return HttpResponse.json(
          { code: ErrorCode.DIRECTORY_SELF_RESET, message: 'Cannot reset your own password' },
          { status: 409 },
        );
      }
      const card = state.cards.find((user) => user.id === id);
      // Сброс — только действующему: уволенного сначала возвращают в работу.
      if (!card || card.status !== 'active') {
        return HttpResponse.json(
          { code: ErrorCode.CONFLICT, message: 'Password reset is not available' },
          { status: 409 },
        );
      }
      return HttpResponse.json(tokens.issueToken(card.id, card.email, 'reset'));
    }),

    http.get('/api/v1/invitations/:token', ({ params }) => {
      const entry = tokens.tokenOrError(String(params.token), 'invite');
      if (entry instanceof HttpResponse) return entry;
      const card = state.cards.find((user) => user.id === entry.userId);
      if (!card) {
        return HttpResponse.json(
          { code: ErrorCode.INVITATION_INVALID, message: 'Invitation not found' },
          { status: 400 },
        );
      }
      const department = state.getDepartments().find((item) => item.id === card.departmentId);
      const position = state.getPositions().find((item) => item.id === card.positionId);
      return HttpResponse.json({
        kind: 'invite',
        displayName: card.displayName,
        email: card.email,
        departmentName: department?.name ?? null,
        positionName: position?.name ?? null,
        expiresAt: entry.expiresAt,
      });
    }),

    http.post('/api/v1/invitations/:token/accept', async ({ request, params }) => {
      const parsed = acceptInvitationSchema.safeParse(await request.json());
      if (!parsed.success) {
        return HttpResponse.json(
          { code: 'VALIDATION_FAILED', message: 'Invalid password payload' },
          { status: 400 },
        );
      }
      const entry = tokens.tokenOrError(String(params.token), 'invite');
      if (entry instanceof HttpResponse) return entry;
      const card = state.cards.find((user) => user.id === entry.userId);
      if (!card) {
        return HttpResponse.json(
          { code: ErrorCode.INVITATION_INVALID, message: 'Invitation not found' },
          { status: 400 },
        );
      }
      if (card.email.toLowerCase() !== parsed.data.email.toLowerCase()) {
        return HttpResponse.json(
          { code: ErrorCode.INVITATION_EMAIL_MISMATCH, message: 'Email mismatch' },
          { status: 400 },
        );
      }
      const now = new Date().toISOString();
      entry.usedAt = now;
      card.status = 'active';
      card.activatedAt = now;
      card.updatedAt = now;
      state.setUserState(
        state
          .getUserState()
          .map((user) => (user.id === card.id ? { ...user, status: 'active' as const } : user)),
      );
      patchRuntimeUser(card.id, { status: 'active' });
      return HttpResponse.json({ id: card.id, email: card.email });
    }),

    http.post('/api/v1/password-resets/request', async ({ request }) => {
      const parsed = requestPasswordResetSchema.safeParse(await request.json());
      if (!parsed.success) {
        return HttpResponse.json(
          { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid email' },
          { status: 400 },
        );
      }
      // Анти-enumeration (#1486): одинаковый 200 OK независимо от статуса и наличия email.
      return HttpResponse.json({ accepted: true });
    }),

    http.get('/api/v1/password-resets/:token', ({ params }) => {
      const entry = tokens.tokenOrError(String(params.token), 'reset');
      if (entry instanceof HttpResponse) return entry;
      const card = state.cards.find((user) => user.id === entry.userId);
      if (!card || card.status !== 'active') {
        return HttpResponse.json(
          { code: ErrorCode.PASSWORD_RESET_INVALID, message: 'Reset not found' },
          { status: 400 },
        );
      }
      return HttpResponse.json({
        kind: 'reset',
        displayName: card.displayName,
        email: card.email,
        expiresAt: entry.expiresAt,
      });
    }),

    http.post('/api/v1/password-resets/:token/accept', async ({ request, params }) => {
      const parsed = acceptPasswordResetSchema.safeParse(await request.json());
      if (!parsed.success) {
        return HttpResponse.json(
          { code: 'VALIDATION_FAILED', message: 'Invalid password payload' },
          { status: 400 },
        );
      }
      const entry = tokens.tokenOrError(String(params.token), 'reset');
      if (entry instanceof HttpResponse) return entry;
      const card = state.cards.find((user) => user.id === entry.userId);
      if (!card || card.status !== 'active') {
        return HttpResponse.json(
          { code: ErrorCode.PASSWORD_RESET_INVALID, message: 'Reset not found' },
          { status: 400 },
        );
      }
      if (card.email.toLowerCase() !== parsed.data.email.toLowerCase()) {
        return HttpResponse.json(
          { code: ErrorCode.INVITATION_EMAIL_MISMATCH, message: 'Email mismatch' },
          { status: 400 },
        );
      }
      const now = new Date().toISOString();
      entry.usedAt = now;
      card.updatedAt = now;
      return HttpResponse.json({ id: card.id, email: card.email });
    }),
  ];
}
