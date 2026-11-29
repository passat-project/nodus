import {
  Baby,
  BriefcaseMedical,
  CircleDashed,
  Coffee,
  GraduationCap,
  HeartHandshake,
  Landmark,
  Plane,
  TreePalm,
  UserX,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { ABSENCE_TYPES, type AbsenceType } from '@nodus/contracts';

import { stageTone } from '../ui/board/stage-tone.js';

/**
 * Значок причины отсутствия (#1097): у каждой причины свой — пальма у
 * отпуска, аптечка у больничного, самолёт у командировки. Один словарь на
 * портал: полоса графика, значок у имени, строка статуса, легенда и окно
 * отсутствия рисуют причину одинаково.
 */
export const ABSENCE_ICONS: Record<AbsenceType, LucideIcon> = {
  vacation: TreePalm,
  sick: BriefcaseMedical,
  business_trip: Plane,
  unpaid: Wallet,
  parental: Baby,
  study: GraduationCap,
  social: HeartHandshake,
  day_off: Coffee,
  duty: Landmark,
  absenteeism: UserX,
  other: CircleDashed,
};

/** Классы тона причины на токенах темы (палитра стадий: чип, точка, тинт, глиф). */
export function absenceTone(type: AbsenceType): (typeof stageTone)[keyof typeof stageTone] {
  return stageTone[ABSENCE_TYPES[type].tone];
}
