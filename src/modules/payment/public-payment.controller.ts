import { Controller, Get, Header, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PaymentService } from './payment.service';
import { Public } from 'src/common/decorators/public.decorator';

/**
 * Paying by card from the link on an invoice PDF, with no portal account —
 * the person who pays is often the client's accountant, not the person we
 * work with.
 *
 * The token (32 random bytes) is the only credential, so this follows
 * PublicContractController: it says nothing beyond the number and the amount
 * owed, the only thing it can do is open a Stripe checkout for that one
 * invoice, and both routes are rate-limited.
 */
@Controller('public/invoices')
@Public()
export class PublicPaymentController {
  constructor(private readonly service: PaymentService) {}

  @Get(':id/:token')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  find(@Param('id') id: string, @Param('token') token: string) {
    return this.service.findPublicInvoice(id, token);
  }

  // POST, not a link that opens Stripe directly: mail scanners follow links,
  // and each visit would start a checkout and close the one before it.
  @Post(':id/:token/checkout')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  checkout(@Param('id') id: string, @Param('token') token: string) {
    return this.service.createPublicCheckoutSession(id, token);
  }
}
