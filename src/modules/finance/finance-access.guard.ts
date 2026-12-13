import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FinanceAccess } from 'src/common/enum/finance-access.enum';
import { Role } from 'src/common/enum/user.role.enum';
import type { User } from 'src/modules/users/schemas/user.schema';

const FINANCE_ACCESS_KEY = 'financeAccess';

/** The least access a finance route needs. */
export const RequireFinanceAccess = (
  level: FinanceAccess.VIEW | FinanceAccess.EDIT,
) => SetMetadata(FINANCE_ACCESS_KEY, level);

/**
 * Staff roles that can hold finance access. Checked here as well as when
 * access is given, so an account that is later turned into a client loses it.
 */
export const FINANCE_STAFF_ROLES: Role[] = [Role.ADMIN, Role.MANAGER];

/**
 * Lets in staff who have been given finance access, and nobody else: an admin
 * without it is refused like anyone else. JwtAccessStrategy loads the user on
 * every request, so taking access away works immediately.
 */
@Injectable()
export class FinanceAccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    // A route that forgot to say what it needs gets the strictest answer.
    const needed =
      this.reflector.getAllAndOverride<FinanceAccess>(FINANCE_ACCESS_KEY, [
        ctx.getHandler(),
        ctx.getClass(),
      ]) ?? FinanceAccess.EDIT;

    const { user } = ctx.switchToHttp().getRequest<{ user?: User }>();
    const access =
      user && FINANCE_STAFF_ROLES.includes(user.role)
        ? (user.financeAccess ?? FinanceAccess.NONE)
        : FinanceAccess.NONE;

    if (access === FinanceAccess.EDIT) return true;
    if (access !== FinanceAccess.VIEW) {
      throw new ForbiddenException("You don't have access to Finance.");
    }
    if (needed !== FinanceAccess.VIEW) {
      throw new ForbiddenException(
        'You can look at Finance but not change anything.',
      );
    }
    return true;
  }
}
