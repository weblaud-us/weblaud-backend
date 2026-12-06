import { Transform } from 'class-transformer';
import {
  Equals,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

const toBoolean = ({ value }: { value: unknown }) =>
  value === 'true' || value === 'on' || value === '1' ? true : value;

/** Used for both the client's signature and WebLaud's countersignature. */
export class AcceptContractDto {
  /** Typed full legal name — the signer's e-signature. */
  @IsNotEmpty()
  @IsString()
  @MaxLength(200)
  name: string;

  /** "Name and title" is what a document's sign-off block asks for. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  signerTitle?: string;

  /**
   * Only meaningful for a link signer, who has no user record. Ignored for
   * portal signers, whose address comes from their account.
   */
  @IsOptional()
  @IsEmail()
  email?: string;

  /** Optional drawn signature, a data URL from a canvas element. */
  @IsOptional()
  @IsString()
  signatureImage?: string;

  /**
   * Explicit consent to sign electronically (ESIGN/eIDAS): the signature is
   * only evidence of agreement if the signer was told that's what it is, so
   * the checkbox is required rather than defaulted.
   */
  @Transform(toBoolean)
  @Equals(true, {
    message: 'You must agree to sign this document electronically',
  })
  consent: boolean;
}
