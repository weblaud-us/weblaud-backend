import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FinanceAccess } from 'src/common/enum/finance-access.enum';
import { partner } from '../work/access';
import type { User } from '../users/schemas/user.schema';
export const RequireFinanceAccess = (
  level: FinanceAccess.VIEW | FinanceAccess.EDIT,
) => SetMetadata('financeAccess', level);

@Injectable()
export class FinanceAccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const { user } = ctx.switchToHttp().getRequest<{ user?: User }>();
    if (!partner(user))
      throw new ForbiddenException('Only partners can access Finance.');
    return true;
  }
}
