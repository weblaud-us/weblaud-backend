import {
  Controller,
  Post,
  Patch,
  Get,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { ContractService } from './contract.service';
import { CreateContractDto } from './dto/create-contract.dto';
import { UpdateContractDto } from './dto/update-contract.dto';
import { SendContractDto } from './dto/send-contract.dto';
import { AcceptContractDto } from './dto/accept-contract.dto';
import { ContractType } from './schemas/contract.schema';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enum/user.role.enum';

/**
 * Agency-side CRUD for client documents (contracts, quotations, NDAs,
 * proposals). Admin-only — these bind the agency to its client legally, so
 * drafting, sending, countersigning and voiding are never staff actions.
 */
@Controller('contracts')
@UseGuards(RolesGuard)
@Roles(Role.ADMIN)
export class ContractController {
  constructor(private readonly service: ContractService) {}

  @Post()
  @UseInterceptors(FileInterceptor('document'))
  create(
    @Body() dto: CreateContractDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req,
  ) {
    return this.service.create(dto, file, req.user._id.toString());
  }

  @Get()
  findAll(@Query('type') type?: ContractType, @Query('view') view?: string) {
    return view === 'list'
      ? this.service.findList(type)
      : this.service.findAll(type);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Patch(':id')
  @UseInterceptors(FileInterceptor('document'))
  update(
    @Param('id') id: string,
    @Body() dto: UpdateContractDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.service.update(id, dto, file);
  }

  @Post(':id/send')
  send(@Param('id') id: string, @Body() dto: SendContractDto, @Req() req) {
    return this.service.send(id, req.user._id.toString(), dto);
  }

  /** Rotates the signing token and emails a fresh link — see ContractService.resendLink. */
  @Post(':id/resend-link')
  resendLink(
    @Param('id') id: string,
    @Body() dto: SendContractDto,
    @Req() req,
  ) {
    return this.service.resendLink(id, req.user._id.toString(), dto);
  }

  @Post(':id/countersign')
  countersign(
    @Param('id') id: string,
    @Body() dto: AcceptContractDto,
    @Req() req,
  ) {
    // Same client-context reasoning as the portal accept: the signer's own
    // IP/UA as forwarded by the website, not this server's.
    const ip: string = req.clientIp ?? req.ip ?? '';
    const userAgent: string = req.clientUa ?? req.headers['user-agent'] ?? '';
    return this.service.countersign(id, dto, req.user, ip, userAgent);
  }

  @Post(':id/void')
  void(@Param('id') id: string, @Req() req) {
    return this.service.void(id, req.user._id.toString());
  }

  @Get(':id/signed.pdf')
  async signedCopy(
    @Param('id') id: string,
    @Res({ passthrough: false }) res: Response,
  ) {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename=WebLaud-Signed-${id}.pdf`,
    );
    await this.service.streamSignedCopyAsAdmin(id, res);
  }

  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.service.delete(id);
  }
}
