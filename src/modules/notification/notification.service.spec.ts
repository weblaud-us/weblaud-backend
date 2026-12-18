import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';

// Same reasoning as invoice.service.spec.ts: UsersService's module
// transitively loads the real User schema, which ts-jest's isolated
// per-file compilation can't handle. Fully replaced by the useValue mock
// below, so there's no reason to load the real implementation.
jest.mock('src/modules/users/users.service', () => ({
  UsersService: class UsersService {},
}));

import { NotificationService } from './notification.service';
import { Notification } from './schemas/notification.schema';
import { MailService } from 'src/modules/mail/mail.service';
import { UsersService } from 'src/modules/users/users.service';
import { PushService } from 'src/modules/push/push.service';

describe('NotificationService — email channel (Phase 5)', () => {
  let service: NotificationService;
  let model: { insertMany: jest.Mock; countDocuments: jest.Mock };
  let mail: { sendEmail: jest.Mock };
  let users: { findNotificationRecipients: jest.Mock };
  let config: { get: jest.Mock };
  let push: { sendToUser: jest.Mock };

  beforeEach(async () => {
    model = {
      insertMany: jest.fn().mockResolvedValue([]),
      countDocuments: jest.fn(),
    };
    mail = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    users = { findNotificationRecipients: jest.fn() };
    push = { sendToUser: jest.fn().mockResolvedValue(undefined) };
    config = {
      get: jest.fn((key: string) => {
        if (key === 'mail.unsubscribeSecret') return 'a'.repeat(32);
        if (key === 'portal.baseUrl') return 'https://portal.example.com';
        return undefined;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationService,
        { provide: getModelToken(Notification.name), useValue: model },
        { provide: MailService, useValue: mail },
        { provide: UsersService, useValue: users },
        { provide: ConfigService, useValue: config },
        { provide: PushService, useValue: push },
      ],
    }).compile();

    service = module.get(NotificationService);
  });

  function recipient(fields: Record<string, unknown> | null) {
    users.findNotificationRecipients.mockResolvedValue(
      fields ? [{ _id: 'u1', role: 'user', isActive: true, ...fields }] : [],
    );
  }

  it.each([
    null,
    { role: 'manager', isActive: false },
    { role: 'employee', isActive: true },
  ])(
    'skips project messages for unavailable or ineligible recipients %j',
    async (target) => {
      recipient(target);
      await service.notify({
        user: 'u1',
        type: 'project_update',
        title: 'Private update',
      });
      expect(model.insertMany).not.toHaveBeenCalled();
      expect(push.sendToUser).not.toHaveBeenCalled();
    },
  );

  it('pushes the notification to the user devices', async () => {
    recipient({});
    await service.notify({
      user: 'u1',
      type: 'invoice_sent',
      title: 'Invoice INV-7',
      body: 'Due Nov 30',
      link: '/portal/billing',
    });
    expect(push.sendToUser).toHaveBeenCalledWith('u1', {
      title: 'Invoice INV-7',
      body: 'Due Nov 30',
      link: '/portal/billing',
      tag: 'invoice_sent:/portal/billing',
    });
  });

  it('always writes the in-app row, with or without an email option', async () => {
    recipient({});
    await service.notify({ user: 'u1', type: 'contract_sent', title: 'Hi' });
    expect(model.insertMany).toHaveBeenCalledWith(
      [{ user: 'u1', type: 'contract_sent', title: 'Hi' }],
      { ordered: false },
    );
  });

  it('sends the email when the recipient has no opt-out for that category', async () => {
    recipient({
      email: 'client@example.com',
      firstName: 'Ada',
      emailPreferences: { contracts: true },
    });

    await service.notify({
      user: 'u1',
      type: 'contract_sent',
      title: 'New contract',
      link: '/portal/contracts',
      email: {
        category: 'contracts',
        subject: 'New contract to review',
        template: 'contract-sent',
        context: { contractTitle: 'SOW' },
      },
    });

    expect(users.findNotificationRecipients).toHaveBeenCalledTimes(1);
    expect(mail.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'client@example.com',
        subject: 'New contract to review',
        template: 'contract-sent',
        context: expect.objectContaining({
          contractTitle: 'SOW',
          firstName: 'Ada',
          actionUrl: 'https://portal.example.com/portal/contracts',
          unsubscribeUrl: expect.stringContaining(
            'category=contracts',
          ) as unknown,
        }) as unknown,
      }),
    );
  });

  it('skips the email entirely when the recipient opted out of that category', async () => {
    recipient({
      email: 'client@example.com',
      firstName: 'Ada',
      emailPreferences: { contracts: false },
    });

    await service.notify({
      user: 'u1',
      type: 'contract_sent',
      title: 'New contract',
      email: { category: 'contracts', subject: 'x', template: 'contract-sent' },
    });

    expect(mail.sendEmail).not.toHaveBeenCalled();
    // The in-app notification still went out — an opt-out only silences email.
    expect(model.insertMany).toHaveBeenCalled();
  });

  it('never rejects notify() when the mail transport throws', async () => {
    recipient({
      email: 'client@example.com',
      firstName: 'Ada',
    });
    mail.sendEmail.mockRejectedValue(new Error('SMTP down'));

    await expect(
      service.notify({
        user: 'u1',
        type: 'invoice_sent',
        title: 'x',
        email: { category: 'invoices', subject: 'x', template: 'invoice-sent' },
      }),
    ).resolves.toBeUndefined();
  });

  it('skips the email when the recipient has no email on file', async () => {
    recipient({ firstName: 'Ada' });

    await service.notify({
      user: 'u1',
      type: 'invoice_sent',
      title: 'x',
      email: { category: 'invoices', subject: 'x', template: 'invoice-sent' },
    });

    expect(mail.sendEmail).not.toHaveBeenCalled();
  });

  it('batches work notices while enforcing roles, activation and individual email preferences', async () => {
    users.findNotificationRecipients.mockResolvedValue([
      { _id: 'a', role: 'admin', email: 'a@example.test' },
      {
        _id: 'b',
        role: 'employee',
        email: 'b@example.test',
        emailPreferences: { updates: false },
      },
      { _id: 'c', role: 'user', email: 'c@example.test' },
      { _id: 'd', role: 'manager', isActive: false },
    ]);
    const ids = ['a', 'b', 'c', 'd'];
    const record = { type: 'timesheet_submitted', title: 'Review' };
    await service.notifyMany(ids, {
      ...record,
      email: { category: 'updates', subject: 'Review', template: 'review' },
    });
    expect(users.findNotificationRecipients).toHaveBeenCalledTimes(1);
    expect(users.findNotificationRecipients).toHaveBeenCalledWith(ids);
    expect(model.insertMany).toHaveBeenCalledTimes(1);
    expect(model.insertMany).toHaveBeenCalledWith(
      [
        { ...record, user: 'a' },
        { ...record, user: 'b' },
      ],
      { ordered: false },
    );
    expect(push.sendToUser.mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
    expect(mail.sendEmail).toHaveBeenCalledTimes(1);
    expect(mail.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'a@example.test' }),
    );
  });

  it('starts email while push is pending and isolates in-app write failures', async () => {
    recipient({ email: 'a@example.test' });
    model.insertMany.mockRejectedValue(new Error('unavailable'));
    let finishPush!: () => void;
    push.sendToUser.mockReturnValue(
      new Promise<void>((resolve) => {
        finishPush = resolve;
      }),
    );
    const delivery = service.notify({
      user: 'u1',
      type: 'invoice_sent',
      title: 'Invoice',
      email: { category: 'invoices', subject: 'Invoice', template: 'invoice' },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(mail.sendEmail).toHaveBeenCalledTimes(1);
    finishPush();
    await expect(delivery).resolves.toBeUndefined();
  });

  it('skips delivery on a failed account lookup without failing the original save', async () => {
    users.findNotificationRecipients.mockRejectedValue(
      new Error('unavailable'),
    );
    await expect(
      service.notify({ user: 'u1', type: 'invoice_sent', title: 'Invoice' }),
    ).resolves.toBeUndefined();
    expect(model.insertMany).not.toHaveBeenCalled();
    expect(push.sendToUser).not.toHaveBeenCalled();
  });
});
