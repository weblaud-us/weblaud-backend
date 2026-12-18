import { Controller, Get, Header, Logger, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enum/user.role.enum';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Audit } from '../audits/schemas/audit.schema';
import { Application } from '../career/schemas/application.schema';
import { Career } from '../career/schemas/career.schema';
import { Contact } from '../contact/schemas/contact.schema';
import { Estimate } from '../estimates/schemas/estimate.schema';
import { Insight } from '../insights/schemas/insight.schema';
import { Project, PUBLISHED_STATUSES } from '../project/schema/project.schema';
import { Service } from '../services/schemas/service.schema';
import { TeamMember } from '../team/schemas/team-member.schema';
import { Testimonial } from '../testimonial/schemas/testimonial.schema';

/** The sidebar only needs unread counts. Leave all CMS queries to the home page. */
@Controller('dashboard/admin')
@UseGuards(RolesGuard)
@Roles(Role.ADMIN)
export class AdminCountsController {
  constructor(
    @InjectModel(Contact.name) private contacts: Model<Contact>,
    @InjectModel(Estimate.name) private estimates: Model<Estimate>,
    @InjectModel(Audit.name) private audits: Model<Audit>,
    @InjectModel(Application.name) private applicants: Model<Application>,
    @InjectModel(Project.name) private projects: Model<Project>,
    @InjectModel(Insight.name) private insights: Model<Insight>,
    @InjectModel(Service.name) private services: Model<Service>,
    @InjectModel(TeamMember.name) private team: Model<TeamMember>,
    @InjectModel(Testimonial.name) private testimonials: Model<Testimonial>,
    @InjectModel(Career.name) private careers: Model<Career>,
  ) {}

  // Keep the other badges visible if a single collection is unavailable.
  private async count<T>(model: Model<T>, filter?: FilterQuery<T>) {
    try {
      const query = model.countDocuments(filter);
      if (!filter) query.hint('_id_');
      return await query.exec();
    } catch {
      Logger.warn(
        `Count unavailable for ${model.modelName}`,
        AdminCountsController.name,
      );
      return null;
    }
  }

  @Get('unread')
  @Header('Cache-Control', 'private, no-store')
  async unread() {
    const [newSubmissions, newEstimates, newAudits, newApplicants] =
      await Promise.all([
        this.count(this.contacts, { status: 'new' }),
        this.count(this.estimates, { status: 'new' }),
        // Match AuditsService.findAll. Anonymous runs are not leads.
        this.count(this.audits, { status: 'new', email: { $exists: true } }),
        this.count(this.applicants, { status: 'new' }),
      ]);
    return { newSubmissions, newEstimates, newAudits, newApplicants };
  }

  @Get('content-counts')
  @Header('Cache-Control', 'private, no-store')
  async contentCounts() {
    const [projects, insights, services, team, testimonials, careers] =
      await Promise.all([
        this.count(this.projects, {
          publicationStatus: { $in: PUBLISHED_STATUSES },
        }),
        this.count(this.insights),
        this.count(this.services),
        this.count(this.team),
        this.count(this.testimonials),
        this.count(this.careers),
      ]);
    return { projects, insights, services, team, testimonials, careers };
  }
}
