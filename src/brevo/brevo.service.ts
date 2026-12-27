import { Injectable, Logger } from '@nestjs/common';

export type TransactionalEmail = {
  to: string;
  subject: string;
} & (
  | { textContent: string; htmlContent?: string }
  | { htmlContent: string; textContent?: string }
);

@Injectable()
export class BrevoService {
  private readonly logger = new Logger(BrevoService.name);

  async sendEmail(message: TransactionalEmail): Promise<string> {
    const apiKey = process.env.BREVO_API_KEY?.trim();
    const email = process.env.BREVO_SENDER_EMAIL?.trim();
    const name = process.env.BREVO_SENDER_NAME?.trim() || 'ARIS';
    if (!apiKey || !email) {
      throw new Error('Set BREVO_API_KEY and BREVO_SENDER_EMAIL to send email');
    }

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        sender: { email, name },
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.textContent,
        htmlContent: message.htmlContent,
      }),
    });
    if (!response.ok) {
      throw new Error(`Brevo email request failed (HTTP ${response.status})`);
    }

    const result: unknown = await response.json();
    if (
      !result ||
      typeof result !== 'object' ||
      !('messageId' in result) ||
      typeof result.messageId !== 'string' ||
      !result.messageId
    ) {
      throw new Error('Brevo response is missing the message ID');
    }
    this.logger.log(
      `Brevo accepted email for delivery (message ID ${result.messageId})`,
    );
    return result.messageId;
  }
}
