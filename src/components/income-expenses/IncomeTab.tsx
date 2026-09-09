
import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NumberInput } from '@/components/ui/number-input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { DatePicker } from '@/components/ui/date-picker';
import { Plus, Receipt, User, Calendar, DollarSign, Edit2, Trash2, Settings, BarChart3, Banknote, CreditCard, ArrowLeftRight } from 'lucide-react';
import { collection, addDoc, getDocs, query, where, onSnapshot, Timestamp, orderBy, updateDoc, deleteDoc, doc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { toast } from '@/hooks/use-toast';
import { useConfirm } from '@/components/ui/confirm-dialog';
import CategoryBreakdown from './CategoryBreakdown';
import CategoryInput from '../CategoryInput';
import { FormSection } from '@/components/ui/form-section';
import PaymentModeSelector, { PaymentBreakdown } from './PaymentModeSelector';
import { isInRange } from '@/utils/financeReports';
import { getPaymentRecords } from '@/utils/billingUtils';

interface IncomeTabProps {
  dateRange: { start: Timestamp; end: Timestamp } | null;
  onDataChange: () => void;
  loading: boolean;
}

interface IncomeEntry {
  /** Set when the entry came from an uploaded bank statement. */
  importedFrom?: string;
  importBatchId?: string;
  id: string;
  sourceName?: string;
  category?: string;
  amount: number;
  date: any;
  notes?: string;
  customerName?: string;
  billId?: string;
  /** Human bill number (e.g. "Bill355") — not the Firestore doc id. */
  billNumber?: string;
  /** "Payment 2 of 3" when a bill was settled in instalments. */
  instalment?: string;
  /** Outstanding balance left on the bill this payment belongs to. */
  billBalance?: number;
  type: 'billing' | 'custom';
  // Payment mode tracking
  paymentMode?: 'cash' | 'online' | 'split';
  cashAmount?: number;
  onlineAmount?: number;
}

/**
 * How many entries are drawn before the "show more" button appears.
 *
 * The list used to be a fixed-height box with its own scrollbar. On a phone that is a
 * scroll trap: a flick inside it scrolls the list, a flick a few pixels outside scrolls the
 * page, and the boundary is invisible. The box is now only there on a real screen; on a
 * phone the page simply grows, which is why the count has to be capped — a career-wide
 * filter is thousands of rows and every one of them would be rendered.
 */
const PAGE_SIZE = 20;

const IncomeTab = ({ dateRange, onDataChange, loading }: IncomeTabProps) => {
  const confirm = useConfirm();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  /**
   * This tab's own fetch, which is not the same thing as the page's.
   *
   * The `loading` prop tracks the summary cards at the top; this list reads bills, legacy
   * billing and custom income separately and finishes later. Trusting the prop meant the
   * tab announced "no entries yet" and a total of ₹0 for the seconds in between — a
   * confident, wrong answer, and the reason the page felt broken on a phone, where that
   * gap is longest.
   */
  const [fetching, setFetching] = useState(true);
  const [showCategoryBreakdown, setShowCategoryBreakdown] = useState(false);
  const [incomeEntries, setIncomeEntries] = useState<IncomeEntry[]>([]);
  const [editingEntry, setEditingEntry] = useState<IncomeEntry | null>(null);
  
  const [formData, setFormData] = useState({
    sourceName: '',
    category: '',
    amount: 0,
    date: new Date(),
    notes: '',
    // Payment mode tracking
    paymentMode: 'cash' as 'cash' | 'online' | 'split',
    cashAmount: 0,
    onlineAmount: 0
  });

  const [paymentBreakdown, setPaymentBreakdown] = useState<PaymentBreakdown>({
    type: 'cash',
    totalAmount: 0,
    cashAmount: 0,
    onlineAmount: 0
  });

  const fetchIncomeData = async () => {
    setFetching(true);
    try {
      // Fetch all, then filter client-side so string-dated and Timestamp-dated records are
      // both included (consistent with the rest of the app — see utils/financeReports).
      const [billingSnapshot, billsSnapshot, incomeSnapshot] = await Promise.all([
        getDocs(collection(db, 'billing')),
        getDocs(collection(db, 'bills')),
        getDocs(collection(db, 'income')),
      ]);

      const billingEntries = billingSnapshot.docs
        .filter(doc => isInRange(doc.data().createdAt, dateRange))
        .map(doc => {
          const data = doc.data();
          const collected =
            data.paidAmount !== undefined && data.paidAmount !== null
              ? data.paidAmount
              : data.totalAmount || 0;
          return {
            id: doc.id,
            amount: collected,
            date: data.createdAt,
            customerName: data.customerName || 'Unknown Customer',
            billId: doc.id,
            billNumber: data.billId || doc.id,
            category: 'Sales & Billing (Legacy)',
            type: 'billing' as const,
          };
        })
        .filter(entry => entry.amount > 0);

      // One row per payment received, so a bill settled in instalments shows each
      // collection on the date the money actually arrived (Req 4).
      const billsEntries: IncomeEntry[] = [];
      billsSnapshot.docs.forEach(docSnap => {
        const data = docSnap.data();
        const records = getPaymentRecords({ id: docSnap.id, ...data } as any);
        records.forEach((record, index) => {
          const paidOn = record.paymentDate || data.date || data.createdAt;
          if (!isInRange(paidOn, dateRange) || !record.amount) return;
          billsEntries.push({
            id: `${docSnap.id}-${record.id || index}`,
            amount: record.amount,
            date: paidOn,
            customerName: data.customerName || 'Unknown Customer',
            billId: docSnap.id,
            billNumber: data.billId || docSnap.id,
            billBalance: (data.totalAmount || 0) - (data.paidAmount || 0),
            instalment: records.length > 1 ? `Payment ${index + 1} of ${records.length}` : undefined,
            category: 'Sales & Billing',
            paymentMode: record.type,
            cashAmount: record.type === 'cash' ? record.amount : record.cashAmount || 0,
            onlineAmount: record.type === 'online' ? record.amount : record.onlineAmount || 0,
            notes: record.notes,
            type: 'billing' as const,
          });
        });
      });

      const customEntries = incomeSnapshot.docs
        .filter(doc => isInRange(doc.data().date || doc.data().createdAt, dateRange))
        .map(doc => ({
          id: doc.id,
          ...doc.data(),
          type: 'custom' as const
        })) as IncomeEntry[];

      const incomeData = [...billingEntries, ...billsEntries, ...customEntries].sort((a, b) => {
        const toDate = (d: any) => {
          if (!d) return new Date(0);
          if (typeof d?.toDate === 'function') return d.toDate();
          if (d && typeof d === 'object' && 'seconds' in d) return new Date(d.seconds * 1000);
          if (d instanceof Date) return d;
          const parsed = new Date(d);
          return isNaN(parsed.getTime()) ? new Date(0) : parsed;
        };
        return toDate(b.date).getTime() - toDate(a.date).getTime();
      });
      
      setIncomeEntries(incomeData);
    } catch (error) {
      console.error('Error fetching income data:', error);
      toast({
        title: "Error",
        description: "Failed to fetch income data",
        variant: "destructive",
      });
    } finally {
      setFetching(false);
    }
  };

  useEffect(() => {
    fetchIncomeData();
    // A new period starts at the top of its own list, not part-way down the last one's.
    setVisibleCount(PAGE_SIZE);
  }, [dateRange]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const incomeData = {
        ...formData,
        date: Timestamp.fromDate(formData.date),
        // Include payment mode tracking
        paymentMode: paymentBreakdown.type,
        cashAmount: paymentBreakdown.type === 'cash' ? formData.amount : 
                   paymentBreakdown.type === 'split' ? paymentBreakdown.cashAmount : 0,
        onlineAmount: paymentBreakdown.type === 'online' ? formData.amount : 
                     paymentBreakdown.type === 'split' ? paymentBreakdown.onlineAmount : 0,
        ...(editingEntry ? { updatedAt: Timestamp.now() } : { createdAt: Timestamp.now() })
      };

      if (editingEntry) {
        await updateDoc(doc(db, 'income', editingEntry.id), incomeData);
        toast({
          title: "Success",
          description: "Income entry updated successfully",
        });
      } else {
        await addDoc(collection(db, 'income'), incomeData);
        toast({
          title: "Success",
          description: "Income entry added successfully",
        });
      }

      setIsDialogOpen(false);
      setEditingEntry(null);
      setFormData({
        sourceName: '',
        category: '',
        amount: 0,
        date: new Date(),
        notes: '',
        paymentMode: 'cash',
        cashAmount: 0,
        onlineAmount: 0
      });
      
      fetchIncomeData();
      onDataChange();
    } catch (error) {
      console.error('Error saving income:', error);
      toast({
        title: "Error",
        description: "Failed to save income entry",
        variant: "destructive",
      });
    }
  };

  const formatDate = (date: any) => {
    try {
      let dateObj: Date;

      if (!date) return 'N/A';

      // Firebase Timestamp with toDate()
      if (typeof date?.toDate === 'function') {
        dateObj = date.toDate();
      // Raw Firestore Timestamp {seconds, nanoseconds}
      } else if (date && typeof date === 'object' && 'seconds' in date) {
        dateObj = new Date(date.seconds * 1000);
      // Already a Date
      } else if (date instanceof Date) {
        dateObj = date;
      // String or number
      } else {
        dateObj = new Date(date);
      }

      if (isNaN(dateObj.getTime())) return 'N/A';

      return dateObj.toLocaleDateString('en-US', { 
        year: 'numeric', 
        month: 'short', 
        day: 'numeric' 
      });
    } catch {
      return 'N/A';
    }
  };

  const handleEdit = (entry: IncomeEntry) => {
    if (entry.type === 'billing') {
      toast({
        title: "Cannot Edit",
        description: "Billing entries cannot be edited from here. Please edit from the billing section.",
        variant: "destructive",
      });
      return;
    }

    setEditingEntry(entry);
    setFormData({
      sourceName: entry.sourceName || '',
      category: entry.category || '',
      amount: entry.amount,
      date: (() => {
        const d = entry.date;
        if (typeof d?.toDate === 'function') return d.toDate();
        if (d && typeof d === 'object' && 'seconds' in d) return new Date(d.seconds * 1000);
        if (d instanceof Date) return d;
        const parsed = new Date(d);
        return isNaN(parsed.getTime()) ? new Date() : parsed;
      })(),
      notes: entry.notes || '',
      paymentMode: entry.paymentMode || 'cash',
      cashAmount: entry.cashAmount || (entry.paymentMode === 'cash' ? entry.amount : 0),
      onlineAmount: entry.onlineAmount || (entry.paymentMode === 'online' ? entry.amount : 0)
    });
    setPaymentBreakdown({
      type: entry.paymentMode || 'cash',
      totalAmount: entry.amount,
      cashAmount: entry.cashAmount || (entry.paymentMode === 'cash' ? entry.amount : 0),
      onlineAmount: entry.onlineAmount || (entry.paymentMode === 'online' ? entry.amount : 0)
    });
    setIsDialogOpen(true);
  };

  const handleDelete = async (entry: IncomeEntry) => {
    if (entry.type === 'billing') {
      toast({
        title: "Cannot Delete",
        description: "Billing entries cannot be deleted from here. Please delete from the billing section.",
        variant: "destructive",
      });
      return;
    }

    const accepted = await confirm({
      title: 'Delete this income entry?',
      description: 'It is removed from the income history and from every total that includes it. This cannot be undone.',
      confirmLabel: 'Delete entry',
      destructive: true,
    });
    if (accepted) {
      try {
        await deleteDoc(doc(db, 'income', entry.id));
        toast({
          title: "Success",
          description: "Income entry deleted successfully",
        });
        fetchIncomeData();
        onDataChange();
      } catch (error) {
        console.error('Error deleting income:', error);
        toast({
          title: "Error",
          description: "Failed to delete income entry",
          variant: "destructive",
        });
      }
    }
  };

  const resetForm = () => {
    setFormData({
      sourceName: '',
      category: '',
      amount: 0,
      date: new Date(),
      notes: '',
      paymentMode: 'cash',
      cashAmount: 0,
      onlineAmount: 0
    });
    setPaymentBreakdown({
      type: 'cash',
      totalAmount: 0,
      cashAmount: 0,
      onlineAmount: 0
    });
    setEditingEntry(null);
  };

  const totalIncome = incomeEntries.reduce((sum, entry) => sum + (entry.amount || 0), 0);

  /**
   * Only while there is genuinely nothing to show. A refresh after an edit keeps the list
   * on screen and updates it in place, rather than blanking the page the admin is reading.
   */
  const showSkeleton = (loading || fetching) && incomeEntries.length === 0;

  if (showCategoryBreakdown) {
    return (
      <CategoryBreakdown 
        type="income" 
        dateRange={dateRange} 
        onBack={() => setShowCategoryBreakdown(false)} 
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Add Income Button */}
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-semibold">Income Collected</h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Total: {showSkeleton ? '…' : `₹${totalIncome.toLocaleString()}`}
          </p>
        </div>
        {/* Two equal halves on a phone: side by side, both thumb-sized, and neither one
            squeezed down to an icon by the other. */}
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <Button
            variant="outline"
            onClick={() => setShowCategoryBreakdown(true)}
            className="w-full min-w-0 border-purple-200 bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-900/20 dark:to-pink-900/20 sm:w-auto"
          >
            <BarChart3 className="mr-2 h-4 w-4 shrink-0" />
            <span className="truncate">Categories</span>
          </Button>
          <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
            <DialogTrigger asChild>
              <Button
                className="w-full bg-gradient-to-r from-green-600 to-blue-600 sm:w-auto"
                onClick={resetForm}
              >
                <Plus className="mr-2 h-4 w-4 shrink-0" />
                Add Income
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-[95vw] w-full sm:max-w-lg md:max-w-xl lg:max-w-2xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle className="text-base sm:text-lg">
                  {editingEntry ? 'Edit Income Entry' : 'Add Income Entry'}
                </DialogTitle>
                <DialogDescription className="text-sm">
                  {editingEntry ? 'Update the income entry details.' : 'Add a custom income source to track additional revenue.'}
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={handleSubmit} className="space-y-3 sm:space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:gap-4">
                  <div>
                    <Label htmlFor="sourceName" className="text-sm font-medium">Source Name</Label>
                    <Input
                      id="sourceName"
                      value={formData.sourceName}
                      onChange={(e) => setFormData({...formData, sourceName: e.target.value})}
                      placeholder="e.g., Consulting Fee"
                      className="mt-1"
                      required
                    />
                  </div>
                  <div>
                    <Label htmlFor="category" className="text-sm font-medium">Category</Label>
                    <CategoryInput
                      value={formData.category}
                      onChange={(value) => setFormData({...formData, category: value})}
                      type="income"
                      placeholder="Enter or select category"
                      className="mt-1"
                      required
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="amount" className="text-sm font-medium">Amount (₹)</Label>
                      <NumberInput
                        id="amount"
                        value={formData.amount}
                        onChange={(value) => setFormData({...formData, amount: value || 0})}
                        min={0}
                        step={0.01}
                        decimals={2}
                        allowEmpty={false}
                        emptyValue={0}
                        placeholder="0.00"
                        className="mt-1"
                        required
                      />
                    </div>
                    <div>
                      <Label htmlFor="date" className="text-sm font-medium">Date</Label>
                      <DatePicker
                        date={formData.date}
                        onDateChange={(date) => setFormData({...formData, date: date || new Date()})}
                        placeholder="Select date"
                        className="mt-1"
                      />
                    </div>
                  </div>
                </div>
                
                {/* Payment Mode Selector - Make responsive */}
                <FormSection
                  title="Payment Mode"
                  summary={formData.paymentMode === 'cash' ? 'Cash' : formData.paymentMode === 'online' ? 'Online (UPI/Card/Bank)' : 'Split'}
                >
                  <PaymentModeSelector
                    totalAmount={formData.amount}
                    onPaymentChange={(breakdown) => {
                      setPaymentBreakdown(breakdown);
                      setFormData(prev => ({
                        ...prev,
                        paymentMode: breakdown.type,
                        cashAmount: breakdown.type === 'cash' ? breakdown.totalAmount : 
                                   breakdown.type === 'split' ? breakdown.cashAmount || 0 : 0,
                        onlineAmount: breakdown.type === 'online' ? breakdown.totalAmount : 
                                     breakdown.type === 'split' ? breakdown.onlineAmount || 0 : 0
                      }));
                    }}
                    initialBreakdown={{
                      type: formData.paymentMode,
                      totalAmount: formData.amount,
                      cashAmount: formData.cashAmount,
                      onlineAmount: formData.onlineAmount
                    }}
                    title="Payment Mode"
                    description="How was this income received?"
                  />
                </FormSection>
                
                <FormSection
                  title="Notes"
                  summary={formData.notes ? formData.notes.slice(0, 60) : 'None'}
                >
                  <Textarea
                    id="notes"
                    value={formData.notes}
                    onChange={(e) => setFormData({...formData, notes: e.target.value})}
                    placeholder="Additional notes"
                    rows={2}
                    className="mt-1 resize-none"
                  />
                </FormSection>
                
                <div className="flex flex-col sm:flex-row justify-end gap-2 sm:gap-3 pt-3 border-t">
                  <Button 
                    type="button" 
                    variant="outline" 
                    onClick={() => setIsDialogOpen(false)}
                    className="w-full sm:w-auto"
                  >
                    Cancel
                  </Button>
                  <Button 
                    type="submit" 
                    className="bg-gradient-to-r from-green-600 to-blue-600 w-full sm:w-auto"
                  >
                    {editingEntry ? 'Update Income' : 'Add Income'}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Income Entries */}
      <Card className="border-0 shadow-md">
        {/* Tighter on a phone: the default card padding spent most of a screen on a
            two-line heading before a single entry was visible. */}
        <CardHeader className="p-4 pb-3 sm:p-6">
          <CardTitle className="text-base sm:text-lg">Income History</CardTitle>
          <CardDescription className="text-xs sm:text-sm">
            All income entries including sales and custom sources
          </CardDescription>
        </CardHeader>
        <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
          {showSkeleton ? (
            <div className="space-y-4">
              {[...Array(5)].map((_, i) => (
                <div key={i} className="animate-pulse flex items-center space-x-4 p-4 border rounded-lg">
                  <div className="h-4 bg-gray-200 rounded w-1/4"></div>
                  <div className="h-4 bg-gray-200 rounded w-1/4"></div>
                  <div className="h-4 bg-gray-200 rounded w-1/4"></div>
                  <div className="h-4 bg-gray-200 rounded w-1/4"></div>
                </div>
              ))}
            </div>
          ) : incomeEntries.length > 0 ? (
            <div className="space-y-3">
              {/*
                The scroll box exists only from `sm` upwards. On a phone a nested scroller
                steals the flick that was meant for the page, and there is nothing on screen
                to say where one ends and the other begins.
              */}
              <div className="space-y-2.5 sm:max-h-[30rem] sm:overflow-y-auto sm:pr-2">
                {incomeEntries.slice(0, visibleCount).map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border p-3 transition-colors hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800/50 sm:p-4"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:gap-3">
                        <div
                          className={`mt-0.5 shrink-0 rounded-full p-2 ${
                            entry.type === 'billing'
                              ? 'bg-blue-100 dark:bg-blue-900/40'
                              : 'bg-green-100 dark:bg-green-900/40'
                          }`}
                        >
                          {entry.type === 'billing' ? (
                            <Receipt className="h-4 w-4 text-blue-600" />
                          ) : (
                            <DollarSign className="h-4 w-4 text-green-600" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="break-words text-sm font-medium sm:text-base">
                            {entry.type === 'billing'
                              ? entry.billNumber || entry.billId
                              : entry.sourceName}
                            {entry.instalment && (
                              <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-normal text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                                {entry.instalment}
                              </span>
                            )}
                            {entry.importedFrom && (
                              <span
                                className="ml-2 rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-normal text-violet-800 dark:bg-violet-900/40 dark:text-violet-300"
                                title={`Imported from ${entry.importedFrom}`}
                              >
                                Imported
                              </span>
                            )}
                          </div>
                          {entry.type === 'billing' && (entry.billBalance || 0) > 0.5 && (
                            <div className="mt-0.5 text-xs text-red-600 dark:text-red-400">
                              Still pending on this bill: ₹{(entry.billBalance || 0).toLocaleString()}
                            </div>
                          )}
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600 dark:text-gray-400 sm:text-sm">
                            {entry.customerName && (
                              <span className="flex min-w-0 max-w-full items-center">
                                <User className="mr-1 h-3 w-3 shrink-0" />
                                <span className="truncate">{entry.customerName}</span>
                              </span>
                            )}
                            {entry.category && (
                              <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[11px] dark:bg-gray-700">
                                {entry.category}
                              </span>
                            )}
                            {entry.paymentMode === 'cash' && (
                              <span className="flex items-center rounded bg-green-100 px-1.5 py-0.5 text-[11px] text-green-800 dark:bg-green-900/40 dark:text-green-300">
                                <Banknote className="mr-1 h-3 w-3" />
                                Cash
                              </span>
                            )}
                            {entry.paymentMode === 'online' && (
                              <span className="flex items-center rounded bg-blue-100 px-1.5 py-0.5 text-[11px] text-blue-800 dark:bg-blue-900/40 dark:text-blue-300">
                                <CreditCard className="mr-1 h-3 w-3" />
                                Online
                              </span>
                            )}
                            {entry.paymentMode === 'split' && (
                              <span className="flex items-center rounded bg-purple-100 px-1.5 py-0.5 text-[11px] text-purple-800 dark:bg-purple-900/40 dark:text-purple-300">
                                <ArrowLeftRight className="mr-1 h-3 w-3" />
                                Split
                              </span>
                            )}
                            <span className="flex items-center whitespace-nowrap">
                              <Calendar className="mr-1 h-3 w-3 shrink-0" />
                              {formatDate(entry.date)}
                            </span>
                          </div>
                          {entry.notes && (
                            <div className="mt-1 break-words text-xs text-gray-500">{entry.notes}</div>
                          )}
                          {entry.paymentMode === 'split' && (
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-gray-400">
                              <span className="flex items-center">
                                <Banknote className="mr-1 h-3 w-3 text-green-600" />
                                Cash: ₹{(entry.cashAmount || 0).toLocaleString()}
                              </span>
                              <span className="flex items-center">
                                <CreditCard className="mr-1 h-3 w-3 text-blue-600" />
                                Online: ₹{(entry.onlineAmount || 0).toLocaleString()}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* On a phone the amount and the buttons share one strip under the
                          details, so nothing has to compete for the same line. */}
                      <div className="flex items-center justify-between gap-3 border-t border-gray-100 pt-2 dark:border-gray-700 sm:justify-end sm:border-0 sm:pt-0">
                        <div className="sm:text-right">
                          <div className="font-bold text-green-600">
                            ₹{entry.amount.toLocaleString()}
                          </div>
                          <div className="text-xs text-gray-500">
                            {entry.type === 'billing' ? 'collected' : 'custom'}
                          </div>
                        </div>
                        {entry.type === 'custom' && (
                          <div className="flex shrink-0 gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleEdit(entry)}
                              aria-label={`Edit ${entry.sourceName || 'income entry'}`}
                              className="h-9 w-9 p-0 text-blue-600 hover:bg-blue-50 hover:text-blue-800"
                            >
                              <Edit2 className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDelete(entry)}
                              aria-label={`Delete ${entry.sourceName || 'income entry'}`}
                              className="h-9 w-9 p-0 text-red-600 hover:bg-red-50 hover:text-red-800"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {incomeEntries.length > visibleCount && (
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
                >
                  Show {Math.min(PAGE_SIZE, incomeEntries.length - visibleCount)} more
                  <span className="ml-1 text-gray-500">
                    ({incomeEntries.length - visibleCount} left)
                  </span>
                </Button>
              )}
            </div>
          ) : (
            <div className="text-center py-12">
              <DollarSign className="h-12 w-12 text-gray-400 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-2">No Income Entries</h3>
              <p className="text-gray-600 mb-4">Start by adding your first income entry or wait for billing data.</p>
              <Button 
                onClick={() => {
                  resetForm();
                  setIsDialogOpen(true);
                }} 
                className="bg-gradient-to-r from-green-600 to-blue-600"
              >
                <Plus className="h-4 w-4 mr-2" />
                Add First Income
              </Button>
            </div>
          )}
        </CardContent>
      </Card>


    </div>
  );
};

export default IncomeTab;
