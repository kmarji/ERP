import { addMonths } from '../people/profile';

type Emp = { hireDate: Date; probationMonths: number };
const DAY = 86_400_000;

export const probationEnd = (e: Emp) => addMonths(e.hireDate, e.probationMonths);
// probationMonths 0 means no probation at all.
export const inProbation = (e: Emp, now: Date) => e.probationMonths > 0 && now < probationEnd(e);

// PROBATION: counted from the hire date and never later than probation end (blank dueDays = the end itself).
// Everything else: counted from now.
export function dueFor(stage: string, rule: { dueDays: number | null }, e: Emp, now: Date): Date {
  if (stage !== 'PROBATION') return new Date(now.getTime() + (rule.dueDays ?? 30) * DAY);
  const end = probationEnd(e);
  if (rule.dueDays == null) return end;
  const due = new Date(e.hireDate.getTime() + rule.dueDays * DAY);
  return due < end ? due : end;
}
