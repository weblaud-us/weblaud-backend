import { ArrayUnique, IsArray, IsEnum } from 'class-validator';
import { PaymentMethod } from 'src/modules/invoice-settings/payment-methods';

/** The one thing that can change on an invoice already sent — see InvoiceService.setPaymentMethods. */
export class SetPaymentMethodsDto {
  @IsArray()
  @ArrayUnique()
  @IsEnum(PaymentMethod, { each: true })
  paymentMethods: PaymentMethod[];
}
