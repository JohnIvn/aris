import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHmac, randomInt } from 'node:crypto';
import * as argon2 from 'argon2';
import { BrevoService } from '../brevo/brevo.service';
import { DatabaseService } from '../database/database.service';
import { UserData } from '../lib/data/auth.interface';
import { USER_ROLE_TABLES } from '../lib/data/types';
import { getUserByEmail } from '../lib/utils/helpers';
import { ResetPasswordDto } from './dto/auth.dto';
import { passwordResetEmail } from './password-reset.email';

function codeHash(user: UserData, code: string) {
  return createHmac('sha256', process.env.JWT_SECRET!)
    .update(
      JSON.stringify([
        'password-reset',
        user.id,
        user.email,
        user.password_hash,
        code,
      ]),
    )
    .digest('hex');
}

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly brevo: BrevoService,
  ) {}

  async request(email: string) {
    const db = this.database.getClient();
    const user = await getUserByEmail(db, email);
    if (!user) {
      throw new BadRequestException('No ARIS account uses this email address.');
    }
    if (!user.password_hash || user.is_banned || user.provider === 'google') {
      throw new BadRequestException(
        'Password reset is unavailable for this account.',
      );
    }
    const code = randomInt(1_000_000).toString().padStart(6, '0');
    const digest = codeHash(user, code);
    const issued = await db.query(
      `INSERT INTO password_resets (role, user_id, code_hash) VALUES ($1,$2,$3)
         ON CONFLICT (role,user_id) DO UPDATE
         SET code_hash = EXCLUDED.code_hash, issued_at = NOW(), attempts = 0
         WHERE password_resets.issued_at <= NOW() - INTERVAL '1 minute'`,
      [user.role, user.id, digest],
    );
    if (issued.rowCount) {
      void this.brevo
        .sendEmail({
          to: user.email,
          ...passwordResetEmail(code),
        })
        .catch(() =>
          this.logger.error('Brevo password reset email delivery failed'),
        );
    }
    return { message: 'Check your email for the reset code.' };
  }

  async reset({ email, code, password }: ResetPasswordDto) {
    const invalid = () =>
      new BadRequestException('Invalid or expired reset code');
    const db = this.database.getClient();
    const user = await getUserByEmail(db, email);
    if (!user?.password_hash || user.is_banned || user.provider === 'google')
      throw invalid();

    const args = [user.role, user.id, codeHash(user, code)];
    const valid = `role = $1 AND user_id = $2 AND code_hash = $3
      AND issued_at > NOW() - INTERVAL '15 minutes'`;
    const match = await db.query<{ matches: boolean }>(
      `UPDATE password_resets SET attempts = attempts + 1
       WHERE role = $1 AND user_id = $2 AND attempts < 5
         AND issued_at > NOW() - INTERVAL '15 minutes'
       RETURNING code_hash = $3 AS matches`,
      args,
    );
    if (!match.rows[0]?.matches) throw invalid();

    const hash = await argon2.hash(password);
    const changed = await db.query(
      `WITH consumed AS (DELETE FROM password_resets WHERE ${valid} RETURNING user_id)
       UPDATE ${USER_ROLE_TABLES[user.role]} SET password_hash = $4, updated_at = NOW()
       WHERE id IN (SELECT user_id FROM consumed) AND password_hash = $5 AND email = $6
         AND NOT is_banned AND provider IS DISTINCT FROM 'google'`,
      [...args, hash, user.password_hash, user.email],
    );
    if (!changed.rowCount) throw invalid();
    return { message: 'Password updated. Sign in with your new password.' };
  }
}
