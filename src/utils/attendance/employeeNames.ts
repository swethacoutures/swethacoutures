/**
 * Who a device number belongs to.
 *
 * A punch carries a PIN and nothing else — the fingerprint terminal sends "user 4 pressed
 * at 09:02", never a name. The name is stitched on afterwards from whatever the app knows,
 * and it is stitched on at WRITE time: `attendanceRecords.employeeName` and
 * `devicePunches.employeeName` are snapshots taken the moment the row was stored.
 *
 * That is why names go missing. A person's very first punches arrive before anybody has
 * typed their name in, so those rows are stamped with the PIN and keep it forever; a later
 * rename on the Employees page fixes the employee record and leaves every stored row still
 * saying "4". Reading the stored name is reading history, and history is exactly what is
 * wrong.
 *
 * So the screens resolve the name from the ID every time they render, through this module.
 * The stored name stays as a last resort for a code nothing is known about any more.
 */

/** The fields of a `staff` document this module needs. */
export interface StaffNameSource {
  id: string;
  name?: string;
  attendanceEmpCode?: string;
}

/** The fields of an `attendanceEmployees` document this module needs. */
export interface AttendanceNameSource {
  empCode: string;
  name?: string;
  linkedStaffId?: string;
}

/** A stored name that is really just the PIN wearing a name's clothes. */
const isPlaceholder = (name: string | undefined, empCode: string) => {
  const trimmed = (name || '').trim();
  return trimmed === '' || trimmed === String(empCode).trim();
};

export interface EmployeeNameResolver {
  /**
   * The best name known for a device number.
   *
   * `storedName` is whatever the row itself carries; it is used only when nothing else
   * knows the code. When nothing knows it at all the code is returned, so a row always
   * shows something a human can act on rather than an empty cell.
   */
  resolve: (empCode: string, storedName?: string) => string;
  /** Every code we have a real name for. Handy for spotting the ones we do not. */
  nameByCode: Map<string, string>;
}

/**
 * Builds the code → name lookup, preferring the source an admin controls.
 *
 * Order matters. The Employees page is where a human types a real name, so a staff record
 * pointing at this code wins; the attendance employee's own name comes next (it may have
 * been filled in from the device's USERINFO upload, which is real but can be a nickname or
 * an abbreviation the machine's keypad allowed); and only then the name frozen into the
 * row. A placeholder — blank, or the PIN repeated — is skipped at every level, which is
 * what stops "4" from being treated as somebody's name.
 */
export function buildNameResolver(
  employees: AttendanceNameSource[],
  staff: StaffNameSource[] = []
): EmployeeNameResolver {
  const staffById = new Map(staff.map((member) => [member.id, (member.name || '').trim()]));
  const nameByCode = new Map<string, string>();

  // Lowest precedence first, so each better source overwrites the one before it.
  for (const employee of employees) {
    const code = String(employee.empCode || '').trim();
    if (!code) continue;
    if (!isPlaceholder(employee.name, code)) {
      nameByCode.set(code, employee.name!.trim());
    }
    const linked = staffById.get(employee.linkedStaffId || '');
    if (linked && !isPlaceholder(linked, code)) {
      nameByCode.set(code, linked);
    }
  }

  // `staff.attendanceEmpCode` is the admin's own answer to "who is number 4", and it is set
  // on the Employees page before the person has ever touched the machine. It wins outright.
  for (const member of staff) {
    const code = (member.attendanceEmpCode || '').trim();
    const name = (member.name || '').trim();
    if (!code || isPlaceholder(name, code)) continue;
    nameByCode.set(code, name);
  }

  return {
    nameByCode,
    resolve: (empCode, storedName) => {
      const code = String(empCode ?? '').trim();
      const known = nameByCode.get(code);
      if (known) return known;
      if (!isPlaceholder(storedName, code)) return (storedName || '').trim();
      return code || 'Unknown';
    },
  };
}

/**
 * Applies the resolved names back onto the employee list.
 *
 * The payroll table, the employee filters and the CSV exports all read `employee.name`
 * directly. Rewriting it once here means they show the same name as the records do without
 * each of them having to know how a name is worked out.
 */
export function withResolvedNames<T extends AttendanceNameSource>(
  employees: T[],
  resolver: EmployeeNameResolver
): T[] {
  return employees.map((employee) => {
    const resolved = resolver.resolve(employee.empCode, employee.name);
    return resolved === employee.name ? employee : { ...employee, name: resolved };
  });
}
