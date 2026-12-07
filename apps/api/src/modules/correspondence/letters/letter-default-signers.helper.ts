import { LETTER_LIMITS, Permission, type UserRef } from '@nodus/contracts';

import type { RoleMembershipReader } from '../../../core/ports/role-membership.port.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import { extractCompanySignerIds, orderUsersByIds } from './letter-query-where.js';

/** Подписанты по умолчанию из глобального атрибута компании «Подписанты исходящих» (#464). */
export async function loadCompanyDefaultSigners(
  customFields: CustomFieldRegistry | undefined,
  profiles: UserProfileReader,
): Promise<UserRef[]> {
  if (!customFields) return [];
  const ids = extractCompanySignerIds(await customFields.definitions());
  if (ids.length === 0) return [];
  const active = new Set(await profiles.filterActiveUserIds(ids));
  const activeIds = ids.filter((id) => active.has(id));
  if (activeIds.length === 0) return [];
  return orderUsersByIds(activeIds, await profiles.findRefs(activeIds));
}

/** «Принимают решения» (#55): активные держатели права `correspondence.resolve`. */
export async function loadLetterResolvers(
  membership: RoleMembershipReader,
  profiles: UserProfileReader,
): Promise<UserRef[]> {
  const holders = await membership.holdersOf(Permission.CORRESPONDENCE_RESOLVE);
  if (holders.length === 0) return [];
  const refs = await profiles.findRefs(holders.map((holder) => holder.id));
  return refs
    .filter((ref) => holders.some((holder) => holder.id === ref.id))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru'))
    .slice(0, LETTER_LIMITS.resolvers);
}
