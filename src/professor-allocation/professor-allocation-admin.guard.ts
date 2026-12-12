import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { FastifyRequest } from 'fastify';

type AuthenticatedRequest = FastifyRequest & {
  user?: { role?: string };
};

@Injectable()
export class ProfessorAllocationAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request.user?.role !== 'admin') {
      throw new ForbiddenException('Administrator access is required.');
    }
    return true;
  }
}
