/**
 * Reading a bank statement against the books that already exist.
 *
 * A statement is not a list of new facts. Most of what is on it has already been recorded
 * by hand: the customer paid, someone entered the payment on the bill, and a week later the
 * same ₹4,500 turns up again as a bank credit. Importing that row a second time does not
 * add information — it doubles the month's income and there is nothing on either entry to
 * say which one is the duplicate.
 *
 * So before anything is offered for import, every row is checked against what the books
 * already contain, matched on the bank's own date and amount, and the ones that are already
 * there are flagged and unticked. The admin can still tick them back on; being told is the
 * point, not being overruled.
 *
 * The second job here is the category. The statement says WHEN and HOW MUCH; the narration
 * hints at WHAT, and the strongest hint available is what this shop itself called the same
 * kind of transaction last time. That is learned from the existing entries rather than
 * guessed from a fixed list, so the suggestions get better every month instead of staying
 * as generic as the day they were written.
 */

export type StatementDirection = 'credit' | 'debit';

/** One thing already in the books that a statement row could be a duplicate of. */
export interface BookedEntry {
  /** 'YYYY-MM-DD' */
  date: string;
  amount: number;
  direction: StatementDirection;
  /** What to call it when telling the admin why a row was flagged. */
  label: string;
  source: 'bill' | 'income' | 'expense';
}

export interface BooksIndex {
  entries: BookedEntry[];
  /** token -> category -> how often this shop filed it that way. */
  learned: Map<string, Map<string, number>>;
  /** Every category name already in use, for exact-name recognition in a narration. */
  knownCategories: string[];
}

export interface ExistingMatch {
  label: string;
  source: BookedEntry['source'];
  /** 0 = same day. 1 = a day either side — the bank settles a day after the shop records. */
  dayGap: number;
}

/** Two amounts are the same transaction if they agree to the rupee. */
const AMOUNT_TOLERANCE = 0.5;

/**
 * How far apart the two dates may be and still be one payment.
 *
 * A card or UPI collection is recorded by the shop on the day it happened and settles into
 * the account the next working day, so demanding an exact date match would miss precisely
 * the duplicates that matter most. Two days is wide enough for a Friday settling on Monday
 * to be spotted while still being narrow enough that the gap is worth reporting.
 */
const MAX_DAY_GAP = 2;

/* ------------------------------------------------------------------ date helpers */

/** Anything Firestore might hold in a date field, as 'YYYY-MM-DD' local. */
export function toDateKey(value: unknown): string {
  if (!value) return '';

  let date: Date | null = null;
  const candidate = value as { toDate?: () => Date; seconds?: number };

  if (typeof candidate?.toDate === 'function') {
    date = candidate.toDate();
  } else if (candidate && typeof candidate === 'object' && typeof candidate.seconds === 'number') {
    date = new Date(candidate.seconds * 1000);
  } else if (value instanceof Date) {
    date = value;
  } else {
    const text = String(value).trim();
    // Already 'YYYY-MM-DD…' — take it verbatim rather than through the Date parser, which
    // would read a bare date as UTC and shift it a day backwards east of Greenwich.
    const iso = /^(\d{4}-\d{2}-\d{2})/.exec(text);
    if (iso) return iso[1];
    const parsed = new Date(text);
    date = Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  if (!date || Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Whole days between two 'YYYY-MM-DD' keys, or null when either is unusable. */
function dayGap(a: string, b: string): number | null {
  if (!a || !b) return null;
  const first = Date.parse(`${a}T00:00:00`);
  const second = Date.parse(`${b}T00:00:00`);
  if (Number.isNaN(first) || Number.isNaN(second)) return null;
  return Math.round(Math.abs(first - second) / 86400000);
}

/* ------------------------------------------------------------- category learning */

/**
 * Narration words that identify nothing.
 *
 * Every UPI line contains "UPI"; filing on that would suggest one category for the entire
 * statement. Only words that separate one transaction from another are worth learning.
 */
const NOISE_TOKENS = new Set([
  'upi', 'imps', 'neft', 'rtgs', 'ach', 'ecs', 'atm', 'pos', 'inb', 'mob', 'ib',
  'ref', 'txn', 'trf', 'transfer', 'transaction', 'payment', 'paid', 'pay', 'pymt',
  'from', 'to', 'the', 'and', 'for', 'via', 'by', 'of', 'on', 'at', 'in', 'with',
  'bank', 'account', 'acct', 'ac', 'sb', 'ca', 'cr', 'dr', 'credit', 'debit',
  'statement', 'imported', 'india', 'ltd', 'pvt', 'limited', 'india1', 'okaxis',
  'okicici', 'okhdfcbank', 'oksbi', 'ybl', 'paytm', 'axl', 'apl', 'ptys', 'ptyes',
  'no', 'nil', 'na', 'inr', 'rs', 'amt', 'amount', 'bal', 'balance', 'date', 'value',
]);

/** Distinctive lower-case words in a piece of text. */
export function tokenise(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => {
      if (token.length < 3) return false;
      if (NOISE_TOKENS.has(token)) return false;
      // A bare reference number is unique to one transaction and can never match another.
      if (/^\d+$/.test(token)) return false;
      return true;
    });
}

/**
 * Fixed hints for narrations this shop has not seen before.
 *
 * Deliberately short. These exist only so the very first import is not a blank column;
 * anything the admin actually types is learned and outranks every one of them next time.
 */
const KEYWORD_RULES: { match: RegExp; category: string; direction?: StatementDirection }[] = [
  { match: /\bsalary|\bsal\b|wages|payroll/i, category: 'Staff Salaries', direction: 'debit' },
  { match: /\brent\b|rental/i, category: 'Rent', direction: 'debit' },
  { match: /electric|\beb\b|tneb|bescom|power\s?bill|energy/i, category: 'Electricity', direction: 'debit' },
  { match: /\bgst\b|income\s?tax|\btds\b|\btax\b/i, category: 'Taxes', direction: 'debit' },
  { match: /petrol|diesel|fuel|iocl|hpcl|bharat\s?petro/i, category: 'Fuel & Travel', direction: 'debit' },
  { match: /charge|\bfee\b|\bchrg|commission|penalty|\bamc\b/i, category: 'Bank Charges', direction: 'debit' },
  { match: /courier|dtdc|bluedart|delhivery|shipping|freight/i, category: 'Courier & Delivery', direction: 'debit' },
  { match: /cloth|fabric|silk|cotton|textile|saree|zari|thread|button|lace/i, category: 'Fabric & Materials', direction: 'debit' },
  { match: /interest|\bint\b|credit\s?int/i, category: 'Interest Received', direction: 'credit' },
  { match: /refund|reversal|returned/i, category: 'Refunds', direction: 'credit' },
];

/**
 * Builds the duplicate index and the category memory from what is already stored.
 *
 * `bills` are read through their payment records rather than their totals: money arrives on
 * the day it is collected, and a bill settled in three instalments is three bank credits,
 * not one.
 */
export function buildBooksIndex(input: {
  billPayments: { date: unknown; amount: number; label: string }[];
  income: Record<string, unknown>[];
  expenses: Record<string, unknown>[];
}): BooksIndex {
  const entries: BookedEntry[] = [];
  const learned = new Map<string, Map<string, number>>();
  const knownCategories = new Set<string>();

  for (const payment of input.billPayments) {
    const date = toDateKey(payment.date);
    if (!date || !payment.amount) continue;
    entries.push({
      date,
      amount: Number(payment.amount) || 0,
      direction: 'credit',
      label: payment.label,
      source: 'bill',
    });
  }

  const learn = (text: string, category: string) => {
    const trimmed = (category || '').trim();
    if (!trimmed) return;
    knownCategories.add(trimmed);
    for (const token of new Set(tokenise(text))) {
      const byCategory = learned.get(token) || new Map<string, number>();
      byCategory.set(trimmed, (byCategory.get(trimmed) || 0) + 1);
      learned.set(token, byCategory);
    }
  };

  const collect = (
    rows: Record<string, unknown>[],
    direction: StatementDirection,
    nameField: string,
    source: BookedEntry['source']
  ) => {
    for (const row of rows) {
      const date = toDateKey(row.date || row.createdAt);
      const amount = Number(row.amount) || 0;
      const name = String(row[nameField] || '').trim();
      const category = String(row.category || '').trim();

      if (date && amount) {
        entries.push({
          date,
          amount,
          direction,
          label: name || category || (direction === 'credit' ? 'Income entry' : 'Expense entry'),
          source,
        });
      }

      // The narration is kept in `notes` at import time ("Bank statement: …"), so a second
      // month's statement is filed the way the admin filed the first one.
      learn(`${name} ${String(row.notes || '')}`, category);
    }
  };

  collect(input.income, 'credit', 'sourceName', 'income');
  collect(input.expenses, 'debit', 'expenseName', 'expense');

  return { entries, learned, knownCategories: [...knownCategories] };
}

/**
 * The entry already in the books that this statement row appears to be, if any.
 *
 * Amount first, then direction, then date — a same-day exact match is preferred over one a
 * day or two out, so the closest candidate is the one reported.
 */
export function findExistingEntry(
  row: { date: string; amount: number; direction: StatementDirection },
  index: BooksIndex
): ExistingMatch | null {
  let best: ExistingMatch | null = null;

  for (const entry of index.entries) {
    if (entry.direction !== row.direction) continue;
    if (Math.abs(entry.amount - row.amount) > AMOUNT_TOLERANCE) continue;

    const gap = dayGap(entry.date, row.date);
    if (gap === null || gap > MAX_DAY_GAP) continue;

    if (!best || gap < best.dayGap) {
      best = { label: entry.label, source: entry.source, dayGap: gap };
      if (gap === 0) break; // Cannot do better than the same day.
    }
  }

  return best;
}

export interface CategorySuggestion {
  category: string;
  /** Shown to the admin so a suggestion can be judged rather than merely accepted. */
  reason: string;
}

/**
 * A category for a bank row, from what this shop has called similar rows before.
 *
 * Learned narration words come first and by a distance: "SILK PALACE" filed under Fabric
 * three times is a far better answer than any rule a developer could write. The fixed
 * keyword list is only the fallback for a shop's first ever import.
 */
export function suggestCategory(
  row: { description: string; direction: StatementDirection },
  index: BooksIndex
): CategorySuggestion | null {
  const description = row.description || '';

  // A category the shop already uses, named outright in the narration.
  const named = index.knownCategories.find(
    (category) => category.length >= 4 && description.toLowerCase().includes(category.toLowerCase())
  );
  if (named) return { category: named, reason: `“${named}” appears in the narration` };

  const scores = new Map<string, number>();
  const evidence = new Map<string, string>();

  for (const token of new Set(tokenise(description))) {
    const byCategory = index.learned.get(token);
    if (!byCategory) continue;
    for (const [category, count] of byCategory) {
      scores.set(category, (scores.get(category) || 0) + count);
      if (!evidence.has(category)) evidence.set(category, token);
    }
  }

  if (scores.size > 0) {
    const [category, count] = [...scores.entries()].sort((a, b) => b[1] - a[1])[0];
    return {
      category,
      reason: `“${evidence.get(category)}” was filed as ${category} ${count} time${count === 1 ? '' : 's'} before`,
    };
  }

  for (const rule of KEYWORD_RULES) {
    if (rule.direction && rule.direction !== row.direction) continue;
    if (rule.match.test(description)) {
      return { category: rule.category, reason: 'matched a common bank narration' };
    }
  }

  return null;
}
