import { randomUUID } from 'crypto';
import { setTimeout as sleep } from 'timers/promises';
import { Resend } from 'resend';
import type { MailMessage, MailTransport } from './mail-transport';

const MAX_ATTEMPTS = 4;

/** Cap on one send including retries; some callers hold an HTTP response on it. */
const SEND_TIMEOUT_MS = 20_000;

/**
 * Sends through Resend's HTTP API. The SDK covers the request itself; this adds
 * the three things it leaves to the caller:
 *
 * - It resolves with `{ error }` instead of rejecting, which would make every
 *   failed send look like a success to MailService.
 * - It has no timeout.
 * - It does not retry. Resend allows only a few requests per second per
 *   account, so the weekly digest or a burst of notifications can hit a 429
 *   that clears a second later.
 */
export class ResendTransport implements MailTransport {
  private readonly client: Resend;

  constructor(apiKey: string) {
    this.client = new Resend(apiKey);
  }

  async sendMail(message: MailMessage): Promise<{ messageId?: string }> {
    const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);
    // Shared by every attempt, so retrying a request whose response was lost
    // cannot deliver the same mail twice.
    const idempotencyKey = randomUUID();

    for (let attempt = 1; ; attempt++) {
      const { data, error, headers } = await this.client.emails.send(message, {
        idempotencyKey,
        signal,
      });

      if (!error) return { messageId: data.id };

      if (signal.aborted) {
        throw new Error(`Resend: no response within ${SEND_TIMEOUT_MS}ms`);
      }

      // By name, not by status: an exhausted daily or monthly quota is also a
      // 429, and retrying that only delays the failure. A null status means
      // the request never got a response.
      const retryable =
        error.name === 'rate_limit_exceeded' ||
        error.name === 'concurrent_idempotent_requests' ||
        error.statusCode === null ||
        error.statusCode >= 500;

      if (!retryable || attempt === MAX_ATTEMPTS) {
        throw new Error(
          `Resend: ${error.message} (${error.name}, status ${error.statusCode ?? 'n/a'})`,
        );
      }

      // Jitter, so a burst that was limited together does not retry together.
      const retryAfter = Number(headers?.['retry-after']);
      const seconds = retryAfter > 0 ? retryAfter : attempt;
      try {
        await sleep(seconds * 1000 + Math.random() * 500, undefined, {
          signal,
        });
      } catch {
        throw new Error(
          `Resend: gave up after ${SEND_TIMEOUT_MS}ms: ${error.message} (${error.name})`,
        );
      }
    }
  }
}
