import { BrevoService } from '../brevo/brevo.service';
import { DatabaseService } from '../database/database.service';
import { PasswordResetService } from './password-reset.service';
import { passwordResetEmail } from './password-reset.email';

describe('password reset requests', () => {
  const query = jest.fn();
  beforeAll(() => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      JWT_SECRET: 'test-secret',
    });
  });
  afterAll(() => jest.restoreAllMocks());
  const sendEmail = jest.fn().mockResolvedValue('message-id');
  const service = new PasswordResetService(
    { getClient: () => ({ query }) } as unknown as DatabaseService,
    { sendEmail } as unknown as BrevoService,
  );

  beforeEach(() => {
    query.mockReset();
    sendEmail.mockClear();
  });

  it('checks all role tables and skips issuing and sending for an unknown email', async () => {
    query.mockResolvedValue({ rows: [] });
    await expect(service.request('missing@example.com')).rejects.toThrow(
      'No ARIS account uses this email address.',
    );
    const queries = query.mock.calls.map(([sql]) => sql as string);
    for (const table of ['user_admins', 'user_staffs', 'user_professors']) {
      expect(queries.some((sql) => sql.includes(`FROM ${table}`))).toBe(true);
    }
    expect(queries.every((sql) => sql.startsWith('SELECT'))).toBe(true);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('stops before issuing a code for a Google account', async () => {
    query.mockResolvedValueOnce({ rows: [{ provider: 'google' }] });
    await expect(service.request('google@example.com')).rejects.toThrow(
      'Password reset is unavailable for this account.',
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('sends to the stored email after finding an eligible account and issuing a code', async () => {
    query
      .mockResolvedValueOnce({
        rows: [
          {
            id: '123',
            role: 'professor',
            email: 'Registered@example.com',
            provider: 'local',
            password_hash: 'stored-hash',
            is_banned: false,
          },
        ],
      })
      .mockResolvedValueOnce({ rowCount: 1 });
    await service.request('registered@example.com');
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'Registered@example.com' }),
    );
    const { textContent, htmlContent } = sendEmail.mock.calls[0][0];
    const code = (textContent as string).match(/\b[0-9]{6}\b/)?.[0];
    expect(code).toBeDefined();
    expect(htmlContent).toContain(`>${code}</div>`);
  });

  it('preserves leading zeros in both email formats', () => {
    const email = passwordResetEmail('004021');
    expect(email.textContent).toContain('004021');
    expect(email.htmlContent).toContain('>004021</div>');
  });
});
