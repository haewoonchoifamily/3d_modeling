import Anthropic from '@anthropic-ai/sdk';
import type { ErrorCode, Message, TurnEvent } from '../shared/protocol.ts';
import { SYSTEM, TOOLS } from './prompt.ts';

const MODEL = process.env.MODELER_MODEL || 'claude-opus-5-6';

/** 대화를 Claude에 한 번 보내고, 화면에 필요한 이벤트만 추려 흘려보낸다. */
export async function* streamTurn(client: Anthropic, messages: Message[], signal: AbortSignal): AsyncGenerator<TurnEvent> {
  try {
    const stream = client.beta.messages.stream(
      {
        model: MODEL,
        max_tokens: 64_000,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        cache_control: { type: 'ephemeral' },
        // 안전 분류기가 요청을 거절하면 서버가 다른 모델로 한 번 더 시도한다.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM,
        tools: TOOLS,
        messages,
      },
      { signal },
    );
    // SDK는 잘린 JSON도 너그럽게 읽어 버리므로, 원문을 모아 엄격하게 다시 검사한다.
    const rawInputs = new Map<number, { id: string; json: string }>();
    for await (const event of stream) {
      if (event.type === 'content_block_start') {
        if (event.content_block.type === 'thinking') yield { type: 'thinking' };
        if (event.content_block.type === 'tool_use') {
          rawInputs.set(event.index, { id: event.content_block.id, json: '' });
          yield { type: 'tool', chars: 0 };
        }
      } else if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') yield { type: 'text', text: event.delta.text };
        if (event.delta.type === 'input_json_delta') {
          const raw = rawInputs.get(event.index);
          if (raw) {
            raw.json += event.delta.partial_json;
            yield { type: 'tool', chars: raw.json.length };
          }
        }
      }
    }
    const message = await stream.finalMessage();
    const brokenToolIds = [...rawInputs.values()].filter((r) => !isJson(r.json)).map((r) => r.id);
    yield { type: 'done', content: message.content, stopReason: message.stop_reason, brokenToolIds };
  } catch (error) {
    if (signal.aborted) return;
    console.error('[turn]', error instanceof Error ? error.message : error);
    yield { type: 'error', ...describe(error) };
  }
}

function isJson(text: string): boolean {
  try { JSON.parse(text); return true; } catch { return false; }
}

export function describe(error: unknown): { code: ErrorCode; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return { code: 'auth', message };
  if (error instanceof Anthropic.RateLimitError) return { code: 'rate_limit', message };
  if (error instanceof Anthropic.APIConnectionError) return { code: 'network', message };
  if (error instanceof Anthropic.APIError) {
    if (error.type === 'billing_error' || /credit balance/i.test(message)) return { code: 'billing', message };
    if (error.type === 'overloaded_error' || error.status === 529) return { code: 'overloaded', message };
    if (error.status === 413 || /prompt is too long/i.test(message)) return { code: 'too_long', message };
    return { code: 'unknown', message };
  }
  // 인증 정보가 하나도 없으면 SDK는 요청을 보내기 전에 일반 오류를 던진다.
  if (/authentication|api ?key|credential/i.test(message)) return { code: 'auth', message };
  return { code: 'unknown', message };
}
