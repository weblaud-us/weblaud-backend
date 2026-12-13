import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { InvoiceSettingsService } from './invoice-settings.service';
import { InvoiceSettings } from './schemas/invoice-settings.schema';
import { AuditLogService } from 'src/modules/audit-log/audit-log.service';

describe('InvoiceSettingsService', () => {
  let service: InvoiceSettingsService;
  let env: Record<string, string | undefined>;
  let record: Record<string, unknown>;
  const auditLog = { record: jest.fn() };
  const findOneAndUpdate = jest.fn();

  beforeEach(async () => {
    auditLog.record.mockReset();
    findOneAndUpdate.mockReset();
    env = {
      'stripe.secretKey': 'sk_test_dummy',
      'stripe.webhookSecret': 'whsec_dummy',
      'portal.baseUrl': 'https://weblaud.com/portal',
    };
    record = {
      _id: 'settings1',
      otherName: '',
      otherLink: '',
      toObject: () => ({
        _id: 'settings1',
        otherName: record.otherName,
        otherLink: record.otherLink,
        wiseLink: record.wiseLink,
      }),
    };
    findOneAndUpdate.mockImplementation((_filter, { $set }) =>
      Promise.resolve(Object.assign(record, $set)),
    );
    const module = await Test.createTestingModule({
      providers: [
        InvoiceSettingsService,
        {
          provide: getModelToken(InvoiceSettings.name),
          useValue: {
            findById: () => Promise.resolve(null),
            findOne: () => ({ sort: () => Promise.resolve(record) }),
            findOneAndUpdate,
          },
        },
        { provide: AuditLogService, useValue: auditLog },
        { provide: ConfigService, useValue: { get: (k: string) => env[k] } },
      ],
    }).compile();
    service = module.get(InvoiceSettingsService);
  });

  it('stores links in their checked form', async () => {
    await service.update(
      {
        wiseLink: 'wise.com/pay/business/weblaud/',
        paypalLink: 'https://www.paypal.com/paypalme/weblaud',
      },
      'admin1',
    );
    expect(record.wiseLink).toBe('https://wise.com/pay/business/weblaud');
    expect(record.paypalLink).toBe('https://paypal.me/weblaud');
  });

  it.each([
    [{ wiseLink: 'https://wise.com/pay/r/abc' }, 'permanent link'],
    [{ paypalLink: 'https://evil.example/weblaud' }, 'paypal.me/yourname'],
    [{ otherName: 'X', otherLink: 'http://example.com' }, 'https://'],
    [{ otherName: 'Payoneer' }, 'both a name and a link'],
  ])('refuses %j and says why, saving nothing', async (dto, message) => {
    await expect(service.update(dto, 'admin1')).rejects.toThrow(message);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('lets a link be cleared', async () => {
    record.wiseLink = 'https://wise.com/pay/business/weblaud';
    await service.update({ wiseLink: '' }, 'admin1');
    expect(record.wiseLink).toBe('');
  });

  it('audits which fields changed, never their values', async () => {
    await service.update({ accountNumber: '111122223333' }, 'admin1');
    expect(JSON.stringify(auditLog.record.mock.calls)).not.toContain(
      '111122223333',
    );
  });

  it.each(['stripe.secretKey', 'stripe.webhookSecret', 'portal.baseUrl'])(
    'does not offer cards without %s',
    (key) => {
      expect(service.isCardReady()).toBe(true);
      env[key] = undefined;
      expect(service.isCardReady()).toBe(false);
    },
  );

  it('builds the payment page address under /portal, which nginx already routes', () => {
    expect(service.payPageUrl('id1', 'tok')).toBe(
      'https://weblaud.com/portal/pay/id1/tok',
    );
  });
});
