import {
  effectiveTaskCreationForm,
  ErrorCode,
  fieldLocksAfterChange,
  fieldLocksOf,
  lockActorOf,
  lockDenialOf,
  participantLockKey,
  requiredCreateKeys,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { TasksRepository } from '../tasks/tasks.repository.js';
import type { ParticipantsRepository } from './participants.repository.js';

/** Замок состава (#496, Р4): закреплённые «Соисполнители»/«Наблюдатели» правит только владелец с причиной. */
export async function checkParticipantLocked(
  tasksRepo: Pick<TasksRepository, 'updateFields'>,
  tx: TransactionClient,
  task: { id: string; creatorId: string; fieldLocks: unknown },
  role: string | undefined,
  user: { id: string; permissions: readonly string[] },
  reason?: string,
): Promise<void> {
  if (role !== 'coexecutor' && role !== 'observer') return;
  const key = participantLockKey(role);
  const locks = fieldLocksOf(task.fieldLocks);
  const denial = lockDenialOf(locks, [key], lockActorOf(user, task.creatorId), reason);
  if (denial) {
    throw new DomainException(ErrorCode.FIELD_LOCKED, 'Field is locked', denial, 422);
  }
  if (locks[key] === undefined) return;
  const next = fieldLocksAfterChange(locks, [key], {
    at: new Date().toISOString(),
    by: user.id,
    reason: reason ?? '',
  });
  if (next !== locks) await tasksRepo.updateFields(tx, task.id, { fieldLocks: next });
}

/** Запрещает изменение соисполнителей/наблюдателей, если ключ в `readOnlyFields` стадии (#557). */
export async function checkStageParticipantMutable(
  catalog: Pick<ProcessCatalogReader, 'stagesByIds'>,
  stageId: string,
  role: string | undefined,
  tx?: TransactionClient,
): Promise<void> {
  if (role !== 'coexecutor' && role !== 'observer') return;
  if (typeof catalog.stagesByIds !== 'function') return;
  const key = participantLockKey(role);
  const [stage] = await catalog.stagesByIds([stageId], tx);
  if (stage?.readOnlyFields?.includes(key)) {
    throw new DomainException(
      ErrorCode.STAGE_FIELD_READ_ONLY,
      'Field is read-only on the current stage',
      { fields: [key] },
      422,
    );
  }
}

/** Последний обязательный участник не снимается (#432, Р5; форма ветки старта #1808 Р6). */
export async function checkRequiredParticipantKept(
  deps: {
    catalog: Pick<ProcessCatalogReader, 'typeById'>;
    repo: Pick<ParticipantsRepository, 'countRole'>;
  },
  tx: TransactionClient,
  typeId: string,
  taskId: string,
  role: 'coexecutor' | 'observer' | undefined,
  creationBranchId?: string | null,
): Promise<void> {
  const key = role === 'coexecutor' ? 'coexecutors' : role === 'observer' ? 'observers' : null;
  if (!key) return;
  const type = await deps.catalog.typeById(typeId);
  if (!type) return;
  const required = requiredCreateKeys(effectiveTaskCreationForm(type, creationBranchId));
  if (!required.includes(key)) return;
  if ((await deps.repo.countRole(tx, taskId, role!)) > 0) return;
  throw new DomainException(
    ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED,
    'Required participant cannot be removed',
    { typeId, fields: [key], reason: 'clear' },
  );
}
