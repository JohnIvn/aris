import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { UserSession } from '../lib/data/interfaces';

@Injectable()
export class CurriculumWriteGuard implements CanActivate {
  constructor(private readonly database: DatabaseService) {}

  async canActivate(context: ExecutionContext) {
    const { method, user } = context
      .switchToHttp()
      .getRequest<{ method: string; user: UserSession }>();
    if (method === 'GET' || method === 'HEAD' || user.role === 'admin')
      return true;
    if (user.role !== 'staff') return false;
    const result = await this.database.getClient().query(
      `SELECT 1 FROM user_staffs u JOIN staff_roles r ON r.name = u.position
        WHERE u.id = $1 AND r.is_active AND 'manage_curriculum' = ANY(r.permissions)`,
      [user.id],
    );
    return !!result.rowCount;
  }
}
