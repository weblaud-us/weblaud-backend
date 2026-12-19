import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FinanceAccess } from 'src/common/enum/finance-access.enum';
import { Role } from 'src/common/enum/user.role.enum';
import { CreateUserDto } from 'src/modules/users/dto/create-user.dto';
import { InviteUserDto } from 'src/modules/users/dto/invite-user.dto';
import { UpdateProfileDto } from 'src/modules/users/dto/update-profile.dto';
import { UpdateUserDto } from 'src/modules/users/dto/update-user.dto';
import { FinanceAccessGuard } from './finance-access.guard';
import { FinanceHistoryService } from './finance-history.service';
import {
  FinanceAccessController,
  FinanceController,
} from './finance.controller';

const guard = new FinanceAccessGuard(new Reflector());

/** Asks the guard about a real route of the real controller. */
function canUse(route: keyof FinanceController, user: unknown): boolean {
  const ctx = {
    getHandler: () => FinanceController.prototype[route],
    getClass: () => FinanceController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
  try {
    return guard.canActivate(ctx);
  } catch (err) {
    expect(err).toBeInstanceOf(ForbiddenException);
    return false;
  }
}

const READS: Array<keyof FinanceController> = [
  'report',
  'listEntries',
  'exportCsv',
  'getEntry',
  'listHistory',
  'getSettings',
];
const WRITES: Array<keyof FinanceController> = [
  'createEntry',
  'updateEntry',
  'deleteEntry',
  'restoreEntry',
  'createPerson',
  'updatePerson',
  'updateSettings',
];

describe('FinanceAccessGuard', () => {
  it('covers every route of the controller', () => {
    const routes = Object.getOwnPropertyNames(
      FinanceController.prototype,
    ).filter((name) => name !== 'constructor');
    expect(routes.sort()).toEqual([...READS, ...WRITES].sort());
  });

  for (const role of Object.values(Role))
    for (const isActive of [true, false])
      for (const isPartner of [true, false])
        for (const financeAccess of Object.values(FinanceAccess)) {
          it([role, isActive, isPartner, financeAccess].join('/'), () => {
            const allowed =
              isActive &&
              isPartner &&
              [Role.ADMIN, Role.MANAGER, Role.EMPLOYEE].includes(role);
            const user = { role, isActive, isPartner, financeAccess };
            for (const route of READS)
              expect(canUse(route, user)).toBe(allowed);
            for (const route of WRITES)
              expect(canUse(route, user)).toBe(allowed && role === Role.ADMIN);
          });
        }
  it('refuses when nobody is signed in', () => {
    expect(canUse('report', undefined)).toBe(false);
  });

  it('asks for edit access on a route that forgot to say', () => {
    const ctx = {
      getHandler: () => () => undefined,
      getClass: () => FinanceController,
      switchToHttp: () => ({
        getRequest: () => ({
          user: {
            role: Role.MANAGER,
            isPartner: true,
            isActive: true,
            financeAccess: FinanceAccess.EDIT,
          },
        }),
      }),
    } as unknown as ExecutionContext;
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });
});

describe('giving out finance access', () => {
  it('is for admins', () => {
    expect(Reflect.getMetadata('roles', FinanceAccessController)).toEqual([
      Role.ADMIN,
    ]);
  });

  // PATCH /finance/access is the only way in, because it is the one that
  // records the change. These are the bodies every other user route accepts.
  it.each([CreateUserDto, InviteUserDto, UpdateProfileDto, UpdateUserDto])(
    'can not be done through %p',
    async (Dto) => {
      const body = plainToInstance(Dto as new () => object, {
        financeAccess: FinanceAccess.EDIT,
        isPartner: true,
      });
      const errors = await validate(body, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      expect(errors.map((error) => error.property)).toEqual(
        expect.arrayContaining(['financeAccess', 'isPartner']),
      );
    },
  );
});

describe('Finance transaction authorization', () => {
  it.each([
    null,
    { role: Role.ADMIN, isActive: true, isPartner: false },
    { role: Role.ADMIN, isActive: false, isPartner: true },
    { role: Role.MANAGER, isActive: true, isPartner: true },
  ])(
    'rechecks the account before writing with a stale session (%j)',
    async (live) => {
      const session = {};
      const lock = jest.fn().mockResolvedValue({});
      const read = jest.fn().mockResolvedValue(live);
      const db = {
        transaction: (save: (s: object) => Promise<void>) => save(session),
        collection: () => ({ findOneAndUpdate: lock }),
        model: () => ({ findById: () => ({ session: read }) }),
      };
      const history = new FinanceHistoryService({ db } as never);
      const change = jest.fn();
      await expect(
        history.save({ id: new Types.ObjectId(), name: 'Editor' }, change),
      ).rejects.toThrow(ForbiddenException);
      expect(lock).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ session, upsert: true }),
      );
      expect(read).toHaveBeenCalledWith(session);
      expect(change).not.toHaveBeenCalled();
    },
  );
});
