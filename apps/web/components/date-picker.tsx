"use client";

import * as Popover from "@radix-ui/react-popover";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import { useState } from "react";
import { DayPicker, type ChevronProps } from "react-day-picker";
import { id as localeId } from "react-day-picker/locale/id";

type DatePickerProps = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  className?: string;
  "aria-label"?: string;
};

const label = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" });

function toDate(value: string | undefined): Date | undefined {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match) return undefined;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function toValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function todayValue(): string {
  return toValue(new Date());
}

const CHEVRON = { left: ChevronLeft, right: ChevronRight, up: ChevronUp, down: ChevronDown } as const;

function Chevron({ orientation = "left", className }: ChevronProps) {
  const Icon = CHEVRON[orientation];
  return <Icon className={`h-4 w-4 ${className ?? ""}`} aria-hidden="true" />;
}

export function DatePicker({ id, value, onChange, min, max, className = "", "aria-label": ariaLabel }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const selected = toDate(value);
  const minDate = toDate(min);
  const maxDate = toDate(max);
  const disabled = [
    ...(minDate ? [{ before: minDate }] : []),
    ...(maxDate ? [{ after: maxDate }] : []),
  ];

  function pick(next: string) {
    onChange(next);
    setOpen(false);
  }

  function pickToday() {
    const today = todayValue();
    pick(max && today > max ? max : today);
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        id={id}
        aria-label={ariaLabel}
        className={`inline-flex items-center gap-2 rounded-lg text-sm font-medium tabular-nums outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-primary/30 data-[state=open]:text-primary ${className}`}
      >
        <span>{selected ? label.format(selected) : "Pilih tanggal"}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 text-muted transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={10}
          collisionPadding={12}
          className="z-[60] rounded-2xl border border-border bg-surface p-3 text-foreground shadow-xl shadow-black/10"
        >
          <DayPicker
            mode="single"
            required
            selected={selected}
            onSelect={(date) => pick(toValue(date))}
            defaultMonth={selected ?? maxDate}
            startMonth={minDate}
            endMonth={maxDate}
            disabled={disabled}
            locale={localeId}
            weekStartsOn={1}
            showOutsideDays
            fixedWeeks
            autoFocus
            components={{ Chevron }}
            classNames={{
              root: "text-sm",
              months: "relative",
              month: "space-y-2",
              month_caption: "flex h-9 items-center justify-center",
              caption_label: "font-semibold capitalize",
              nav: "absolute inset-x-0 top-0 z-10 flex items-center justify-between",
              button_previous:
                "inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-foreground disabled:pointer-events-none disabled:opacity-30",
              button_next:
                "inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-foreground disabled:pointer-events-none disabled:opacity-30",
              month_grid: "border-collapse",
              weekday: "h-8 w-10 text-[11px] font-semibold uppercase text-muted",
              day: "p-0.5 text-center",
              day_button:
                "h-9 w-9 rounded-xl tabular-nums outline-none transition-colors hover:bg-primary-soft hover:text-primary focus-visible:ring-2 focus-visible:ring-primary/40",
              selected:
                "[&>button]:bg-primary [&>button]:font-semibold [&>button]:text-primary-foreground [&>button]:shadow-sm [&>button]:shadow-primary/30 [&>button:hover]:bg-primary-hover [&>button:hover]:text-primary-foreground",
              today: "[&>button]:font-bold [&>button]:ring-1 [&>button]:ring-inset [&>button]:ring-primary/50",
              outside: "[&>button]:text-muted [&>button]:opacity-50",
              disabled: "[&>button]:pointer-events-none [&>button]:opacity-25",
            }}
          />
          <div className="mt-2 flex justify-between gap-2 border-t border-border pt-2">
            <button
              type="button"
              onClick={pickToday}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-primary transition-colors hover:bg-primary-soft"
            >
              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
              Hari ini
            </button>
            <Popover.Close className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:bg-surface-2 hover:text-foreground">
              Tutup
            </Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
