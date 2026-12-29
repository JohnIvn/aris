import {
  addDays,
  attendanceDayStatus,
  manilaDateAndTime,
  mondayOf,
  weeklyHoursCompliance,
} from './attendance-monitoring';

describe('attendance monitoring rules', () => {
  it('normalizes selected dates to their Monday week start', () => {
    expect(mondayOf('2026-12-27')).toBe('2026-12-21');
    expect(addDays('2026-12-21', 6)).toBe('2026-12-27');
  });

  it('uses Manila time for day-boundary checks', () => {
    expect(manilaDateAndTime(new Date('2026-12-29T16:30:00.000Z'))).toEqual({
      date: '2026-12-30',
      time: '00:30',
    });
  });

  it('only determines weekly compliance after a configured week is complete', () => {
    expect(weeklyHoursCompliance(39.5, 40, '2026-12-27', '2026-12-28')).toBe(
      false,
    );
    expect(weeklyHoursCompliance(40, 40, '2026-12-27', '2026-12-28')).toBe(
      true,
    );
    expect(
      weeklyHoursCompliance(10, 40, '2027-01-03', '2026-12-29'),
    ).toBeNull();
    expect(
      weeklyHoursCompliance(10, null, '2026-12-27', '2026-12-28'),
    ).toBeNull();
  });

  it('waits through grace, then flags late and incomplete attendance', () => {
    const beforeGrace = attendanceDayStatus(
      '2026-12-29',
      '08:00',
      '17:00',
      10,
      null,
      null,
      { date: '2026-12-29', time: '08:09' },
    );
    expect(beforeGrace.issues).toEqual([]);

    const afterShift = attendanceDayStatus(
      '2026-12-29',
      '08:00',
      '17:00',
      10,
      '08:15',
      null,
      { date: '2026-12-29', time: '17:10' },
    );
    expect(afterShift.issues).toEqual(['Late arrival', 'Missing time-out']);
  });

  it('flags early departure only after the scheduled shift ends', () => {
    const status = attendanceDayStatus(
      '2026-12-29',
      '08:00',
      '17:00',
      5,
      '08:00',
      '16:00',
      { date: '2026-12-29', time: '16:30' },
    );
    expect(status.issues).toEqual([]);
    expect(
      attendanceDayStatus('2026-12-29', '08:00', '17:00', 5, '08:00', '16:00', {
        date: '2026-12-29',
        time: '17:05',
      }).issues,
    ).toEqual(['Early departure']);
  });

  it('preserves incomplete interval flags when other punches form a pair', () => {
    expect(
      attendanceDayStatus(
        '2026-12-28',
        '08:00',
        '17:00',
        0,
        '08:00',
        '17:00',
        { date: '2026-12-29', time: '09:00' },
        true,
        true,
      ).issues,
    ).toEqual(['Missing time-in', 'Missing time-out']);
  });
});
