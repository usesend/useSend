import { parse } from "chrono-node";
import { format, isValid, parse as parseExact } from "date-fns";

export function parseSchedule(input: string, reference = new Date()) {
  const text = input.trim();
  const pattern = "yyyy-MM-dd HH:mm";
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(text)) {
    const date = parseExact(text, pattern, reference);
    return isValid(date) && format(date, pattern) === text ? date : null;
  }
  const [match] = parse(text, reference);
  if (!match || match.text !== text || match.end) return null;
  const date = match.start.date();
  return isValid(date) ? date : null;
}

export function isFutureSchedule(date: Date | null, now: number) {
  return date !== null && date.getTime() > now;
}
