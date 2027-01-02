import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

const GROQ_CHAT_COMPLETIONS_URL =
  'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
const REQUEST_TIMEOUT_MS = 20_000;

export interface GroqChatOptions {
  systemPrompt: string;
  userContent: string;
  temperature?: number;
  jsonObject?: boolean;
  errorContext?: string;
}

export interface GroqChatResult {
  model: string;
  content: string;
}

@Injectable()
export class GroqClient {
  private readonly logger = new Logger(GroqClient.name);

  async chatCompletion(options: GroqChatOptions): Promise<GroqChatResult> {
    const context = options.errorContext ?? 'AI request';
    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) {
      throw new ServiceUnavailableException(
        `${context} is not configured on the server (missing GROQ_API_KEY).`,
      );
    }

    const model = process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const body: Record<string, unknown> = {
        model,
        temperature: options.temperature ?? 0,
        messages: [
          { role: 'system', content: options.systemPrompt },
          { role: 'user', content: options.userContent },
        ],
      };
      if (options.jsonObject) {
        body.response_format = { type: 'json_object' };
      }

      const response = await fetch(GROQ_CHAT_COMPLETIONS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        this.logger.warn(
          `Groq API error (${response.status}): ${errorText.slice(0, 300)}`,
        );
        throw new BadGatewayException(
          response.status === 429
            ? `${context} rate limit reached. Please try again shortly.`
            : `${context} service returned an error.`,
        );
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data?.choices?.[0]?.message?.content?.trim();
      if (!content) {
        throw new BadGatewayException(
          `${context} returned an empty response.`,
        );
      }

      return { model, content };
    } catch (error) {
      if (
        error instanceof BadGatewayException ||
        error instanceof ServiceUnavailableException
      ) {
        throw error;
      }
      const message =
        error instanceof Error && error.name === 'AbortError'
          ? `${context} timed out.`
          : `Failed to reach ${context.toLowerCase()} service.`;
      this.logger.warn(message);
      throw new BadGatewayException(message);
    } finally {
      clearTimeout(timer);
    }
  }
}
