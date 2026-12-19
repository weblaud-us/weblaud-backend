import {
  CanActivate,
  ExecutionContext,
  Injectable,
  RequestMethod,
  SetMetadata,
} from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { FinanceAccess } from 'src/common/enum/finance-access.enum';
import { requirePartner } from '../work/access';
import type { User } from '../users/schemas/user.schema';
export const RequireFinanceAccess = (
  level: FinanceAccess.VIEW | FinanceAccess.EDIT,
) => SetMetadata('financeAccess', level);

@Injectable()
export class FinanceAccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const { user } = ctx.switchToHttp().getRequest<{ user?: User }>();
    const level = this.reflector.getAllAndOverride<FinanceAccess>(
      'financeAccess',
      [ctx.getHandler(), ctx.getClass()],
    );
    // Only a declared read can be shared. A new write on a VIEW controller
    // still requires an active partner admin, even without a method decorator.
    const read =
      level === FinanceAccess.VIEW &&
      this.reflector.get<RequestMethod>(METHOD_METADATA, ctx.getHandler()) ===
        RequestMethod.GET;
    requirePartner(user ?? null, undefined, !read);
    return true;
  }
}
