// The only place that talks to Claude. The key stays on the server and is never logged or returned.
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { buildSystem, PromptSample } from './rice-prompt';
import { readAnswer } from './rice.util';

export const DEFAULT_MODEL = 'claude-sonnet-4-6'; // the model the original analyzer used
/** `ours`: the service failed, so the scan does not count towards the user's daily limit. */
export class AnalysisError extends Error { constructor(message: string, readonly ours: boolean) { super(message); } }
const LATER = 'The analysis service is not available right now. Please try again later.';

@Injectable()
export class RiceClaudeService {
  private readonly logger = new Logger(RiceClaudeService.name);
  private client?: Anthropic;
  constructor(private config: ConfigService) {}

  configured() { return !!this.config.get<string>('ANTHROPIC_API_KEY')?.trim(); }
  model() { return this.config.get<string>('RICE_ANALYZER_MODEL')?.trim() || DEFAULT_MODEL; }

  async analyse(image: Buffer, sample: PromptSample, measured: string): Promise<{ answer: any; model: string; inputTokens: number; outputTokens: number }> {
    if (!this.configured()) throw new AnalysisError(LATER, true);
    this.client ??= new Anthropic({ apiKey: this.config.get<string>('ANTHROPIC_API_KEY')!.trim(), timeout: 180_000, maxRetries: 2 });
    const model = this.model();
    // The original ran this model at temperature 0 for steadier answers. Only the older API version still accepts that,
    // so this one call names it. Other models use their normal settings.
    const steady = model.startsWith('claude-sonnet-4-6');
    const body: any = {
      model, max_tokens: 16000, ...(steady && { temperature: 0 }),
      system: [{ type: 'text', text: buildSystem(sample), cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image.toString('base64') } },
        { type: 'text', text: `${measured}\n\nAnalyze this rice/paddy image. Sample type: ${sample}. Return ONLY a raw JSON object: no prose, no markdown, no explanation. Start your response with { and end with }. List at most 10 representative grains in individual_grains. In observations and conclusion, do not state a score, grade or price.` },
      ] }],
    };
    let reply: Anthropic.Message;
    try {
      reply = await this.client.messages.stream(body, steady ? { headers: { 'anthropic-version': '2023-06-01' } } : undefined).finalMessage();
    } catch (e: any) {
      // Status and type only: an error body could repeat parts of the request.
      this.logger.error(`Rice analysis request failed: ${e?.status ?? ''} ${e?.type ?? e?.name ?? 'error'}`);
      if (e instanceof Anthropic.BadRequestError) throw new AnalysisError('This photo could not be analysed. Try another photo.', true);
      throw new AnalysisError(LATER, true);
    }
    const u = reply.usage;
    const used = { model, inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0 };
    if (reply.stop_reason !== 'end_turn') {
      this.logger.warn(`Rice analysis stopped early: ${reply.stop_reason}`);
      throw new AnalysisError(reply.stop_reason === 'refusal' ? 'This photo could not be analysed. Try another photo.' : 'The analysis was not completed. Please try again.', reply.stop_reason !== 'refusal');
    }
    try { return { answer: readAnswer(reply.content.map((c) => (c.type === 'text' ? c.text : '')).join('')), ...used }; }
    catch { this.logger.warn('Rice analysis answer could not be read'); throw new AnalysisError('The analysis was not completed. Please try again.', true); }
  }
}
