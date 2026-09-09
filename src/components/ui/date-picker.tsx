import * as React from "react"
import { format } from "date-fns"
import { Calendar as CalendarIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"

interface DatePickerProps {
  date?: Date
  onDateChange?: (date: Date | undefined) => void
  placeholder?: string
  className?: string
}

/**
 * How long the calendar waits after the pointer leaves before closing.
 *
 * Not zero: a mouse crossing the rounded corner of the popover, or skimming the 4px gap
 * between two months, leaves for a few frames and comes straight back. Closing on that
 * would be worse than the click it replaces. Long enough to forgive the slip, short enough
 * to feel like the calendar got out of the way on its own.
 */
const HOVER_CLOSE_DELAY_MS = 300

/** True only for a real mouse. A touch screen reports a leave the instant a tap ends. */
const hasFinePointer = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(hover: hover) and (pointer: fine)").matches

export function DatePicker({ 
  date, 
  onDateChange, 
  placeholder = "Pick a date",
  className 
}: DatePickerProps) {
  /*
   * Controlled so picking a date closes the calendar.
   *
   * Left uncontrolled it stays open over the rest of the form, and inside a dialog it
   * covers the very fields you are about to fill in — the calendar has to be dismissed by
   * hunting for a gap to click. Choosing a date IS the end of the interaction, so that is
   * where it closes; Escape and an outside click still work as they always did.
   */
  const [open, setOpen] = React.useState(false)
  const closeTimer = React.useRef<number>()

  const cancelClose = React.useCallback(() => {
    if (closeTimer.current !== undefined) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = undefined
    }
  }, [])

  // Never leave a timer pointing at an unmounted component.
  React.useEffect(() => cancelClose, [cancelClose])

  /*
   * Moving the mouse off the calendar dismisses it.
   *
   * Opening a date field and then deciding not to change it used to need a second,
   * unrelated click somewhere harmless just to get the panel out of the way — a step that
   * exists only because the panel was there. Moving away IS the decision, so that is what
   * closes it. Only for a mouse: on a phone the pointer "leaves" the moment a finger
   * lifts, which would shut the calendar on the way to the first tap.
   */
  const scheduleClose = React.useCallback(() => {
    if (!hasFinePointer()) return
    cancelClose()
    closeTimer.current = window.setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY_MS)
  }, [cancelClose])

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        cancelClose()
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant={"outline"}
          className={cn(
            "w-full justify-start text-left font-normal min-w-0",
            !date && "text-muted-foreground",
            className
          )}
          title={date ? format(date, "PPP") : placeholder}
          // The trigger counts as part of the calendar: crossing back over the button on
          // the way out must not close what the pointer is still on top of.
          onMouseEnter={cancelClose}
          onMouseLeave={() => open && scheduleClose()}
        >
          <CalendarIcon className="mr-2 h-4 w-4 flex-shrink-0" />
          <span className="truncate overflow-hidden text-ellipsis block min-w-0">
            {date ? format(date, "MMM d, yyyy") : placeholder}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-auto p-0"
        align="start"
        onMouseEnter={cancelClose}
        onMouseLeave={scheduleClose}
      >
        <Calendar
          mode="single"
          selected={date}
          onSelect={(next) => {
            cancelClose()
            onDateChange?.(next)
            setOpen(false)
          }}
          initialFocus
          className="p-3 pointer-events-auto"
        />
      </PopoverContent>
    </Popover>
  )
}
