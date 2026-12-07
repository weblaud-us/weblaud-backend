import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { DashboardNotifierService } from './dashboard-notifier.service';
import type { MailTransport } from './mail-transport';
import { MailService } from './mail.service';
import { ResendTransport } from './resend.transport';

/**
 * Resend whenever RESEND_API_KEY is set, which validateEnv requires in
 * production. SMTP remains only so local testing can deliver to Mailpit
 * (docker-compose.local.yml) instead of real inboxes.
 *
 * Neither branch contacts the provider at boot: an outage in a subsystem that
 * only sends notifications must not stop the API from starting. Failures
 * surface per send, in MailService.
 */
export function createMailTransport(config: ConfigService): MailTransport {
  const logger = new Logger('MailTransport');

  const resendApiKey = config.get<string>('mail.resendApiKey');
  if (resendApiKey) {
    logger.log('Sending mail through Resend');
    return new ResendTransport(resendApiKey);
  }

  const host = config.get<string>('mail.host');
  const port = config.get<number>('mail.port');
  const user = config.get<string>('mail.user');
  const pass = config.get<string>('mail.pass');

  if (!host || !user || !pass) {
    throw new Error(
      'Missing mail configuration: set RESEND_API_KEY, or MAIL_HOST, MAIL_USER and MAIL_PASS for local SMTP',
    );
  }

  logger.log(`Sending mail through SMTP at ${host}:${port}`);
  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465, // true for 465, false for other ports
    auth: { user, pass },
    // The defaults run to minutes, so a server that is down would hang requests.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

@Module({
  imports: [ConfigModule],
  providers: [
    MailService,
    DashboardNotifierService,
    {
      provide: 'MAIL_TRANSPORTER',
      useFactory: createMailTransport,
      inject: [ConfigService],
    },
  ],
  exports: [MailService, DashboardNotifierService],
})
export class MailModule {}
