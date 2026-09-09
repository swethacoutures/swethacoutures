/**
 * Importing a bank statement as income and expense entries.
 *
 * The statement knows three things — the date, the amount, and which way the money went.
 * It does not know what the money was FOR, and that is exactly what the books need. So the
 * flow is: read the file, show every row, let the admin fill in the name and category, and
 * import only the rows they ticked.
 *
 * Credits become income, debits become expenses, and the payment mode defaults to Online
 * because a bank statement is by definition not cash.
 *
 * Every imported entry is stamped `importedFrom`, so a mis-imported batch can be found and
 * removed afterwards without guessing which rows came from where.
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Upload, FileSpreadsheet, ArrowDownLeft, ArrowUpRight, Loader2, Sparkles, ShieldCheck } from 'lucide-react';
import { addDoc, collection, getDocs, Timestamp } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { toast } from '@/hooks/use-toast';
import { parseBankStatement, type StatementRow } from '@/utils/bankStatement';
import { getPaymentRecords } from '@/utils/billingUtils';
import {
  buildBooksIndex,
  findExistingEntry,
  suggestCategory,
  type BooksIndex,
  type CategorySuggestion,
  type ExistingMatch,
} from '@/utils/bankStatementMatch';
import CategoryInput from '@/components/CategoryInput';

/** A statement row plus the details the admin fills in before it can be saved. */
interface DraftRow extends StatementRow {
  include: boolean;
  name: string;
  category: string;
  paymentMode: 'cash' | 'online';
  /** Set when this row looks like money the books already have. */
  existing?: ExistingMatch | null;
  /** Why the category box was filled in, so the guess can be judged rather than trusted. */
  suggestion?: CategorySuggestion | null;
}

/** Plain-words version of where a duplicate was found. */
const MATCH_SOURCE_LABEL: Record<ExistingMatch['source'], string> = {
  bill: 'a bill payment',
  income: 'an income entry',
  expense: 'an expense entry',
};

interface BankStatementImportProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Reload the tabs once rows have landed. */
  onImported: () => void;
}

const BankStatementImport: React.FC<BankStatementImportProps> = ({
  open,
  onOpenChange,
  onImported,
}) => {
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  /** Typed once at the top and applied to every row that has no category of its own. */
  const [bulkCategory, setBulkCategory] = useState('');
  /**
   * Leave out the rows the books already contain. On by default: importing a payment that
   * was already recorded on a bill is the one mistake this screen can make that nobody
   * notices, because both copies look perfectly legitimate on their own.
   */
  const [excludeBooked, setExcludeBooked] = useState(true);
  /** True while the existing income, expenses and bills are being read for comparison. */
  const [checking, setChecking] = useState(false);

  const reset = () => {
    setFileName('');
    setRows([]);
    setSkipped(0);
    setError('');
    setBulkCategory('');
    setExcludeBooked(true);
    if (fileInput.current) fileInput.current.value = '';
  };

  /**
   * Everything already recorded, read once per file.
   *
   * Read here rather than when the dialog opens because until a file has been parsed there
   * is nothing to compare against, and this is three whole-collection reads — worth doing
   * exactly once, at the moment it earns its keep.
   */
  const loadBooks = async (): Promise<BooksIndex> => {
    const [billsSnapshot, incomeSnapshot, expensesSnapshot] = await Promise.all([
      getDocs(collection(db, 'bills')),
      getDocs(collection(db, 'income')),
      getDocs(collection(db, 'expenses')),
    ]);

    const billPayments: { date: unknown; amount: number; label: string }[] = [];
    billsSnapshot.docs.forEach((snap) => {
      const data = snap.data() as Record<string, unknown>;
      const billNumber = String(data.billId || snap.id);
      const customer = String(data.customerName || 'Customer');
      // One row per payment received: a bill settled in instalments reaches the bank as
      // several credits, and matching against the bill's total would recognise none of them.
      getPaymentRecords({ id: snap.id, ...data } as any).forEach((record) => {
        if (!record.amount) return;
        billPayments.push({
          date: record.paymentDate || data.date || data.createdAt,
          amount: record.amount,
          label: `${billNumber} — ${customer}`,
        });
      });
    });

    return buildBooksIndex({
      billPayments,
      income: incomeSnapshot.docs.map((snap) => snap.data() as Record<string, unknown>),
      expenses: expensesSnapshot.docs.map((snap) => snap.data() as Record<string, unknown>),
    });
  };

  const handleFile = async (file: File) => {
    setError('');
    const result = parseBankStatement(await file.arrayBuffer(), file.name);

    if (result.error) {
      setError(result.error);
      setRows([]);
      return;
    }
    if (result.rows.length === 0) {
      setError('No transactions were found in that file.');
      setRows([]);
      return;
    }

    setFileName(file.name);
    setSkipped(result.skipped);

    // Show the rows immediately; the books are read straight after and fold their answers
    // in. A slow Firestore read must not stand between choosing a file and seeing it.
    const drafts: DraftRow[] = result.rows.map((row) => ({
      ...row,
      include: true,
      // The bank's own narration is the best first guess at what this was.
      name: row.description || (row.direction === 'credit' ? 'Bank credit' : 'Bank debit'),
      category: '',
      paymentMode: 'online',
    }));
    setRows(drafts);

    setChecking(true);
    try {
      const books = await loadBooks();
      setRows(
        drafts.map((row) => {
          const existing = findExistingEntry(row, books);
          const suggestion = suggestCategory(row, books);
          return {
            ...row,
            existing,
            suggestion,
            // Filled in rather than merely hinted at: a placeholder is easy to miss and
            // would then be applied at import without ever having been looked at.
            category: suggestion?.category || '',
            // Anything already in the books starts unticked. `excludeBooked` resets to true
            // with every file, so this is always the state the checkbox is describing.
            include: !existing,
          };
        })
      );
    } catch (checkError) {
      // A failed comparison must not block the import — it only means the duplicate
      // warnings are unavailable, which is worth saying out loud rather than hiding.
      console.error('Could not read the existing entries', checkError);
      toast({
        title: 'Could not check for duplicates',
        description:
          'The rows are still importable, but they have not been compared against what is ' +
          'already recorded. Check the dates and amounts yourself before importing.',
        variant: 'destructive',
      });
    } finally {
      setChecking(false);
    }
  };

  const update = (id: string, patch: Partial<DraftRow>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  const selected = useMemo(() => rows.filter((row) => row.include), [rows]);
  const totals = useMemo(
    () => ({
      credits: selected.filter((row) => row.direction === 'credit').length,
      debits: selected.filter((row) => row.direction === 'debit').length,
    }),
    [selected]
  );
  const bookedCount = useMemo(() => rows.filter((row) => row.existing).length, [rows]);

  /**
   * Ticks or unticks every row the books already contain, in one go.
   *
   * Only the flagged rows are touched — a row the admin has deliberately unticked for some
   * other reason stays unticked, because a bulk control that silently undoes individual
   * decisions is worse than no bulk control at all.
   */
  const applyExcludeBooked = (exclude: boolean) => {
    setExcludeBooked(exclude);
    setRows((current) =>
      current.map((row) => (row.existing ? { ...row, include: !exclude } : row))
    );
  };

  const handleImport = async () => {
    if (selected.length === 0) {
      toast({ title: 'Nothing selected', description: 'Tick at least one row.', variant: 'destructive' });
      return;
    }

    setImporting(true);
    /*
     * One batch id for the whole file, written onto every row.
     *
     * It is what makes a mistaken import undoable: the entries can be found and removed as
     * a group afterwards, rather than hunted down one at a time.
     */
    const batchId = `stmt_${Date.now()}`;

    try {
      let done = 0;
      for (const row of selected) {
        const category = (row.category || bulkCategory).trim();
        const shared = {
          category,
          amount: row.amount,
          date: Timestamp.fromDate(new Date(`${row.date}T00:00:00`)),
          notes: row.description ? `Bank statement: ${row.description}` : 'Imported from bank statement',
          paymentMode: row.paymentMode,
          cashAmount: row.paymentMode === 'cash' ? row.amount : 0,
          onlineAmount: row.paymentMode === 'online' ? row.amount : 0,
          importedFrom: fileName,
          importBatchId: batchId,
          createdAt: Timestamp.now(),
        };

        if (row.direction === 'credit') {
          await addDoc(collection(db, 'income'), { ...shared, sourceName: row.name.trim() });
        } else {
          await addDoc(collection(db, 'expenses'), { ...shared, expenseName: row.name.trim() });
        }
        done++;
      }

      toast({
        title: `Imported ${done} entr${done === 1 ? 'y' : 'ies'}`,
        description: 'They are marked as imported, so they can be found and removed together.',
      });
      onImported();
      reset();
      onOpenChange(false);
    } catch (importError) {
      toast({
        title: 'Import failed',
        description: importError instanceof Error ? importError.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-[92vh] max-w-4xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Upload bank statement</DialogTitle>
          <DialogDescription>
            Credits become income, debits become expenses. Nothing is saved until you press
            Import.
          </DialogDescription>
        </DialogHeader>

        {rows.length === 0 ? (
          <div className="space-y-4 py-4">
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              className="flex w-full flex-col items-center gap-3 rounded-xl border-2 border-dashed border-gray-300 p-10 text-center transition-colors hover:border-blue-400 hover:bg-blue-50/50 dark:border-gray-700 dark:hover:border-blue-600 dark:hover:bg-blue-950/20"
            >
              <FileSpreadsheet className="h-10 w-10 text-gray-400" />
              <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                Choose a statement file
              </span>
              <span className="text-xs text-gray-500">
                CSV, XLS or XLSX — exported from your bank
              </span>
            </button>

            <input
              ref={fileInput}
              type="file"
              accept=".csv,.xls,.xlsx,text/csv"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) handleFile(file);
              }}
            />

            {error && (
              <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {error}
              </p>
            )}

            <p className="text-xs text-gray-500 dark:text-gray-400">
              The file needs a date column and either credit/debit columns or a single amount
              column. Most bank exports already do.
            </p>
          </div>
        ) : (
          <>
            <div className="space-y-3 border-b border-gray-200 pb-3 dark:border-gray-800">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">
                    {fileName}
                  </p>
                  <p className="text-xs text-gray-500">
                    {rows.length} transaction{rows.length === 1 ? '' : 's'} ·{' '}
                    {totals.credits} income · {totals.debits} expense
                    {skipped > 0 ? ` · ${skipped} row(s) skipped` : ''}
                  </p>
                </div>
                {/* Side by side even on a phone: two full-width rows of controls here cost
                    the review list — the part that actually needs the room — a whole row. */}
                <div className="flex w-full items-end gap-2 sm:w-auto">
                  <div className="min-w-0 flex-1 sm:w-44 sm:flex-none">
                    <Label htmlFor="bulkCategory" className="text-xs">
                      Category for all
                    </Label>
                    <Input
                      id="bulkCategory"
                      value={bulkCategory}
                      onChange={(event) => setBulkCategory(event.target.value)}
                      placeholder="e.g. Bank"
                      className="mt-1 h-8"
                    />
                  </div>
                  <Button variant="outline" size="sm" onClick={reset} className="shrink-0">
                    <Upload className="mr-1.5 h-3.5 w-3.5" />
                    Different file
                  </Button>
                </div>
              </div>

              {/* What the books already know about this file. */}
              {checking ? (
                <p className="flex items-center gap-2 text-xs text-gray-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Checking these against your bills, income and expenses…
                </p>
              ) : (
                <label
                  className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 ${
                    bookedCount > 0
                      ? 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30'
                      : 'border-gray-200 dark:border-gray-800'
                  }`}
                >
                  <Checkbox
                    checked={excludeBooked}
                    onCheckedChange={(checked) => applyExcludeBooked(checked === true)}
                    className="mt-0.5"
                  />
                  <span className="min-w-0 text-xs">
                    <span className="flex items-center gap-1.5 font-medium text-gray-900 dark:text-gray-100">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                      Leave out transactions already recorded
                    </span>
                    <span className="mt-0.5 block text-gray-600 dark:text-gray-400">
                      {bookedCount > 0
                        ? `${bookedCount} of these ${bookedCount === 1 ? 'matches a' : 'match'} bill payment${
                            bookedCount === 1 ? '' : 's'
                          } or entr${bookedCount === 1 ? 'y' : 'ies'} you already have — same amount, same date. Importing them would count that money twice.`
                        : 'Nothing on this statement matches an existing bill payment or entry.'}
                    </span>
                  </span>
                </label>
              )}
            </div>

            {/* One editable card per transaction — readable on a phone as well as a laptop. */}
            <div className="-mx-1 flex-1 overflow-y-auto px-1 py-3">
              <div className="flex flex-col gap-2">
                {rows.map((row) => (
                  <div
                    key={row.id}
                    className={`rounded-lg border p-3 transition-colors ${
                      row.include
                        ? 'border-gray-200 dark:border-gray-800'
                        : 'border-dashed border-gray-200 opacity-50 dark:border-gray-800'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <Checkbox
                        checked={row.include}
                        onCheckedChange={(checked) => update(row.id, { include: checked === true })}
                        className="mt-1"
                        aria-label={`Include ${row.date} ${row.amount}`}
                      />
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant="outline"
                            className={
                              row.direction === 'credit'
                                ? 'border-green-300 bg-green-50 text-green-700 dark:bg-green-950/50 dark:text-green-300'
                                : 'border-red-300 bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                            }
                          >
                            {row.direction === 'credit' ? (
                              <ArrowDownLeft className="mr-1 h-3 w-3" />
                            ) : (
                              <ArrowUpRight className="mr-1 h-3 w-3" />
                            )}
                            {row.direction === 'credit' ? 'Income' : 'Expense'}
                          </Badge>
                          <span className="font-mono text-xs text-gray-500">{row.date}</span>
                          <span className="ml-auto font-semibold text-gray-900 dark:text-gray-100">
                            ₹{row.amount.toLocaleString('en-IN')}
                          </span>
                        </div>

                        {row.description && (
                          <p className="text-xs text-gray-500" title={row.description}>
                            {row.description}
                          </p>
                        )}

                        {/* Already in the books — said on the row itself, not only in the
                            count at the top, because this is the row that must not be
                            ticked back on by accident. */}
                        {row.existing && (
                          <p className="flex flex-wrap items-center gap-1 rounded bg-amber-50 px-2 py-1 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                            <ShieldCheck className="h-3 w-3 shrink-0" />
                            Already recorded as {MATCH_SOURCE_LABEL[row.existing.source]}:{' '}
                            <b className="font-semibold">{row.existing.label}</b>
                            {row.existing.dayGap > 0 &&
                              ` (${row.existing.dayGap} day${row.existing.dayGap === 1 ? '' : 's'} apart)`}
                          </p>
                        )}

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <Input
                            value={row.name}
                            onChange={(event) => update(row.id, { name: event.target.value })}
                            placeholder={row.direction === 'credit' ? 'Source name' : 'Expense name'}
                            className="h-8 text-sm"
                          />
                          <CategoryInput
                            value={row.category}
                            onChange={(value) => update(row.id, { category: value })}
                            type={row.direction === 'credit' ? 'income' : 'expense'}
                            placeholder={bulkCategory || 'Category'}
                          />
                          <Select
                            value={row.paymentMode}
                            onValueChange={(value) =>
                              update(row.id, { paymentMode: value as 'cash' | 'online' })
                            }
                          >
                            <SelectTrigger className="h-8 text-sm">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="online">Online (UPI/Card/Bank)</SelectItem>
                              <SelectItem value="cash">Cash</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {/* Why the category box was filled in. A suggestion the admin can
                            see the reasoning for is one they can overrule confidently. */}
                        {row.suggestion && row.category === row.suggestion.category && (
                          <p className="flex items-center gap-1 text-[11px] text-violet-700 dark:text-violet-300">
                            <Sparkles className="h-3 w-3 shrink-0" />
                            Suggested category — {row.suggestion.reason}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        <DialogFooter className="border-t border-gray-200 pt-3 dark:border-gray-800">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={importing}>
            Cancel
          </Button>
          {rows.length > 0 && (
            <Button onClick={handleImport} disabled={importing || selected.length === 0}>
              {importing
                ? 'Importing…'
                : `Import ${selected.length} entr${selected.length === 1 ? 'y' : 'ies'}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default BankStatementImport;
