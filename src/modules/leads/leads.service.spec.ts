import { Model } from 'mongoose';
import { LeadsService } from './leads.service';
import { ContactDocument } from '../contact/schemas/contact.schema';
import { EstimateDocument } from '../estimates/schemas/estimate.schema';
import { AuditDocument } from '../audits/schemas/audit.schema';

type Counted = { _id: string | null; count: number };
function fakeModel(
  byField: Record<string, Counted[]>,
  due: number,
  unclaimedAudits = 0,
) {
  return {
    aggregate: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue([
        {
          stages: byField.stage ?? [],
          heard: byField.heardAbout ?? [],
          utm: byField['attribution.utmSource'] ?? [],
          due: due ? [{ count: due }] : [],
        },
      ]),
    }),
    countDocuments: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(unclaimedAudits),
    }),
  };
}

describe('LeadsService.summary', () => {
  it('combines both sources per stage, counting pre-pipeline leads as new', async () => {
    const contacts = fakeModel(
      {
        stage: [
          { _id: 'new', count: 3 },
          { _id: 'won', count: 1 },
        ],
        heardAbout: [
          { _id: 'ai_assistant', count: 2 },
          { _id: 'unknown', count: 2 },
        ],
        'attribution.utmSource': [{ _id: 'linkedin', count: 1 }],
      },
      2,
    );
    const estimates = fakeModel(
      {
        stage: [
          { _id: 'new', count: 1 },
          { _id: 'proposal_sent', count: 2 },
        ],
        heardAbout: [{ _id: 'ai_assistant', count: 1 }],
        'attribution.utmSource': [
          { _id: 'linkedin', count: 2 },
          { _id: 'newsletter', count: 1 },
        ],
      },
      1,
    );
    const audits = fakeModel(
      {
        stage: [{ _id: 'call_booked', count: 1 }],
        heardAbout: [{ _id: 'google', count: 1 }],
      },
      1,
      5,
    );

    const service = new LeadsService(
      contacts as unknown as Model<ContactDocument>,
      estimates as unknown as Model<EstimateDocument>,
      audits as unknown as Model<AuditDocument>,
    );
    const summary = await service.summary(new Date('2026-10-13T00:00:00Z'));

    expect(summary.stages).toEqual({
      new: 4,
      contacted: 0,
      call_booked: 1,
      proposal_sent: 2,
      won: 1,
      lost: 0,
    });
    expect(summary.followUpsDue).toBe(4);
    expect(summary.sources.heardAbout).toEqual({
      ai_assistant: 3,
      unknown: 2,
      google: 1,
    });
    expect(summary.sources.total).toBe(6);
    expect(summary.sources.auditsRunUnclaimed).toBe(5);
    expect(summary.sources.utmSources).toEqual([
      { source: 'linkedin', count: 3 },
      { source: 'newsletter', count: 1 },
    ]);
  });

  it('leaves spam messages and anonymous audit runs out of every lead count', async () => {
    const contacts = fakeModel({}, 0);
    const estimates = fakeModel({}, 0);
    const audits = fakeModel({}, 0);
    const service = new LeadsService(
      contacts as unknown as Model<ContactDocument>,
      estimates as unknown as Model<EstimateDocument>,
      audits as unknown as Model<AuditDocument>,
    );

    await service.summary();

    for (const model of [contacts, estimates, audits]) {
      expect(model.aggregate).toHaveBeenCalledTimes(1);
    }
    expect(contacts.aggregate).toHaveBeenCalledWith([
      { $match: { status: { $ne: 'spam' } } },
      expect.objectContaining({ $facet: expect.any(Object) as unknown }),
    ]);
    expect(audits.aggregate).toHaveBeenCalledWith([
      { $match: { email: { $exists: true } } },
      expect.objectContaining({ $facet: expect.any(Object) as unknown }),
    ]);
    expect(contacts.countDocuments).not.toHaveBeenCalled();
    expect(estimates.countDocuments).not.toHaveBeenCalled();
    expect(audits.countDocuments).toHaveBeenCalledTimes(1);
    expect(audits.countDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ email: { $exists: false } }),
    );
  });
});
