import { ConflictException } from '@nestjs/common';
import { ProfessorSubmissionsService } from './professor-submissions.service';

const user = {
  id: 'faculty-id',
  email: 'faculty@example.test',
  role: 'professor',
} as const;
const stage = {
  stage_key: 'department',
  role_name: 'Chair',
  label: 'Department',
  stage_order: 2,
};
const original = { name: 'Lecture, Week 1.pdf', content: 'cGRm' };
const revision = () => ({
  is_revision: true,
  report_id: 'report-id',
  reference: 'AR-original',
  period: 'December 2026 I',
  record: {
    attachmentFiles: [{ name: original.name, storedIndex: 0 }],
    attachmentNames: [original.name],
    tables: [
      {
        title: 'Math',
        datesHeld: '2026-12-01,2026-12-03',
        rows: [
          [
            'M1',
            'BS 1-A',
            3,
            'TUE | THU',
            '9:00 AM – 10:00 AM | 1:00 PM – 3:00 PM',
            'CONGRESS',
          ],
        ],
      },
    ],
  },
});

function setup(options: { stale?: boolean; entryError?: boolean } = {}) {
  const query = jest.fn<Promise<{ rows: unknown[] }>, [string, unknown[]?]>(
    (sql) => {
      if (sql.includes('FROM user_professors'))
        return Promise.resolve({ rows: [{ id: user.id, employee_id: 'P1' }] });
      if (sql.includes('FOR UPDATE'))
        return Promise.resolve({
          rows: options.stale
            ? []
            : [
                {
                  id: 'report-id',
                  submission_reference: 'AR-original',
                  workflow_snapshot: [stage],
                  submission_payload: { attachmentFiles: [original] },
                },
              ],
        });
      if (sql.includes('UPDATE accomplishment_reports'))
        return Promise.resolve({ rows: [{ id: 'report-id' }] });
      if (options.entryError && sql.includes('INSERT INTO report_entries'))
        return Promise.reject(new Error('entry insert failed'));
      return Promise.resolve({ rows: [] });
    },
  );
  const release = jest.fn();
  const database = {
    getClient: () => ({ connect: () => Promise.resolve({ query, release }) }),
  };
  const service = new ProfessorSubmissionsService(
    database as never,
    {} as never,
    {} as never,
  );
  return { service, query, release };
}

describe('AR revision persistence', () => {
  it('retains original bytes, uses the saved stage and writes each held date with its own hours', async () => {
    const { service, query, release } = setup();
    const result = await service.createAccomplishmentReport(user, revision());
    expect(result.data).toMatchObject({
      stage: 'Department',
      stage_role: 'Chair',
      record: { attachmentFiles: [original] },
    });
    const entries = query.mock.calls
      .filter(([sql]) => sql.includes('INSERT INTO report_entries'))
      .map(([, values]) => values!);
    expect(entries.map((v) => [v[7], v[8], v[14]])).toEqual([
      ['TUE', 1, '2026-12-01'],
      ['THU', 2, '2026-12-03'],
    ]);
    expect(query).toHaveBeenLastCalledWith('COMMIT');
    expect(release).toHaveBeenCalled();
  });

  it('rolls back a failed replacement after the previous entries have been deleted', async () => {
    const { service, query, release } = setup({ entryError: true });
    expect(
      (await service.createAccomplishmentReport(user, revision())).ok,
    ).toBe(false);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM report_entries'),
      ['report-id'],
    );
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(release).toHaveBeenCalled();
  });

  it('rolls back if a held date has no corresponding class schedule', async () => {
    const { service, query } = setup();
    const data = revision();
    data.record.tables[0].datesHeld = '2026-12-02';
    await expect(
      service.createAccomplishmentReport(user, data),
    ).rejects.toThrow('2026-12-02');
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
  });

  it('rejects a stale revision without inserting a new report', async () => {
    const { service, query } = setup({ stale: true });
    await expect(
      service.createAccomplishmentReport(user, revision()),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      query.mock.calls.some(([sql]) =>
        /INSERT INTO|UPDATE accomplishment|DELETE FROM/.test(sql),
      ),
    ).toBe(false);
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
  });
});
