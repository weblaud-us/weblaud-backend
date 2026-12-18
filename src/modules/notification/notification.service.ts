import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import {
  Notification,
  NotificationDocument,
} from './schemas/notification.schema';
import { MailService } from 'src/modules/mail/mail.service';
import { UsersService } from 'src/modules/users/users.service';
import type { User } from 'src/modules/users/schemas/user.schema';
import { PushService } from 'src/modules/push/push.service';
import { signUnsubscribeToken } from 'src/common/utils/email-preference-token.util';
import { siteUrl } from 'src/common/utils/site-url.util';

/** Matches the boolean keys on User.emailPreferences (see user.schema.ts). */
export type EmailCategory =
  | 'contracts'
  | 'invoices'
  | 'approvals'
  | 'changeRequests'
  | 'updates'
  | 'mentions'
  | 'digest';

export interface CreateNotificationInput {
  user: string | Types.ObjectId;
  type: string;
  title: string;
  body?: string;
  link?: string;
  /**
   * Opt-in transactional email alongside the in-app row — most notify()
   * calls omit this and stay in-app only. `context` is entity-specific
   * (invoice number, contract title, ...); the recipient's first name and
   * an unsubscribe link are added automatically in dispatchEmail, so
   * callers never need to know who's on the other end of a notifyMany fan-out.
   */
  email?: {
    category: EmailCategory;
    subject: string;
    template: string;
    context?: Record<string, unknown>;
  };
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @InjectModel(Notification.name)
    private readonly model: Model<NotificationDocument>,
    private readonly mail: MailService,
    private readonly users: UsersService,
    private readonly config: ConfigService,
    private readonly push: PushService,
  ) {}

  /**
   * Never rejects, same reasoning as AuditLogService.record: this fires as a
   * side effect of a real write (an update was posted, an invoice got paid)
   * and must not turn a notification-delivery hiccup into a failed request
   * for the action that actually mattered. The optional email dispatch below
   * carries the same guarantee.
   */
  async notify(input: CreateNotificationInput): Promise<void> {
    const { user, ...message } = input;
    return this.notifyMany([user], message);
  }

  async notifyMany(
    userIds: (string | Types.ObjectId)[],
    input: Omit<CreateNotificationInput, 'user'>,
  ): Promise<void> {
    if (!userIds.length) return;
    const { email, ...record } = input;
    const workNotice = /^(timesheet_|salary_)/.test(input.type);
    // Fetch only delivery fields once per event. MongoDB returns a single row
    // for each matching account even when multiple roles name the same person.
    const recipients = await this.users
      .findNotificationRecipients(userIds)
      .catch((err: unknown) => {
        this.logger.error('Failed to load notification recipients', err);
        return [];
      });
    const targets = recipients.filter((target) => {
      if (target.isActive === false) return false;
      return workNotice
        ? ['admin', 'manager', 'employee'].includes(target.role)
        : target.role !== 'employee';
    });
    if (!targets.length) return;

    try {
      await this.model.insertMany(
        targets.map((target) => ({ ...record, user: target._id })),
        { ordered: false },
      );
    } catch (err) {
      this.logger.error(
        'Failed to create in-app notifications',
        err instanceof Error ? err.stack : String(err),
      );
    }

    const payload = {
      title: input.title,
      body: input.body,
      link: input.link,
      // Same event about the same page replaces itself; different ones stack.
      tag: input.link ? `${input.type}:${input.link}` : input.type,
    };
    await Promise.all(
      targets.flatMap((target) => {
        const delivery = [this.push.sendToUser(target._id, payload)];
        if (email) delivery.push(this.dispatchEmail(target, email, input.link));
        return delivery;
      }),
    );
  }

  /** Respect per-category opt-outs and isolate SMTP failures from the save. */
  private async dispatchEmail(
    user: Pick<User, '_id' | 'email' | 'firstName' | 'emailPreferences'>,
    email: NonNullable<CreateNotificationInput['email']>,
    link?: string,
  ): Promise<void> {
    const userId = String(user._id);
    try {
      if (!user.email || user.emailPreferences?.[email.category] === false)
        return;

      const secret = this.config.get<string>('mail.unsubscribeSecret');
      const portalBase = this.config.get<string>('portal.baseUrl');
      // siteUrl, not string concatenation: PORTAL_URL already ends in
      // /portal and every link starts with /portal/, so concatenating them
      // produced /portal/portal/... — a 404 in every email. The unsubscribe
      // page lives at the site root, not under /portal.
      const unsubscribeUrl = secret
        ? siteUrl(
            portalBase,
            `/email-preferences/unsubscribe?${new URLSearchParams({
              uid: userId,
              token: signUnsubscribeToken(userId, secret),
              category: email.category,
            })}`,
          )
        : undefined;
      // Same deep link the in-app notification navigates to on click —
      // reusing `link` rather than threading a second URL through every
      // call site keeps the two channels pointed at the same place by
      // construction instead of by callers remembering to match them.
      const actionUrl = siteUrl(portalBase, link ?? '/portal');

      await this.mail.sendEmail({
        to: user.email,
        subject: email.subject,
        template: email.template,
        context: {
          ...email.context,
          firstName: user.firstName,
          actionUrl,
          unsubscribeUrl,
        },
      });
    } catch (err) {
      this.logger.error(
        `Failed to send notification email to user ${userId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  async findForUser(userId: string, unreadOnly = false, employee = false) {
    const query: Record<string, unknown> = { user: userId };
    if (unreadOnly) query.read = false;
    if (employee) query.type = /^(timesheet_|salary_)/;

    return this.model.find(query).sort({ createdAt: -1 }).limit(100).lean();
  }

  /** Unread rows of one type (e.g. 'comment_mention') — the portal inbox's "mentions" group. */
  async findUnreadByType(userId: string, type: string) {
    return this.model
      .find({ user: userId, type, read: false })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
  }

  /** Cheap poll target for the portal bell badge — see PortalNotificationsCount route. */
  async countUnread(userId: string, employee = false): Promise<number> {
    return this.model.countDocuments({
      user: userId,
      read: false,
      ...(employee && { type: /^(timesheet_|salary_)/ }),
    });
  }

  async markRead(userId: string, id: string) {
    await this.model.updateOne({ _id: id, user: userId }, { read: true });
  }

  async markAllRead(userId: string) {
    await this.model.updateMany({ user: userId, read: false }, { read: true });
  }
}
