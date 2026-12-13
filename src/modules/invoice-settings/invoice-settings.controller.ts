import { Body, Controller, Get, Patch, Req, UseGuards } from '@nestjs/common';
import { InvoiceSettingsService } from './invoice-settings.service';
import { UpdateInvoiceSettingsDto } from './dto/update-invoice-settings.dto';
import { InvoiceSettingsDocument } from './schemas/invoice-settings.schema';
import { configuredMethods, PAYPAL_CURRENCIES } from './payment-methods';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enum/user.role.enum';
import { stripeCurrencies } from '../invoice/invoice-money';

/** Holds the payout account, so reads are admin-only too. Clients see it only on an invoice PDF they can already open. */
@Controller('invoice-settings')
@UseGuards(RolesGuard)
@Roles(Role.ADMIN)
export class InvoiceSettingsController {
  constructor(private readonly service: InvoiceSettingsService) {}

  @Get()
  async get() {
    return this.present(await this.service.get());
  }

  @Patch()
  async update(@Body() dto: UpdateInvoiceSettingsDto, @Req() req) {
    return this.present(
      await this.service.update(dto, req.user._id.toString()),
    );
  }

  /** Adds which methods are set up. Stripe's keys stay on the server; only whether they work is reported. */
  private present(settings: InvoiceSettingsDocument) {
    return {
      ...settings.toObject(),
      configuredMethods: configuredMethods(
        settings,
        this.service.isCardReady(),
      ),
      paypalCurrencies: [...PAYPAL_CURRENCIES],
      stripeCurrencies: [...stripeCurrencies],
    };
  }
}
