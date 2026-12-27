export const MAX_SESSION_HOURS = 3;

export const ALLOCATION_CONFIG = {
  timeZone: 'Asia/Manila',
  maxSessionHours: MAX_SESSION_HOURS,
  maxDays: 2,
  earliestStart: '07:00',
  latestEnd: '21:00',
  semesterBoundaries: {
    first: { startMonth: 6, startDay: 1, endMonth: 11, endDay: 30 },
    second: { startMonth: 12, startDay: 1, endMonth: 4, endDay: 15 },
    summer: { startMonth: 4, startDay: 16, endMonth: 5, endDay: 31 },
  },
} as const;

export type ScheduleInput = {
  day_of_week: string;
  start_time: string;
};

export type AllocationClassType = 'Online' | 'Hybrid' | 'F2F';

export type RoomBookingCandidate = {
  row_index: number;
  class_type: AllocationClassType;
  room: string | null;
  academic_year: string;
  semester: string;
  schedules: ScheduleSlot[];
};

export type FileRoomConflict = {
  first_row_index: number;
  first_schedule_index: number;
  second_row_index: number;
  second_schedule_index: number;
  room: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
};

export type ScheduleSlot = ScheduleInput & {
  end_time: string;
  hours: number;
  sequence_number: number;
};

export type ScheduleAssessment = {
  schedules: ScheduleSlot[];
  errors: string[];
};

export type ManilaAcademicTerm = {
  academic_year: string;
  semester: '1st' | '2nd' | 'Summer';
};

export type AllocationIdentity = {
  program_id: string;
  course_id: string;
  year_level: number;
  section: string;
  academic_year: string;
  semester: string;
};

export function normalizeClassType(value: unknown): AllocationClassType | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'online') return 'Online';
  if (normalized === 'hybrid') return 'Hybrid';
  if (
    normalized === 'f2f' ||
    normalized === 'face-to-face' ||
    normalized === 'face to face'
  ) {
    return 'F2F';
  }
  return null;
}

export function normalizeRoom(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const room = value.trim().replace(/\s+/g, ' ').toUpperCase();
  return room || null;
}

export function assessClassTypeRoom(
  classTypeInput: unknown,
  roomInput: unknown,
) {
  const classType = normalizeClassType(classTypeInput);
  const room = normalizeRoom(roomInput);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!classType) {
    errors.push('Invalid Class Type. Use Online, Hybrid, or F2F.');
  } else if (classType === 'Online') {
    if (room) warnings.push('Room ignored for Online class');
  } else if (!room) {
    errors.push('Room is required for F2F/Hybrid classes');
  }

  return {
    classType,
    room: classType === 'Online' ? null : room,
    errors,
    warnings,
  };
}

export function scheduleTimesOverlap(
  firstStart: string,
  firstEnd: string,
  secondStart: string,
  secondEnd: string,
): boolean {
  return firstStart < secondEnd && firstEnd > secondStart;
}

export function findFileRoomConflicts(
  candidates: RoomBookingCandidate[],
): FileRoomConflict[] {
  const conflicts: FileRoomConflict[] = [];
  for (let firstIndex = 0; firstIndex < candidates.length; firstIndex += 1) {
    const first = candidates[firstIndex];
    if (first.class_type === 'Online' || !first.room) continue;
    for (
      let secondIndex = firstIndex + 1;
      secondIndex < candidates.length;
      secondIndex += 1
    ) {
      const second = candidates[secondIndex];
      if (
        second.class_type === 'Online' ||
        !second.room ||
        first.row_index === second.row_index ||
        first.academic_year !== second.academic_year ||
        first.semester !== second.semester ||
        first.room !== second.room
      ) {
        continue;
      }
      for (const firstSchedule of first.schedules) {
        for (const secondSchedule of second.schedules) {
          if (
            firstSchedule.day_of_week !== secondSchedule.day_of_week ||
            !scheduleTimesOverlap(
              firstSchedule.start_time,
              firstSchedule.end_time,
              secondSchedule.start_time,
              secondSchedule.end_time,
            )
          ) {
            continue;
          }
          conflicts.push({
            first_row_index: first.row_index,
            first_schedule_index: firstSchedule.sequence_number,
            second_row_index: second.row_index,
            second_schedule_index: secondSchedule.sequence_number,
            room: first.room,
            day_of_week: firstSchedule.day_of_week,
            start_time:
              firstSchedule.start_time > secondSchedule.start_time
                ? firstSchedule.start_time
                : secondSchedule.start_time,
            end_time:
              firstSchedule.end_time < secondSchedule.end_time
                ? firstSchedule.end_time
                : secondSchedule.end_time,
          });
        }
      }
    }
  }
  return conflicts;
}

function manilaDateParts(date: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ALLOCATION_CONFIG.timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date);
  const value = (type: 'year' | 'month' | 'day') =>
    Number(parts.find((part) => part.type === type)?.value);
  return { year: value('year'), month: value('month'), day: value('day') };
}

export function detectAcademicTerm(date: Date): ManilaAcademicTerm {
  const { year, month, day } = manilaDateParts(date);
  const calendarDay = month * 100 + day;
  const academicStart = month >= 6 ? year : year - 1;
  let semester: ManilaAcademicTerm['semester'];
  if (calendarDay >= 601 && calendarDay <= 1130) {
    semester = '1st';
  } else if (calendarDay >= 1201 || calendarDay <= 415) {
    semester = '2nd';
  } else {
    semester = 'Summer';
  }
  return { academic_year: `${academicStart}-${academicStart + 1}`, semester };
}

export function hoursForUnits(units: number): number[] {
  if (
    !Number.isInteger(units) ||
    units < 1 ||
    units > ALLOCATION_CONFIG.maxDays * MAX_SESSION_HOURS
  ) {
    return [];
  }
  return units <= MAX_SESSION_HOURS
    ? [units]
    : [MAX_SESSION_HOURS, units - MAX_SESSION_HOURS];
}

export function maxDaysForUnits(units: number): number {
  return units <= MAX_SESSION_HOURS ? 1 : ALLOCATION_CONFIG.maxDays;
}

function minuteOfDay(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function timeFromMinute(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

export function assessSchedules(
  units: number,
  schedules: ScheduleInput[],
): ScheduleAssessment {
  const errors: string[] = [];
  const splitHours = hoursForUnits(units);
  if (!splitHours.length) {
    errors.push(
      'Course units must be from 1 to 6 for the two-day schedule rule.',
    );
  }
  const maxDays = maxDaysForUnits(units);
  let hours = splitHours;
  if (splitHours.length) {
    if (units <= MAX_SESSION_HOURS) {
      if (schedules.length !== 1) {
        errors.push(`Select exactly 1 day for this ${units}-unit course.`);
      }
    } else if (schedules.length === 1) {
      hours = [units];
    } else if (schedules.length !== maxDays) {
      errors.push(`Select 1 or 2 days for this ${units}-unit course.`);
    }
  }

  const normalizedDays = schedules.map((schedule) =>
    schedule.day_of_week.trim(),
  );
  if (
    new Set(normalizedDays.map((day) => day.toLowerCase())).size !==
    normalizedDays.length
  ) {
    errors.push('Each class day can only be selected once.');
  }

  const earliest = minuteOfDay(ALLOCATION_CONFIG.earliestStart)!;
  const latest = minuteOfDay(ALLOCATION_CONFIG.latestEnd)!;
  const result = schedules.flatMap((schedule, index) => {
    const duration = hours[index];
    if (!duration) return [];
    const start = minuteOfDay(schedule.start_time);
    if (start === null || start % 30 !== 0) {
      errors.push(
        `${schedule.day_of_week || `Day ${index + 1}`} start time must use 30-minute steps.`,
      );
      return [];
    }
    if (start < earliest) {
      errors.push(
        `${schedule.day_of_week} cannot start before ${ALLOCATION_CONFIG.earliestStart}.`,
      );
    }
    const end = start + duration * 60;
    if (end > latest) {
      errors.push(
        `${schedule.day_of_week} must end by ${ALLOCATION_CONFIG.latestEnd}.`,
      );
    }
    return [
      {
        day_of_week: schedule.day_of_week,
        start_time: schedule.start_time,
        end_time: timeFromMinute(end),
        hours: duration,
        sequence_number: index + 1,
      },
    ];
  });
  return { schedules: result, errors };
}

export function hasDuplicateSectionAllocation(
  current: AllocationIdentity,
  candidate: AllocationIdentity,
): boolean {
  return (
    current.program_id === candidate.program_id &&
    current.course_id === candidate.course_id &&
    current.year_level === candidate.year_level &&
    current.section.toUpperCase() === candidate.section.toUpperCase() &&
    current.academic_year === candidate.academic_year &&
    current.semester === candidate.semester
  );
}

export function formatManilaTime(value: string): string {
  const minutes = minuteOfDay(value);
  if (minutes === null) return value;
  const hour = Math.floor(minutes / 60);
  const suffix = hour < 12 ? 'AM' : 'PM';
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${String(minutes % 60).padStart(2, '0')} ${suffix}`;
}
