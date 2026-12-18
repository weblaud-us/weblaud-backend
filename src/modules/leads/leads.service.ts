import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Contact, ContactDocument } from '../contact/schemas/contact.schema';
import {
  Estimate,
  EstimateDocument,
} from '../estimates/schemas/estimate.schema';
import { Audit, AuditDocument } from '../audits/schemas/audit.schema';
import { followUpDueFilter, LEAD_STAGES, LeadStage } from './lead.constants';

/** How far back the "where leads come from" breakdown looks. */
const SOURCE_WINDOW_DAYS = 90;
const TOP_UTM_SOURCES = 5;

export interface LeadsSummary {
  /** Contact messages (spam excluded) + estimates + claimed audits, per stage. */
  stages: Record<LeadStage, number>;
  /** Same definition as the daily follow-up digest. */
  followUpsDue: number;
  sources: {
    windowDays: number;
    total: number;
    /** Self-reported answers; `unknown` = question skipped or pre-dates it. */
    heardAbout: Record<string, number>;
    utmSources: { source: string; count: number }[];
    /** Website audits run in the window whose report nobody claimed. */
    auditsRunUnclaimed: number;
  };
}

type Counted = { _id: string | null; count: number };

/** Read-side rollups across both lead sources for the admin dashboard. */
@Injectable()
export class LeadsService {
  constructor(
    @InjectModel(Contact.name)
    private readonly contactModel: Model<ContactDocument>,
    @InjectModel(Estimate.name)
    private readonly estimateModel: Model<EstimateDocument>,
    @InjectModel(Audit.name)
    private readonly auditModel: Model<AuditDocument>,
  ) {}

  async summary(now = new Date()): Promise<LeadsSummary> {
    const since = new Date(now.getTime() - SOURCE_WINDOW_DAYS * 86_400_000);
    const contactMatch = { status: { $ne: 'spam' } };

    const recent = { createdAt: { $gte: since } };
    const groupBy = (field: string, fallback = 'unknown') => ({
      $group: {
        _id: { $ifNull: [`$${field}`, fallback] },
        count: { $sum: 1 },
      },
    });

    // Each source supplies four dashboard metrics in a single round trip.
    // Apply eligibility before the facet so every metric excludes the same rows.
    const rollup = (model: Model<any>, match: Record<string, unknown>) =>
      model
        .aggregate<{
          stages: Counted[];
          heard: Counted[];
          utm: Counted[];
          due: { count: number }[];
        }>([
          { $match: match },
          {
            $facet: {
              stages: [groupBy('stage', 'new')],
              heard: [{ $match: recent }, groupBy('heardAbout')],
              utm: [
                {
                  $match: {
                    ...recent,
                    'attribution.utmSource': {
                      $exists: true,
                      $nin: [null, ''],
                    },
                  },
                },
                groupBy('attribution.utmSource'),
              ],
              due: [{ $match: followUpDueFilter(now) }, { $count: 'count' }],
            },
          },
        ])
        .exec();

    const [contacts, estimates, audits, auditsRunUnclaimed] = await Promise.all(
      [
        rollup(this.contactModel, contactMatch),
        rollup(this.estimateModel, {}),
        rollup(this.auditModel, { email: { $exists: true } }),
        this.auditModel
          .countDocuments({ ...recent, email: { $exists: false } })
          .exec(),
      ],
    );
    const sources = [...contacts, ...estimates, ...audits];

    const stages = Object.fromEntries(LEAD_STAGES.map((s) => [s, 0])) as Record<
      LeadStage,
      number
    >;
    for (const row of sources.flatMap((source) => source.stages)) {
      const stage = (row._id ?? 'new') as LeadStage;
      if (stage in stages) stages[stage] += row.count;
    }

    const heardAbout = sumById(sources.flatMap((source) => source.heard));
    const utmSources = Object.entries(
      sumById(sources.flatMap((source) => source.utm)),
    )
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, TOP_UTM_SOURCES);

    return {
      stages,
      followUpsDue: sources.reduce(
        (sum, row) => sum + (row.due[0]?.count ?? 0),
        0,
      ),
      sources: {
        windowDays: SOURCE_WINDOW_DAYS,
        total: Object.values(heardAbout).reduce((a, b) => a + b, 0),
        heardAbout,
        utmSources,
        auditsRunUnclaimed,
      },
    };
  }
}

function sumById(rows: Counted[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    const key = row._id ?? 'unknown';
    out[key] = (out[key] ?? 0) + row.count;
  }
  return out;
}
