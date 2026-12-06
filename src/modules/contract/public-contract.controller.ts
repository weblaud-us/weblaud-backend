import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { ContractService } from './contract.service';
import { AcceptContractDto } from './dto/accept-contract.dto';
import { DeclineContractDto } from './dto/decline-contract.dto';
import { Public } from 'src/common/decorators/public.decorator';

/**
 * Signing by emailed link, for a recipient with no portal account — a
 * prospect receiving an NDA or a quotation before any onboarding has
 * happened.
 *
 * Everything here is reachable with nothing but the token, so the surface is
 * deliberately tiny: the token is matched by hash (ContractService.loadByToken),
 * nothing but the one document it names is ever returned, the response shape
 * is the stripped-down public one, and every route is rate-limited — the
 * token is 32 random bytes, and these limits make guessing it pointless
 * rather than merely impractical.
 */
@Controller('public/documents')
@Public()
export class PublicContractController {
  constructor(private readonly service: ContractService) {}

  @Get(':token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  find(@Param('token') token: string) {
    return this.service.findByToken(token);
  }

  @Get(':token/document')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async document(@Param('token') token: string, @Res() res: Response) {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename=document.pdf');
    await this.service.streamDocumentByToken(token, res);
  }

  @Post(':token/sign')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  sign(
    @Param('token') token: string,
    @Body() dto: AcceptContractDto,
    @Req() req,
  ) {
    // The visitor's own IP/UA, forwarded by the website — see
    // client-context.util.ts. On a signature record this is the evidence of
    // who signed, so it must never be this server's address.
    const ip: string = req.clientIp ?? req.ip ?? '';
    const userAgent: string = req.clientUa ?? req.headers['user-agent'] ?? '';
    return this.service.signByToken(token, dto, ip, userAgent);
  }

  @Post(':token/decline')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  decline(
    @Param('token') token: string,
    @Body() dto: DeclineContractDto,
    @Req() req,
  ) {
    const ip: string = req.clientIp ?? req.ip ?? '';
    return this.service.declineByToken(token, dto, ip);
  }

  @Get(':token/signed.pdf')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async signedCopy(@Param('token') token: string, @Res() res: Response) {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename=document-signed.pdf');
    await this.service.streamSignedCopyByToken(token, res);
  }
}
