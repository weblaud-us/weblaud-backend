/** One rendered message, as MailService hands it to whichever transport is on. */
export interface MailMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
}

/**
 * The slice of nodemailer's Transporter that MailService uses. Resend (see
 * ResendTransport) and the local-testing SMTP transport both satisfy it.
 *
 * sendMail must reject when the message was not accepted: callers commit state
 * on the strength of it resolving (a contract marked sent, an applicant
 * marked contacted).
 */
export interface MailTransport {
  sendMail(message: MailMessage): Promise<{ messageId?: string }>;
}
