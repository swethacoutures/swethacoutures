
import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NumberInput } from '@/components/ui/number-input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { DatePicker } from '@/components/ui/date-picker';
import { Plus, Package, Users, DollarSign, Calendar, Tag, Edit2, Trash2, Settings, BarChart3, Banknote, CreditCard, ArrowLeftRight } from 'lucide-react';
import { collection, addDoc, getDocs, query, where, Timestamp, orderBy, updateDoc, deleteDoc, doc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { toast } from '@/hooks/use-toast';
import { useConfirm } from '@/components/ui/confirm-dialog';
import CategoryBreakdown from './CategoryBreakdown';
import CategoryInput from '../CategoryInput';
import { FormSection } from '@/components/ui/form-section';
import PaymentModeSelector, { PaymentBreakdown } from './PaymentModeSelector';
import { isInRange } from '@/utils/financeReports';

interface ExpensesTabProps {
  dateRange: { start: Timestamp; end: Timestamp } | null;
  onDataChange: () => void;
  loading: boolean;
}

interface ExpenseEntry {
  /** Set when the entry came from an uploaded bank statement. */
  importedFrom?: string;
  importBatchId?: string;
  id: string;
  expenseName?: string;
  category?: string;
  amount: number;
  date: any;
  notes?: string;
  itemName?: string;
  supplier?: string;
  staffName?: string;
  hours?: number;
  type: 'inventory' | 'salary' | 'custom';
  // Payment mode tracking
  paymentMode?: 'cash' | 'online' | 'split';
  cashAmount?: number;
  onlineAmount?: number;
}

interface StaffMember {
  id: string;
  name: string;
  salaryAmount?: number;
  salaryMode: 'monthly' | 'daily' | 'hourly';
  // New salary fields
  paidSalary?: number;
  bonus?: number;
  [key: string]: any;
}

/**
 * How many entries are drawn before the "show more" button appears.
 *
 * The list used to be a fixed-height box with its own scrollbar, which on a phone is a
 * scroll trap — a flick inside it moves the list, a flick just outside moves the page, and
 * nothing on screen marks the boundary. The box is now only present from `sm` upwards, so
 * on a phone the page grows instead; the count has to be capped because an all-time filter
 * is thousands of rows.
 */
const PAGE_SIZE = 20;

const ExpensesTab = ({ dateRange, onDataChange, loading }: ExpensesTabProps) => {
  const confirm = useConfirm();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  /**
   * This tab's own fetch, which is not the page's.
   *
   * The `loading` prop tracks the summary cards; this list reads inventory, every staff
   * member's attendance and the custom expenses, and finishes several seconds later. While
   * it ran, the tab said "No Expense Entries" and "Total: ₹0" — flatly contradicting the
   * ₹74,005 on the card directly above it.
   */
  const [fetching, setFetching] = useState(true);
  const [showCategoryBreakdown, setShowCategoryBreakdown] = useState(false);
  const [expenseEntries, setExpenseEntries] = useState<ExpenseEntry[]>([]);
  const [editingEntry, setEditingEntry] = useState<ExpenseEntry | null>(null);
  
  const [formData, setFormData] = useState({
    expenseName: '',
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

  // Helper function to calculate monthly salary based on new logic
  const calculateMonthlySalary = (staff: StaffMember) => {
    const paidSalary = staff.paidSalary || 0;
    const bonus = staff.bonus || 0;
    const actualSalary = staff.salaryAmount || 0;
    
    // If both paid salary and bonus are entered, use their sum
    if (paidSalary > 0 && bonus > 0) {
      return paidSalary + bonus;
    }
    // If only paid salary is entered, use it
    if (paidSalary > 0) {
      return paidSalary;
    }
    // Otherwise, use actual salary
    return actualSalary;
  };

  const fetchExpenseData = async () => {
    setFetching(true);
    try {
      let expenseData: ExpenseEntry[] = [];
      
      // Fetch inventory purchases (client-side date filter for consistency)
      const inventorySnapshot = await getDocs(collection(db, 'inventory'));
      const inventoryEntries = inventorySnapshot.docs
        .filter(doc => doc.data().cost && doc.data().broughtAt && isInRange(doc.data().broughtAt, dateRange))
        .map(doc => ({
          id: doc.id,
          amount: doc.data().cost || 0,
          date: doc.data().broughtAt,
          itemName: doc.data().itemName || doc.data().name || 'Unknown Item',
          supplier: doc.data().supplier || 'Unknown Supplier',
          type: 'inventory' as const
        }));
      
      // Fetch staff salary data - Enhanced calculation
      const salaryEntries: ExpenseEntry[] = [];
      
      try {
        // Fetch all staff members
        const staffQuery = query(collection(db, 'staff'));
        const staffSnapshot = await getDocs(staffQuery);
        const staffMembers = staffSnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data()
        })) as StaffMember[];

        // Calculate salary for each staff member in the date range
        for (const staff of staffMembers) {
          const monthlySalaryAmount = calculateMonthlySalary(staff);
          if (!monthlySalaryAmount || monthlySalaryAmount <= 0) continue;

          let salaryAmount = 0;
          let salaryDate = dateRange?.end || Timestamp.now();

          if (staff.salaryMode === 'monthly') {
            // For monthly salary, check if the date range includes any part of a month
            if (dateRange) {
              const startMonth = dateRange.start.toDate().getMonth();
              const startYear = dateRange.start.toDate().getFullYear();
              const endMonth = dateRange.end.toDate().getMonth();
              const endYear = dateRange.end.toDate().getFullYear();
              
              // Calculate monthly salary for each month in the range
              const monthsInRange = new Set();
              let currentDate = new Date(dateRange.start.toDate());
              while (currentDate <= dateRange.end.toDate()) {
                const monthKey = `${currentDate.getFullYear()}-${currentDate.getMonth()}`;
                monthsInRange.add(monthKey);
                currentDate.setMonth(currentDate.getMonth() + 1);
              }
              
              salaryAmount = monthlySalaryAmount * monthsInRange.size;
            } else {
              // If no date range, use current month
              salaryAmount = monthlySalaryAmount;
            }
          } else {
            // For daily/hourly, calculate based on attendance (client-side date filter)
            const attendanceSnapshot = await getDocs(query(
              collection(db, 'attendance'),
              where('staffId', '==', staff.id),
              where('status', '==', 'confirmed')
            ));
            const attDocs = attendanceSnapshot.docs.filter(d => isInRange(d.data().date, dateRange));
            const attendanceCount = attDocs.length;

            if (staff.salaryMode === 'daily') {
              // If no attendance records but we're looking at current date, assume at least one day
              const workingDays = attendanceCount > 0 ? attendanceCount :
                (dateRange ? 0 : 1); // Default to 1 day if no date range and no records

              if (workingDays > 0) {
                salaryAmount = monthlySalaryAmount * workingDays;
              }
            } else if (staff.salaryMode === 'hourly') {
              let totalHours = 0;

              if (attendanceCount > 0) {
                // Calculate based on actual attendance records
                attDocs.forEach(doc => {
                  const attendanceData = doc.data();
                  totalHours += attendanceData.hoursWorked || 8; // Default 8 hours if not specified
                });
              } else if (!dateRange) {
                // If no records but looking at current date, assume standard hours
                totalHours = 8; // Default to 8 hours if no date range specified
              }
              
              if (totalHours > 0) {
                salaryAmount = monthlySalaryAmount * totalHours;
                console.log(`Hourly salary calculation for ${staff.name}: ${totalHours} hours × ₹${monthlySalaryAmount} = ₹${salaryAmount}`);
              }
            }
          }

          if (salaryAmount > 0) {
            salaryEntries.push({
              id: `salary-${staff.id}-${salaryDate.toMillis()}`,
              amount: salaryAmount,
              date: salaryDate,
              staffName: staff.name || 'Unknown Staff',
              expenseName: `${staff.name} Salary`,
              notes: `${staff.salaryMode} salary for ${staff.name}`,
              category: 'Staff Salaries',
              type: 'salary'
            });
          }
        }
      } catch (error) {
        console.error('Error calculating staff salaries:', error);
      }
      
      // Fetch custom expenses (client-side date filter)
      const expensesSnapshot = await getDocs(collection(db, 'expenses'));
      const customEntries = expensesSnapshot.docs
        .filter(doc => isInRange(doc.data().date || doc.data().createdAt, dateRange))
        .map(doc => ({
          id: doc.id,
          ...doc.data(),
          type: 'custom' as const
        })) as ExpenseEntry[];
      
      expenseData = [...inventoryEntries, ...salaryEntries, ...customEntries].sort((a, b) => {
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
      
      setExpenseEntries(expenseData);
    } catch (error) {
      console.error('Error fetching expense data:', error);
      toast({
        title: "Error",
        description: "Failed to fetch expense data",
        variant: "destructive",
      });
    } finally {
      setFetching(false);
    }
  };

  useEffect(() => {
    fetchExpenseData();
    // A new period starts at the top of its own list, not part-way down the last one's.
    setVisibleCount(PAGE_SIZE);
  }, [dateRange]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const expenseData = {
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
        await updateDoc(doc(db, 'expenses', editingEntry.id), expenseData);
        toast({
          title: "Success",
          description: "Expense entry updated successfully",
        });
      } else {
        await addDoc(collection(db, 'expenses'), expenseData);
        toast({
          title: "Success",
          description: "Expense entry added successfully",
        });
      }

      setIsDialogOpen(false);
      setEditingEntry(null);
      setFormData({
        expenseName: '',
        category: '',
        amount: 0,
        date: new Date(),
        notes: '',
        paymentMode: 'cash',
        cashAmount: 0,
        onlineAmount: 0
      });
      
      fetchExpenseData();
      onDataChange();
    } catch (error) {
      console.error('Error saving expense:', error);
      toast({
        title: "Error",
        description: "Failed to save expense entry",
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

  const handleEdit = (entry: ExpenseEntry) => {
    if (entry.type !== 'custom') {
      toast({
        title: "Cannot Edit",
        description: "Only custom expenses can be edited. Inventory and salary expenses are managed separately.",
        variant: "destructive",
      });
      return;
    }

    setEditingEntry(entry);
    setFormData({
      expenseName: entry.expenseName || '',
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

  const handleDelete = async (entry: ExpenseEntry) => {
    if (entry.type !== 'custom') {
      toast({
        title: "Cannot Delete",
        description: "Only custom expenses can be deleted. Inventory and salary expenses are managed separately.",
        variant: "destructive",
      });
      return;
    }

    const accepted = await confirm({
      title: 'Delete this expense entry?',
      description: 'It is removed from the expense history and from every total that includes it. This cannot be undone.',
      confirmLabel: 'Delete entry',
      destructive: true,
    });
    if (accepted) {
      try {
        await deleteDoc(doc(db, 'expenses', entry.id));
        toast({
          title: "Success",
          description: "Expense entry deleted successfully",
        });
        fetchExpenseData();
        onDataChange();
      } catch (error) {
        console.error('Error deleting expense:', error);
        toast({
          title: "Error",
          description: "Failed to delete expense entry",
          variant: "destructive",
        });
      }
    }
  };

  const resetForm = () => {
    setFormData({
      expenseName: '',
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

  const totalExpenses = expenseEntries.reduce((sum, entry) => sum + (entry.amount || 0), 0);

  /**
   * Only while there is genuinely nothing to show. A refresh after an edit updates the list
   * in place rather than blanking the page the admin is reading.
   */
  const showSkeleton = (loading || fetching) && expenseEntries.length === 0;

  if (showCategoryBreakdown) {
    return (
      <CategoryBreakdown 
        type="expense" 
        dateRange={dateRange} 
        onBack={() => setShowCategoryBreakdown(false)} 
      />
    );
  }

  const getExpenseIcon = (type: string) => {
    switch (type) {
      case 'inventory':
        return <Package className="h-4 w-4 text-blue-600" />;
      case 'salary':
        return <Users className="h-4 w-4 text-purple-600" />;
      default:
        return <DollarSign className="h-4 w-4 text-red-600" />;
    }
  };

  const getExpenseColor = (type: string) => {
    switch (type) {
      case 'inventory':
        return 'bg-blue-100';
      case 'salary':
        return 'bg-purple-100';
      default:
        return 'bg-red-100';
    }
  };

  return (
    <div className="space-y-6">
      {/* Add Expense Button */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold sm:text-xl">Expense Entries</h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Total: {showSkeleton ? '…' : `₹${totalExpenses.toLocaleString()}`}
          </p>
        </div>
        {/* Two equal halves on a phone, so neither button is crushed by the other. */}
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
                className="w-full bg-gradient-to-r from-red-600 to-pink-600 sm:w-auto"
                onClick={resetForm}
              >
                <Plus className="mr-2 h-4 w-4 shrink-0" />
                Add Expense
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-[95vw] w-full sm:max-w-lg md:max-w-xl lg:max-w-2xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle className="text-base sm:text-lg">
                  {editingEntry ? 'Edit Expense Entry' : 'Add Expense Entry'}
                </DialogTitle>
                <DialogDescription className="text-sm">
                  {editingEntry ? 'Update the expense entry details.' : 'Add a custom expense to track business costs.'}
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={handleSubmit} className="space-y-3 sm:space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:gap-4">
                  <div>
                    <Label htmlFor="expenseName" className="text-sm font-medium">Expense Name</Label>
                    <Input
                      id="expenseName"
                      value={formData.expenseName}
                      onChange={(e) => setFormData({...formData, expenseName: e.target.value})}
                      placeholder="e.g., Office Rent, Material Purchase"
                      className="mt-1"
                      required
                    />
                  </div>
                  <div>
                    <Label htmlFor="category" className="text-sm font-medium">Category</Label>
                    <CategoryInput
                      value={formData.category}
                      onChange={(value) => setFormData({...formData, category: value})}
                      type="expense"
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
                    description="How was this expense paid?"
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
                    className="bg-gradient-to-r from-red-600 to-pink-600 w-full sm:w-auto"
                  >
                    {editingEntry ? 'Update Expense' : 'Add Expense'}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Expense Entries */}
      <Card className="border-0 shadow-md">
        {/* Tighter on a phone — see the same note on the income list. */}
        <CardHeader className="p-4 pb-3 sm:p-6">
          <CardTitle className="text-base sm:text-lg">Expense History</CardTitle>
          <CardDescription className="text-xs sm:text-sm">
            All expense entries including inventory, salaries, and custom expenses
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
          ) : expenseEntries.length > 0 ? (
            <div className="space-y-3">
              {/* Scroll box from `sm` upwards only — see PAGE_SIZE. */}
              <div className="space-y-2.5 sm:max-h-[30rem] sm:overflow-y-auto sm:pr-2">
                {expenseEntries.slice(0, visibleCount).map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border p-3 transition-colors hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800/50 sm:p-4"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:gap-3">
                        <div className={`mt-0.5 shrink-0 rounded-full p-2 ${getExpenseColor(entry.type)}`}>
                          {getExpenseIcon(entry.type)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="break-words text-sm font-medium sm:text-base">
                            {entry.type === 'inventory'
                              ? entry.itemName
                              : entry.type === 'salary'
                                ? `${entry.staffName} Salary`
                                : entry.expenseName || 'Expense'}
                            {entry.importedFrom && (
                              <span
                                className="ml-2 rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-normal text-violet-800 dark:bg-violet-900/40 dark:text-violet-300"
                                title={`Imported from ${entry.importedFrom}`}
                              >
                                Imported
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600 dark:text-gray-400 sm:text-sm">
                            {entry.supplier && (
                              <span className="flex min-w-0 max-w-full items-center">
                                <Tag className="mr-1 h-3 w-3 shrink-0" />
                                <span className="truncate">{entry.supplier}</span>
                              </span>
                            )}
                            {entry.hours && (
                              <span className="flex items-center whitespace-nowrap">
                                <Calendar className="mr-1 h-3 w-3" />
                                {entry.hours}h
                              </span>
                            )}
                            {entry.category && entry.type === 'custom' && (
                              <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[11px] dark:bg-gray-700">
                                {entry.category}
                              </span>
                            )}
                            {entry.type === 'custom' && entry.paymentMode === 'cash' && (
                              <span className="flex items-center rounded bg-green-100 px-1.5 py-0.5 text-[11px] text-green-800 dark:bg-green-900/40 dark:text-green-300">
                                <Banknote className="mr-1 h-3 w-3" />
                                Cash
                              </span>
                            )}
                            {entry.type === 'custom' && entry.paymentMode === 'online' && (
                              <span className="flex items-center rounded bg-blue-100 px-1.5 py-0.5 text-[11px] text-blue-800 dark:bg-blue-900/40 dark:text-blue-300">
                                <CreditCard className="mr-1 h-3 w-3" />
                                Online
                              </span>
                            )}
                            {entry.type === 'custom' && entry.paymentMode === 'split' && (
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
                          {entry.paymentMode === 'split' && entry.type === 'custom' && (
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

                      {/* Amount and actions share one strip below the details on a phone. */}
                      <div className="flex items-center justify-between gap-3 border-t border-gray-100 pt-2 dark:border-gray-700 sm:justify-end sm:border-0 sm:pt-0">
                        <div className="sm:text-right">
                          <div className="font-bold text-red-600">
                            ₹{entry.amount.toLocaleString()}
                          </div>
                          <div className="text-xs capitalize text-gray-500">{entry.type}</div>
                        </div>
                        {entry.type === 'custom' && (
                          <div className="flex shrink-0 gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleEdit(entry)}
                              aria-label={`Edit ${entry.expenseName || 'expense entry'}`}
                              className="h-9 w-9 p-0 text-blue-600 hover:bg-blue-50 hover:text-blue-800"
                            >
                              <Edit2 className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDelete(entry)}
                              aria-label={`Delete ${entry.expenseName || 'expense entry'}`}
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

              {expenseEntries.length > visibleCount && (
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
                >
                  Show {Math.min(PAGE_SIZE, expenseEntries.length - visibleCount)} more
                  <span className="ml-1 text-gray-500">
                    ({expenseEntries.length - visibleCount} left)
                  </span>
                </Button>
              )}
            </div>
          ) : (
            <div className="text-center py-12">
              <DollarSign className="h-12 w-12 text-gray-400 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-2">No Expense Entries</h3>
              <p className="text-gray-600 mb-4">Start by adding your first expense entry.</p>
              <Button 
                onClick={() => {
                  resetForm();
                  setIsDialogOpen(true);
                }} 
                className="bg-gradient-to-r from-red-600 to-pink-600"
              >
                <Plus className="h-4 w-4 mr-2" />
                Add First Expense
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default ExpensesTab;
