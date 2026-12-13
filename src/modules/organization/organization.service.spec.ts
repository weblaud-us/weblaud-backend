import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { OrganizationService } from './organization.service';
import { Organization } from './schemas/organization.schema';
import { AuditLogService } from 'src/modules/audit-log/audit-log.service';

describe('OrganizationService — invoice codes', () => {
  let service: OrganizationService;
  let org: { name: string; invoiceCode: string };
  /** Codes other organizations already hold. */
  let taken: string[];
  const model = {
    create: jest.fn(),
    exists: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
    findByIdAndUpdate: jest.fn(),
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    org = { name: 'SiteNorm', invoiceCode: '' };
    taken = [];
    model.exists.mockImplementation(({ invoiceCode }) =>
      Promise.resolve(taken.includes(invoiceCode) ? { _id: 'other' } : null),
    );
    model.findById.mockReturnValue({
      select: () => Promise.resolve(org),
    });
    model.updateOne.mockResolvedValue({ matchedCount: 1 });

    const module = await Test.createTestingModule({
      providers: [
        OrganizationService,
        { provide: getModelToken(Organization.name), useValue: model },
        { provide: AuditLogService, useValue: { record: jest.fn() } },
      ],
    }).compile();
    service = module.get(OrganizationService);
  });

  it('keeps a code that is already set', async () => {
    org.invoiceCode = 'SITE';
    await expect(service.ensureInvoiceCode('org1', 'SN')).resolves.toBe('SITE');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('derives one from the name and saves it', async () => {
    await expect(service.ensureInvoiceCode('org1')).resolves.toBe('SN');
    expect(model.updateOne).toHaveBeenCalledWith(
      {
        _id: 'org1',
        $or: [{ invoiceCode: '' }, { invoiceCode: { $exists: false } }],
      },
      { invoiceCode: 'SN' },
    );
  });

  it('adds a digit when another client has the derived code', async () => {
    taken = ['SN', 'SN2'];
    await expect(service.ensureInvoiceCode('org1')).resolves.toBe('SN3');
  });

  it('prefers the code from a typed invoice number', async () => {
    await expect(service.ensureInvoiceCode('org1', 'STN')).resolves.toBe('STN');
  });

  it("refuses to save another client's code, whatever its case", async () => {
    taken = ['SN'];
    await expect(
      service.update('org2', { invoiceCode: 'sn' }, 'admin1'),
    ).rejects.toThrow('Invoice code SN is already used');
    expect(model.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});
