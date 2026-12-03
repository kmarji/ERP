import { dueFor, inProbation, probationEnd } from './training-stage';

const emp = { hireDate: new Date('2026-12-01T00:00:00Z'), probationMonths: 3 };
const now = new Date('2026-12-03T00:00:00Z');

describe('training stage dates', () => {
  it('probation due date counts from the hire date and is capped at probation end', () => {
    expect(dueFor('PROBATION', { dueDays: 14 }, emp, now).toISOString().slice(0, 10)).toBe('2026-12-15');
    expect(dueFor('PROBATION', { dueDays: 365 }, emp, now)).toEqual(probationEnd(emp));
    expect(dueFor('PROBATION', { dueDays: null }, emp, now)).toEqual(probationEnd(emp));
  });
  it('progression and legacy rules count from now', () => {
    expect(dueFor('PROGRESSION', { dueDays: 30 }, emp, now).toISOString().slice(0, 10)).toBe('2027-01-02');
  });
  it('no probation when probationMonths is 0; ends on the probation end date', () => {
    expect(inProbation({ ...emp, probationMonths: 0 }, now)).toBe(false);
    expect(inProbation(emp, now)).toBe(true);
    expect(inProbation(emp, probationEnd(emp))).toBe(false);
  });
});
