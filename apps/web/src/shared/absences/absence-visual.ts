import {
  Baby,
  CircleDashed,
  Coffee,
  GraduationCap,
  HeartHandshake,
  Hospital,
  HouseHeart,
  Landmark,
  Plane,
  Stethoscope,
  TreePalm,
  UserX,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { ABSENCE_TYPES, type AbsenceType } from '@nodus/contracts';

import { stageTone } from '../ui/board/stage-tone.js';

/**
 * Значок причины отсутствия (#1097): у каждой причины свой — пальма у
 * отпуска, больница у больничного, самолёт у командировки, стетоскоп у
 * диспансеризации, дом с сердцем у дня матери и отца. Один словарь на
 * портал: полоса графика, значок у имени, строка статуса, легенда и окно
 * отсутствия рисуют причину одинаково.
 */
export const ABSENCE_ICONS: Record<AbsenceType, LucideIcon> = {
  vacation: TreePalm,
  sick: Hospital,
  business_trip: Plane,
  unpaid: Wallet,
  parental: Baby,
  study: GraduationCap,
  social: HeartHandshake,
  day_off: Coffee,
  parental_day: HouseHeart,
  duty: Landmark,
  medical_checkup: Stethoscope,
  absenteeism: UserX,
  other: CircleDashed,
};

/** Классы тона причины на токенах темы (палитра стадий: чип, точка, тинт, глиф). */
export function absenceTone(type: AbsenceType): (typeof stageTone)[keyof typeof stageTone] {
  return stageTone[ABSENCE_TYPES[type].tone];
}
