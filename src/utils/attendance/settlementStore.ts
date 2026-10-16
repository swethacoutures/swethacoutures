/**
 * Salary settlements — paying people for a stretch of days, in whole or in part.
 *
 * The original model was one payment per employee per calendar month, keyed
 * `${empCode}_${YYYY-MM}`. That cannot express how this shop actually pays: some people are
 * settled every week, some take an advance mid-month and the balance later, and a month
 * that is half paid had nowhere to record the half.
 *
 * A settlement is therefore an append-only entry — who, which dates, what they earned over
 * those dates, and what was actually handed over. Several may exist for the same month, and
 * what is still owed is simply "earned in the range, less everything already settled inside
 * it". Nothing is ever rewritten: reverting a settlement marks it reverted and leaves it on
 * the record, so a mistaken payment and its correction are both visible afterwards.
 */
import {
  addDoc,
  collection,
  getDocs,
  orderBy,
  query,
  setDoc,
  doc,
  where,
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { logActivity } from '@/utils/activityLog';
import type { SalaryMode } from './types';

export const SETTLEMENTS_COLLECTION = 'salarySettlements';

export interface SalarySettlement {
  id: string;
  empCode: string;
  employeeName: string;
  /** 'YYYY-MM-DD' — inclusive. */
  periodStart: string;
  /** 'YYYY-MM-DD' — inclusive. */
  periodEnd: string;
  /** What the attendance in that range worked out to. */
  earned: number;
  /** What was actually paid. Less than `earned` for a part payment. */
  amount: number;
  daysWorked: number;
  paidHours: number;
  salaryMode: SalaryMode | null;
  /** Added on top of what was earned (festival bonus, incentive). */
  bonus?: number;
  /** Taken off what was earned (an advance given earlier, damage, a loan instalment). */
  deduction?: number;
  /** Free text — "advance", "weekly settlement", a cheque number. */
  note?: string;
  status: 'paid' | 'reverted';
  paidAt: string;
  paidBy: string;
  revertedAt?: string;
  revertedBy?: string;
}

const nowIso = () => new Date().toISOString();

/**
 * Every settlement, newest first.
 *
 * Loaded whole rather than by month, because a settlement's range can straddle two months
 * and filtering server-side by one of them would hide it from the other. The volume is one
 * document per person per payment — small enough that the simple thing is also the right
 * one for a long time.
 */
export async function fetchSettlements(empCode?: string): Promise<SalarySettlement[]> {
  const base = collection(db, SETTLEMENTS_COLLECTION);
  const snapshot = await getDocs(
    empCode
      ? query(base, where('empCode', '==', empCode))
      : query(base, orderBy('paidAt', 'desc'))
  );

  const rows = snapshot.docs.map((entry) => ({
    id: entry.id,
    ...(entry.data() as Omit<SalarySettlement, 'id'>),
  }));

  return rows.sort((a, b) => (b.paidAt || '').localeCompare(a.paidAt || ''));
}

/**
 * How much of the earnings in a range has already been settled.
 *
 * A settlement inside the range counts in full — four weekly payments inside their month
 * are all deducted from it. One that only OVERLAPS the range (a Monday–Sunday week that
 * starts in September and ends in October) counts for the share of its earnings that fell
 * on the overlapping days; ignoring it let the same days be paid twice, once by the week and
 * again by the month. `earnedIn` gives that share; without it the share is by calendar days.
 * Reverted entries are ignored — that is the whole point of reverting one.
 */
export function settledInRange(
  settlements: SalarySettlement[],
  empCode: string,
  periodStart: string,
  periodEnd: string,
  earnedIn?: (start: string, end: string) => number
): number {
  const dayCount = (start: string, end: string) =>
    Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;

  let total = 0;
  for (const entry of settlements) {
    if (entry.empCode !== empCode || entry.status !== 'paid') continue;
    if (entry.periodStart > periodEnd || entry.periodEnd < periodStart) continue;

    const covered = earningsCovered(entry);
    if (entry.periodStart >= periodStart && entry.periodEnd <= periodEnd) {
      total += covered;
      continue;
    }

    const overlapStart = entry.periodStart > periodStart ? entry.periodStart : periodStart;
    const overlapEnd = entry.periodEnd < periodEnd ? entry.periodEnd : periodEnd;
    const full = earnedIn ? earnedIn(entry.periodStart, entry.periodEnd) : 0;
    const share =
      earnedIn && full > 0
        ? Math.min(1, Math.max(0, earnedIn(overlapStart, overlapEnd) / full))
        : dayCount(overlapStart, overlapEnd) / dayCount(entry.periodStart, entry.periodEnd);
    total += covered * share;
  }

  return Math.round(total * 100) / 100;
}

/** An old one-payment-per-month record, read as a settlement so every screen counts it. */
export function legacyAsSettlement(payment: {
  id: string;
  empCode: string;
  employeeName: string;
  periodStart: string;
  periodEnd: string;
  amount: number;
  daysWorked: number;
  hoursWorked: number;
  salaryMode: SalaryMode | null;
  status: 'paid' | 'reverted';
  paidAt: string;
  paidBy: string;
}): SalarySettlement {
  return {
    id: `legacy_${payment.id}`,
    empCode: payment.empCode,
    employeeName: payment.employeeName,
    periodStart: payment.periodStart,
    periodEnd: payment.periodEnd,
    earned: payment.amount || 0,
    amount: payment.amount || 0,
    daysWorked: payment.daysWorked || 0,
    paidHours: payment.hoursWorked || 0,
    salaryMode: payment.salaryMode,
    note: 'paid under the old monthly payroll',
    status: payment.status,
    paidAt: payment.paidAt,
    paidBy: payment.paidBy,
  };
}

/**
 * How much of the EARNINGS a settlement paid off. A bonus is paid on top of earnings and a
 * deduction (an advance already given) is taken from them, so ₹7,500 handed over with a
 * ₹500 deduction settles ₹8,000 of earnings — nothing is left owing.
 */
export function earningsCovered(entry: Pick<SalarySettlement, 'amount' | 'bonus' | 'deduction'>): number {
  return (entry.amount || 0) - (entry.bonus || 0) + (entry.deduction || 0);
}

export async function recordSettlement(input: {
  empCode: string;
  employeeName: string;
  periodStart: string;
  periodEnd: string;
  earned: number;
  amount: number;
  daysWorked: number;
  paidHours: number;
  salaryMode: SalaryMode | null;
  bonus?: number;
  deduction?: number;
  note?: string;
  paidBy: string;
}): Promise<void> {
  await addDoc(collection(db, SETTLEMENTS_COLLECTION), {
    ...input,
    bonus: input.bonus || 0,
    deduction: input.deduction || 0,
    note: input.note || '',
    status: 'paid',
    paidAt: nowIso(),
  });

  const due = input.earned + (input.bonus || 0) - (input.deduction || 0);
  const partial = input.amount < due;
  await logActivity({
    action: 'pay',
    entity: 'salaryPayment',
    entityId: `${input.empCode}_${input.periodStart}_${input.periodEnd}`,
    summary:
      `Settled ₹${input.amount} to ${input.employeeName} for ` +
      `${input.periodStart} → ${input.periodEnd}` +
      (input.bonus ? ` · bonus ₹${input.bonus}` : '') +
      (input.deduction ? ` · deduction ₹${input.deduction}` : '') +
      (partial ? ` (part payment of ₹${due} due)` : ''),
    after: {
      amount: input.amount,
      earned: input.earned,
      bonus: input.bonus || 0,
      deduction: input.deduction || 0,
      daysWorked: input.daysWorked,
    },
  });
}

/** Marks a settlement reverted. The entry stays, so the mistake and its undo both show. */
export async function revertSettlement(
  settlement: SalarySettlement,
  revertedBy: string
): Promise<void> {
  await setDoc(
    doc(db, SETTLEMENTS_COLLECTION, settlement.id),
    { status: 'reverted', revertedAt: nowIso(), revertedBy },
    { merge: true }
  );

  await logActivity({
    action: 'undo-pay',
    entity: 'salaryPayment',
    entityId: settlement.id,
    summary:
      `Undid the ₹${settlement.amount} settlement for ${settlement.employeeName} ` +
      `(${settlement.periodStart} → ${settlement.periodEnd})`,
    before: { status: 'paid', amount: settlement.amount },
    after: { status: 'reverted' },
  });
}
