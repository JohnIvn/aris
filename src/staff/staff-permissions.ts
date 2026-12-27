import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DatabaseService } from '../database/database.service';
import type { UserSession } from '../lib/data/interfaces';

export const staffPermissions = [
  'manage_curriculum',
  'approve_ar',
  'approve_dtr',
  'manage_support_tickets',
  'link_biometric_ids',
  'configure_payroll_rates',
  'view_database_health',
] as const;
export type StaffPermission = (typeof staffPermissions)[number];

export async function permissionsFor(
  db: DatabaseService,
  user: UserSession,
): Promise<readonly string[]> {
  if (user.role === 'admin') return staffPermissions;
  if (user.role !== 'staff') return [];
  const result = await db
    .getClient()
    .query<{ permissions: string[]; can_view_payroll_records: boolean }>(
      `SELECT r.permissions, r.can_view_payroll_records FROM user_staffs s JOIN staff_roles r ON r.name = s.position
     WHERE s.id = $1 AND r.is_active AND NOT s.is_banned`,
      [user.id],
    );
  const role = result.rows[0];
  if (!role) return [];
  return role.can_view_payroll_records
    ? [...role.permissions, 'view_payroll_records']
    : role.permissions;
}

@Injectable()
export class StaffPermissionGuard implements CanActivate {
  constructor(
    private readonly db: DatabaseService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext) {
    const { user } = context.switchToHttp().getRequest<{ user: UserSession }>();
    if (user.role === 'admin') return true;
    const permission = this.reflector.get<StaffPermission>(
      'staffPermission',
      context.getHandler(),
    );
    return (
      !!permission && (await permissionsFor(this.db, user)).includes(permission)
    );
  }
}

export function RequirePermission(permission: StaffPermission) {
  return applyDecorators(
    SetMetadata('staffPermission', permission),
    UseGuards(StaffPermissionGuard),
  );
}
