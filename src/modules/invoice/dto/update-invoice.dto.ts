import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateInvoiceDto } from './create-invoice.dto';

/**
 * No `status` field — status only ever moves through send()/markPaid()/void(), each an audited, notification-firing event of its own.
 * No `number` either: it is fixed at creation, see the comment on Invoice.number.
 */
export class UpdateInvoiceDto extends PartialType(
  OmitType(CreateInvoiceDto, ['number'] as const),
) {}
