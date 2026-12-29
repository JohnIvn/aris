export type AttendanceIssue =
  'Missing time-in' | 'Missing time-out' | 'Late arrival' | 'Early departure';

export type AttendanceDayStatus = {
  issues: AttendanceIssue[];
  status: string;
};

export function manilaDateAndTime(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return {
    date: `${value('year')}-${value('month')}-${value('day')}`,
    time: `${value('hour')}:${value('minute')}`,
  };
}

export function mondayOf(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  const day = value.getUTCDay();
  value.setUTCDate(value.getUTCDate() - ((day + 6) % 7));
  return value.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function weeklyHoursCompliance(
  renderedHours: number,
  requiredHours: number | null,
  weekEnd: string,
  today: string,
) {
  if (requiredHours == null || weekEnd >= today) return null;
  return renderedHours >= requiredHours;
}

function minutes(time: string) {
  const [hours, mins] = time.slice(0, 5).split(':').map(Number);
  return hours * 60 + mins;
}

export function attendanceDayStatus(
  date: string,
  expectedStart: string,
  expectedEnd: string,
  graceMinutes: number,
  timeIn: string | null,
  timeOut: string | null,
  now: { date: string; time: string },
  hasMissingTimeIn = false,
  hasMissingTimeOut = false,
): AttendanceDayStatus {
  if (date > now.date) return { issues: [], status: 'Scheduled' };

  const start = minutes(expectedStart);
  const end = minutes(expectedEnd);
  const current = minutes(now.time);
  const shiftFinished = date < now.date || current >= end + graceMinutes;
  const issues: AttendanceIssue[] = [];

  if (timeIn) {
    if (minutes(timeIn) > start + graceMinutes) issues.push('Late arrival');
  }
  if (
    (hasMissingTimeIn || !timeIn) &&
    (date < now.date || current >= start + graceMinutes)
  ) {
    issues.push('Missing time-in');
  }

  if (timeOut && !hasMissingTimeOut) {
    if (shiftFinished && minutes(timeOut) < end - graceMinutes) {
      issues.push('Early departure');
    }
  }
  if ((!timeOut || hasMissingTimeOut) && shiftFinished) {
    issues.push('Missing time-out');
  }

  return {
    issues,
    status: issues.length
      ? issues.join(', ')
      : shiftFinished
        ? 'Complete'
        : 'In progress',
  };
}
