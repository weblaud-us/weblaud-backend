import { ForbiddenException } from '@nestjs/common';
import { Role } from '../../common/enum/user.role.enum';
export const eligible = (role: Role) =>
  [Role.ADMIN, Role.MANAGER, Role.EMPLOYEE].includes(role);
type Account = {
  role: Role;
  isActive: boolean;
  isPartner?: boolean;
  _id: unknown;
};
export function partner(user?: Account | null) {
  return (
    !!user &&
    user.isActive === true &&
    eligible(user.role) &&
    user.isPartner === true
  );
}
export function requirePartner(
  user: Account | null,
  other?: string,
  admin = false,
) {
  if (!partner(user) || (admin && user?.role !== Role.ADMIN))
    throw new ForbiddenException(
      admin ? 'Partner admins only.' : 'Partners only.',
    );
  if (other && String(user?._id) === other.toLowerCase())
    throw new ForbiddenException(
      admin
        ? 'Ask another partner admin to do this.'
        : 'Ask another partner to do this.',
    );
}
