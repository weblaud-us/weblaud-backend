import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { DeliveryService } from './delivery.service';
@Controller('portal')
export class DeliveryController {
  constructor(private service: DeliveryService) {}
  @Get('projects/:id/delivery')
  @Header('Cache-Control', 'private, no-store')
  view(@Param('id') id: string, @Req() req) {
    return this.service.overview(id, req.user);
  }
  @Post('projects/:id/delivery/publish')
  publish(@Param('id') id: string, @Body() body: unknown, @Req() req) {
    return this.service.publish(id, req.user, body);
  }
  @Post('projects/:id/delivery/acknowledge')
  accept(@Param('id') id: string, @Body() body: unknown, @Req() req) {
    return this.service.acknowledge(id, req.user, body);
  }
  @Post('projects/:id/delivery/support')
  ticket(@Param('id') id: string, @Body() body: unknown, @Req() req) {
    return this.service.support(id, req.user, body);
  }
  @Get('support/queue')
  @Header('Cache-Control', 'private, no-store')
  queue(@Req() req) {
    return this.service.queue(req.user);
  }
  @Get('invoices/:id/payments/:paymentId/receipt')
  async receipt(
    @Param('id') id: string,
    @Param('paymentId') paymentId: string,
    @Req() req,
    @Res() res: Response,
  ) {
    const pdf = await this.service.receipt(id, paymentId, req.user);
    res
      .set({
        'Cache-Control': 'private, no-store, no-transform',
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="WebLaud-Receipt-${paymentId}.pdf"`,
      })
      .send(pdf);
  }
  @Get('invoices/:id/history')
  @Header('Cache-Control', 'private, no-store')
  history(@Param('id') id: string, @Req() req) {
    return this.service.history(id, req.user);
  }
}
