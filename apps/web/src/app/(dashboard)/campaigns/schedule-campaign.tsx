"use client";

import { Button } from "@usesend/ui/src/button";
import { Input } from "@usesend/ui/src/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@usesend/ui/src/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@usesend/ui/src/popover";
import { parseSchedule, isFutureSchedule } from "~/lib/schedule";
import { api } from "~/trpc/react";
import React, { useEffect, useRef, useState } from "react";
import { toast } from "@usesend/ui/src/toaster";
import { Calendar as CalendarIcon } from "lucide-react";
import { Calendar } from "@usesend/ui/src/calendar";
import { Campaign } from "@prisma/client";
import { format } from "date-fns";

// Today's DST transition must not change the labels for another day.
const timeOptions = Array.from({ length: 96 }, (_, index) => {
  const hour = Math.floor(index / 4);
  const minute = String((index % 4) * 15).padStart(2, "0");
  return {
    minutes: index * 15,
    label: `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`,
  };
});

export const ScheduleCampaign: React.FC<{
  campaign: Partial<Campaign> & { id: string };
  onScheduled?: () => void;
  beforeSchedule?: () => Promise<boolean>;
  blocked?: string;
}> = ({ campaign, onScheduled, beforeSchedule, blocked }) => {
  const [open, setOpen] = useState(false);
  const [scheduleInput, setScheduleInput] = useState("");
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [pickerDay, setPickerDay] = useState<Date | null>(null);
  const [now, setNow] = useState(Date.now);
  const valid = isFutureSchedule(selectedDate, now);
  const [isConfirmNow, setIsConfirmNow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scheduleMutation = api.campaign.scheduleCampaign.useMutation();
  const [saving, setSaving] = useState(false);
  const attempt = useRef(0);
  const busy = saving || scheduleMutation.isPending;
  useEffect(
    () => () => {
      attempt.current++;
    },
    [],
  );
  const utils = api.useUtils();
  const scheduledAtTimestamp = campaign.scheduledAt
    ? new Date(campaign.scheduledAt).getTime()
    : null;

  useEffect(() => {
    if (!open) return;

    setIsConfirmNow(false);
    setNow(Date.now());
    if (scheduledAtTimestamp != null && Number.isFinite(scheduledAtTimestamp)) {
      const scheduledDate = new Date(scheduledAtTimestamp);
      setSelectedDate(scheduledDate);
      setPickerDay(scheduledDate);
      setScheduleInput(format(scheduledDate, "yyyy-MM-dd HH:mm"));
      return;
    }

    setSelectedDate(null);
    setPickerDay(null);
    setScheduleInput("");
  }, [open, scheduledAtTimestamp]);

  useEffect(() => {
    if (!open || !selectedDate || !valid) return;
    const delay = selectedDate.getTime() - Date.now();
    if (delay <= 0) {
      setNow(Date.now());
      return;
    }
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(delay + 1, 2147483647),
    );
    return () => window.clearTimeout(timer);
  }, [open, selectedDate, now, valid]);

  const onSchedule = async (scheduledAt?: Date) => {
    if (blocked || busy) return;
    if (error) setError(null);
    if (beforeSchedule) {
      const id = ++attempt.current;
      setSaving(true);
      const saved = await beforeSchedule().catch(() => false);
      if (attempt.current !== id) return;
      setSaving(false);
      if (!saved) {
        setError(
          "Couldn’t save your latest changes. Check the draft and try again.",
        );
        return;
      }
      if (scheduledAt && !isFutureSchedule(scheduledAt, Date.now())) {
        setError("Choose a future date and time.");
        return;
      }
    }
    scheduleMutation.mutate(
      {
        campaignId: campaign.id,
        scheduledAt,
      },
      {
        onSuccess: () => {
          utils.campaign.getCampaigns.invalidate();
          utils.campaign.getCampaign.invalidate({ campaignId: campaign.id });
          setOpen(false);
          setScheduleInput("");
          setSelectedDate(null);
          setIsConfirmNow(false);
          setError(null);
          toast.success("Campaign scheduled");
          onScheduled?.();
        },
        onError: (error) => {
          setError(error.message || "Failed to schedule campaign");
        },
      },
    );
  };

  const onDialogSchedule = () => {
    if (!selectedDate || !isFutureSchedule(selectedDate, Date.now())) {
      setError("Choose a future date and time.");
      return;
    }

    onSchedule(selectedDate);
  };

  const onScheduleInputChange = (input: string) => {
    setScheduleInput(input);
    if (error) setError(null);
    setNow(Date.now());
    const parsed = parseSchedule(input);
    setSelectedDate(parsed);
    // A daylight-saving gap invalidates the local time, not the calendar day.
    const day = input.trim().match(/^(\d{4}-\d{2}-\d{2})\s/)?.[1];
    setPickerDay(parsed ?? (day ? parseSchedule(`${day} 12:00`) : null));
  };

  const getMinutesOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();

  const setDatePreserveTime = (dateOnly: Date) => {
    const time = selectedDate ? format(selectedDate, "HH:mm") : "09:00";
    onScheduleInputChange(`${format(dateOnly, "yyyy-MM-dd")} ${time}`);
  };

  const setTimePreserveDate = (minutesFromMidnight: number) => {
    if (!pickerDay && scheduleInput.trim()) {
      setError("Choose a valid calendar day before selecting a time.");
      return;
    }
    const base = pickerDay ?? new Date();
    const hours = Math.floor(minutesFromMidnight / 60);
    const minutes = minutesFromMidnight % 60;
    const time = [hours, minutes]
      .map((value) => String(value).padStart(2, "0"))
      .join(":");
    onScheduleInputChange(`${format(base, "yyyy-MM-dd")} ${time}`);
  };

  const dialogContentRef = useRef<HTMLDivElement | null>(null);

  return (
    <div className="relative flex items-center gap-2">
      {!open && blocked && (
        <span
          role="status"
          className="absolute right-0 top-full mt-1 w-max text-sm text-muted-foreground"
        >
          {blocked}
        </span>
      )}
      <Dialog
        open={open}
        onOpenChange={(_open) => {
          if (_open !== open) {
            setOpen(_open);
            if (!_open) {
              attempt.current++;
              setSaving(false);
              setError(null);
            }
          }
        }}
      >
        <DialogTrigger asChild>
          <Button variant="default" disabled={!!blocked || busy}>
            Schedule Campaign
          </Button>
        </DialogTrigger>
        <DialogContent ref={dialogContentRef}>
          <DialogHeader>
            <DialogTitle>Schedule Campaign</DialogTitle>
          </DialogHeader>
          <div className="py-2 space-y-8">
            <div>
              <label htmlFor="scheduledAt" className="block mb-2">
                Schedule at
              </label>
              <div className="relative">
                <Input
                  id="scheduledAt"
                  disabled={busy}
                  placeholder="e.g., tomorrow 9am, next monday 10:30"
                  value={scheduleInput}
                  onChange={(e) => onScheduleInputChange(e.target.value)}
                />
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground"
                      aria-label="Open date picker"
                      disabled={busy}
                    >
                      <CalendarIcon className="h-4 w-4" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    className="w-[420px]"
                    align="end"
                    container={dialogContentRef.current}
                  >
                    <label className="block text-sm mb-2">
                      Pick date & time
                    </label>
                    <div className="flex gap-4 items-start">
                      <Calendar
                        mode="single"
                        selected={pickerDay ?? undefined}
                        defaultMonth={pickerDay ?? undefined}
                        onSelect={(d) => {
                          if (d) setDatePreserveTime(d);
                        }}
                        className="rounded-md border w-[250px] h-[300px]  shrink-0 font-mono"
                      />
                      <div
                        className="h-[300px] overflow-y-auto no-scrollbar overscroll-contain rounded-md border p-1 w-[140px] min-h-0 font-mono"
                        onWheelCapture={(e) => {
                          e.stopPropagation();
                        }}
                        onTouchMoveCapture={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        {timeOptions.map((opt) => {
                          const isActive = selectedDate
                            ? getMinutesOfDay(selectedDate) === opt.minutes
                            : false;
                          return (
                            <button
                              key={opt.minutes}
                              type="button"
                              onClick={() => setTimePreserveDate(opt.minutes)}
                              className={
                                "w-full text-left text-sm px-2 py-1 rounded hover:bg-accent hover:text-accent-foreground " +
                                (isActive
                                  ? " bg-accent text-accent-foreground"
                                  : "")
                              }
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>

              <div
                aria-live="polite"
                className="font-mono mt-4 rounded p-2 text-primary border border-border text-sm"
              >
                <div>{Intl.DateTimeFormat().resolvedOptions().timeZone}</div>
                {selectedDate ? (
                  <span className="">
                    {format(selectedDate, "MMM d, yyyy HH:mm:ss xxx")}
                    {!valid && " · Choose a future time"}
                  </span>
                ) : (
                  <span>
                    {scheduleInput
                      ? "Enter a valid date and time"
                      : "No date selected"}
                  </span>
                )}
              </div>
            </div>

            {(saving || blocked) && (
              <p role="status" className="text-sm">
                {blocked ?? "Saving the latest draft…"}
              </p>
            )}
            {error && (
              <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-md border border-destructive">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-4 items-center ">
              {isConfirmNow ? (
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">
                    Are you sure you want to send this campaign now?
                  </span>
                  <Button
                    size="sm"
                    onClick={() => {
                      // Only this confirmation requests immediate delivery.
                      onSchedule();
                    }}
                    disabled={busy || !!blocked}
                  >
                    Yes
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setIsConfirmNow(false)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setIsConfirmNow(true);
                    }}
                    disabled={busy || !!blocked}
                  >
                    Send Now
                  </Button>
                  <Button
                    className="w-[130px]"
                    disabled={!valid || busy || !!blocked}
                    onClick={() => {
                      onDialogSchedule();
                    }}
                    isLoading={scheduleMutation.isPending}
                    showSpinner={true}
                  >
                    {scheduleMutation.isPending ? "Scheduling" : "Schedule"}
                  </Button>
                </>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ScheduleCampaign;
