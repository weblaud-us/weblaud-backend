import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  InvoiceSettings,
  InvoiceSettingsDocument,
} from './schemas/invoice-settings.schema';
import { UpdateInvoiceSettingsDto } from './dto/update-invoice-settings.dto';
import { AuditLogService } from 'src/modules/audit-log/audit-log.service';
import { siteUrl } from 'src/common/utils/site-url.util';
import {
  normalizeHttpsLink,
  normalizePaypalLink,
  normalizeWiseLink,
} from './payment-methods';
import { isInvoiceCurrency } from '../invoice/invoice-money';

const SETTINGS_ID = new Types.ObjectId('000000000000000000000001');

@Injectable()
export class InvoiceSettingsService {
  constructor(
    @InjectModel(InvoiceSettings.name)
    private readonly model: Model<InvoiceSettingsDocument>,
    private readonly auditLog: AuditLogService,
    private readonly config: ConfigService,
  ) {}

  /** The saved record, or the schema defaults if nobody has saved one. Never writes, so a PDF download stays a read. */
  async get(): Promise<InvoiceSettingsDocument> {
    return (
      (await this.model.findById(SETTINGS_ID)) ??
      (await this.model.findOne().sort({ updatedAt: -1, _id: -1 })) ??
      new this.model()
    );
  }

  /**
   * Whether card payments work end to end. The webhook secret counts too:
   * without it Stripe would take the money and the invoice would stay unpaid.
   */
  isCardReady(): boolean {
    return Boolean(
      this.config.get<string>('stripe.secretKey') &&
      this.config.get<string>('stripe.webhookSecret') &&
      this.payPageUrl('', ''),
    );
  }

  /** The public card page for one invoice — see PublicPaymentController. */
  payPageUrl(invoiceId: string, token: string): string | undefined {
    return siteUrl(
      this.config.get<string>('portal.baseUrl'),
      `/portal/pay/${invoiceId}/${token}`,
    );
  }

  /** Stores links in one checked form, and explains in plain words what is wrong with one it can't use. */
  private checkLinks(
    dto: UpdateInvoiceSettingsDto,
    current: InvoiceSettings,
  ): UpdateInvoiceSettingsDto {
    const links: Partial<UpdateInvoiceSettingsDto> = {};
    if (dto.wiseLink) {
      const link = normalizeWiseLink(dto.wiseLink);
      if (!link) {
        throw new BadRequestException(
          'The Wise link should look like https://wise.com/pay/business/yourname. Use your permanent link, not one for a single payment request.',
        );
      }
      links.wiseLink = link;
    }
    if (dto.paypalLink) {
      const link = normalizePaypalLink(dto.paypalLink);
      if (!link) {
        throw new BadRequestException(
          'The PayPal link should look like https://paypal.me/yourname, without an amount.',
        );
      }
      links.paypalLink = link;
    }
    if (dto.otherLink) {
      const link = normalizeHttpsLink(dto.otherLink);
      if (!link) {
        throw new BadRequestException(
          'The link for your other payment method should start with https://',
        );
      }
      links.otherLink = link.toString();
    }
    const otherName = dto.otherName ?? current.otherName;
    const otherLink = dto.otherLink ?? current.otherLink;
    if (Boolean(otherName) !== Boolean(otherLink)) {
      throw new BadRequestException(
        'Your other payment method needs both a name and a link. Clear both to remove it.',
      );
    }
    return { ...dto, ...links };
  }

  async update(dto: UpdateInvoiceSettingsDto, actorId: string) {
    const current = await this.get();
    const update = this.checkLinks(dto, current);
    if (update.paymentCurrency !== undefined) {
      update.paymentCurrency = update.paymentCurrency.trim().toUpperCase();
      if (!isInvoiceCurrency(update.paymentCurrency))
        throw new BadRequestException('Choose a valid bank account currency');
    }
    const { _id, __v, createdAt, updatedAt, ...defaults } = current.toObject();
    const changed = Object.keys(update);
    for (const key of changed) delete defaults[key];
    const filter = { _id: SETTINGS_ID };
    const record = await this.model
      .findOneAndUpdate(
        filter,
        {
          $set: update,
          $setOnInsert: defaults,
        },
        { upsert: true, new: true, runValidators: true },
      )
      .catch(async (error: unknown) => {
        if ((error as { code?: number }).code !== 11000) throw error;
        return this.model.findOneAndUpdate(
          filter,
          { $set: update },
          { new: true, runValidators: true },
        );
      });
    if (!record) throw new Error('Invoice settings could not be saved');

    // Field names only. A changed payout account must be traceable, but the
    // account details themselves don't belong in the audit log.
    await this.auditLog.record({
      actor: actorId,
      action: 'invoice_settings.update',
      entityType: 'InvoiceSettings',
      entityId: String(record._id),
      meta: { fields: changed },
    });
    return record;
  }
}
