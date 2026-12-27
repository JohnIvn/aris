import {
  assessClassTypeRoom,
  assessSchedules,
  detectAcademicTerm,
  findFileRoomConflicts,
  hasDuplicateSectionAllocation,
  hoursForUnits,
  normalizeClassType,
  normalizeRoom,
  scheduleTimesOverlap,
} from './allocation-rules';

describe('allocation academic calendar', () => {
  it.each([
    ['2026-11-30T12:00:00+08:00', '2026-2027', '1st'],
    ['2026-12-01T12:00:00+08:00', '2026-2027', '2nd'],
    ['2026-04-15T12:00:00+08:00', '2025-2026', '2nd'],
    ['2026-04-16T12:00:00+08:00', '2025-2026', 'Summer'],
    ['2026-06-01T12:00:00+08:00', '2026-2027', '1st'],
  ])('detects the Manila term at %s', (date, academic_year, semester) => {
    expect(detectAcademicTerm(new Date(date))).toEqual({
      academic_year,
      semester,
    });
  });
});

describe('allocation schedule rules', () => {
  it.each([
    [1, [1]],
    [2, [2]],
    [3, [3]],
    [4, [3, 1]],
    [5, [3, 2]],
    [6, [3, 3]],
  ])('splits %i units into contact hours', (units, expected) => {
    expect(hoursForUnits(units)).toEqual(expected);
  });

  it('requires one day through three units and allows 1 or 2 days above three units', () => {
    expect(
      assessSchedules(3, [
        { day_of_week: 'Monday', start_time: '09:00' },
        { day_of_week: 'Tuesday', start_time: '09:00' },
      ]).errors,
    ).toContain('Select exactly 1 day for this 3-unit course.');

    const straightFive = assessSchedules(5, [
      { day_of_week: 'Saturday', start_time: '08:00' },
    ]);
    expect(straightFive.errors).toEqual([]);
    expect(straightFive.schedules).toEqual([
      {
        day_of_week: 'Saturday',
        start_time: '08:00',
        end_time: '13:00',
        hours: 5,
        sequence_number: 1,
      },
    ]);

    expect(
      assessSchedules(4, [
        { day_of_week: 'Monday', start_time: '09:00' },
        { day_of_week: 'Tuesday', start_time: '09:00' },
        { day_of_week: 'Wednesday', start_time: '09:00' },
      ]).errors,
    ).toContain('Select 1 or 2 days for this 4-unit course.');
  });

  it('rejects sessions that would end after 9:00 PM', () => {
    const result = assessSchedules(3, [
      { day_of_week: 'Wednesday', start_time: '19:00' },
    ]);
    expect(result.errors).toContain('Wednesday must end by 21:00.');
  });
});

describe('section uniqueness', () => {
  it('rejects a second professor for the same program, course, section, and term', () => {
    const existing = {
      program_id: 'program-1',
      course_id: 'course-1',
      year_level: 3,
      section: 'A',
      academic_year: '2026-2027',
      semester: '1st',
    };
    const candidate = { ...existing, section: 'a' };
    expect(hasDuplicateSectionAllocation(existing, candidate)).toBe(true);
    expect(
      hasDuplicateSectionAllocation(existing, {
        ...candidate,
        semester: '2nd',
      }),
    ).toBe(false);
  });

  describe('allocation class types and rooms', () => {
    it('ignores rooms for Online and requires rooms for F2F and Hybrid', () => {
      expect(assessClassTypeRoom('Online', 'room 101')).toEqual({
        classType: 'Online',
        room: null,
        errors: [],
        warnings: ['Room ignored for Online class'],
      });
      expect(assessClassTypeRoom('online', '')).toEqual({
        classType: 'Online',
        room: null,
        errors: [],
        warnings: [],
      });
      expect(assessClassTypeRoom('F2F', '')).toMatchObject({
        errors: ['Room is required for F2F/Hybrid classes'],
      });
      expect(assessClassTypeRoom('Hybrid', '')).toMatchObject({
        errors: ['Room is required for F2F/Hybrid classes'],
      });
    });

    it.each([
      ['Online', 'Online'],
      ['hybrid', 'Hybrid'],
      ['F2F', 'F2F'],
      ['face-to-face', 'F2F'],
      ['face to face', 'F2F'],
    ])('normalizes %s to %s', (value, expected) => {
      expect(normalizeClassType(value)).toBe(expected);
    });

    it('rejects unknown class types and normalizes room labels', () => {
      expect(normalizeClassType('in-person')).toBeNull();
      expect(normalizeRoom('  room   101  ')).toBe('ROOM 101');
      expect(normalizeRoom('  ')).toBeNull();
    });

    it('allows back-to-back room bookings but detects overlaps', () => {
      expect(scheduleTimesOverlap('12:00', '15:00', '15:00', '16:00')).toBe(
        false,
      );
      expect(scheduleTimesOverlap('12:00', '15:00', '14:30', '16:00')).toBe(
        true,
      );
      expect(scheduleTimesOverlap('12:00', '15:00', '12:00', '15:00')).toBe(
        true,
      );
    });

    it('finds normalized room conflicts within a file but ignores online and other terms', () => {
      const candidate = {
        class_type: 'F2F' as const,
        room: normalizeRoom('room  101'),
        academic_year: '2026-2027',
        semester: '1st',
        schedules: [
          {
            day_of_week: 'Wednesday',
            start_time: '12:00',
            end_time: '15:00',
            hours: 3,
            sequence_number: 1,
          },
        ],
      };
      const conflicts = findFileRoomConflicts([
        { ...candidate, row_index: 1 },
        {
          ...candidate,
          row_index: 2,
          room: normalizeRoom('ROOM 101'),
          schedules: [
            {
              ...candidate.schedules[0],
              start_time: '14:30',
              end_time: '16:00',
            },
          ],
        },
        {
          ...candidate,
          row_index: 3,
          class_type: 'Online',
        },
        {
          ...candidate,
          row_index: 4,
          semester: '2nd',
        },
      ]);

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0]).toMatchObject({
        first_row_index: 1,
        second_row_index: 2,
        room: 'ROOM 101',
        day_of_week: 'Wednesday',
        start_time: '14:30',
        end_time: '15:00',
      });
    });
  });
});
