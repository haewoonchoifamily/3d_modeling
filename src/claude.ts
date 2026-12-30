import Anthropic from '@anthropic-ai/sdk';
import type { ErrorCode, Message, TurnEvent } from '../shared/protocol.ts';

/**
 * 서버는 Claude의 응답을 그대로 흘려보내고, 해석은 브라우저가 한다.
 * 모델·프롬프트·키는 서버가 정하므로 여기서 보내는 값은 messages만 쓰인다.
 */
export const browserClient = () => new Anthropic({
  apiKey: 'set-by-server',
  dangerouslyAllowBrowser: true,
  maxRetries: 0, // 재시도는 서버가 한다.
  fetch: (_url, init) => fetch('/api/turn', init),
});

/** 대화를 한 번 보내고, 화면에 필요한 이벤트만 추려 흘려보낸다. */
export async function* streamTurn(client: Anthropic, messages: Message[], signal: AbortSignal): AsyncGenerator<TurnEvent> {
  try {
    const stream = client.beta.messages.stream({ model: 'set-by-server', max_tokens: 1, messages }, { signal });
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
    yield { type: 'error', ...describe(error) };
  }
}

function isJson(text: string): boolean {
  try { JSON.parse(text); return true; } catch { return false; }
}

function describe(error: unknown): { code: ErrorCode; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  const type = error instanceof Anthropic.APIError ? (error.type as string | null | undefined) : undefined;
  if (type === 'login_required') return { code: 'login', message };
  if (type === 'daily_limit') return { code: 'daily_limit', message };
  if (type === 'setup_required') return { code: 'setup', message };
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return { code: 'auth', message };
  if (error instanceof Anthropic.RateLimitError) return { code: 'rate_limit', message };
  if (error instanceof Anthropic.APIConnectionError) return { code: 'network', message };
  if (error instanceof Anthropic.APIError) {
    if (type === 'billing_error' || /credit balance/i.test(message)) return { code: 'billing', message };
    if (type === 'overloaded_error' || error.status === 529) return { code: 'overloaded', message };
    if (error.status === 413 || /prompt is too long/i.test(message)) return { code: 'too_long', message };
    return { code: 'unknown', message };
  }
  return { code: 'network', message };
}
