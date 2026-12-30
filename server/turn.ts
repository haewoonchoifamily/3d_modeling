import Anthropic from '@anthropic-ai/sdk';
import type { Message } from '../shared/protocol.ts';
import { SYSTEM, TOOLS } from './prompt.ts';

const DEFAULT_MODEL = 'claude-opus-5-6';
const MAX_BODY = 32 * 1024 * 1024; // Claude API의 요청 크기 한도

/**
 * 대화를 받아 Claude에 보내고 응답을 그대로 흘려보낸다. 내 컴퓨터(Node)와 Cloudflare Worker가 함께 쓴다.
 * 응답을 여기서 해석하지 않아야 Cloudflare 무료 요금제의 CPU 한도(10ms) 안에 든다.
 */
export async function handleTurn(request: Request, options: { apiKey?: string; model?: string; signal?: AbortSignal } = {}): Promise<Response> {
  if (request.method !== 'POST' || !request.headers.get('content-type')?.startsWith('application/json')) {
    return errorResponse(405, 'invalid_request_error', 'POST JSON only');
  }
  if (Number(request.headers.get('content-length')) > MAX_BODY) return errorResponse(413, 'request_too_large', 'too large');
  let messages: unknown;
  try {
    messages = ((await request.json()) as { messages?: unknown } | null)?.messages;
  } catch { /* 아래에서 400 */ }
  if (!Array.isArray(messages) || !messages.length) return errorResponse(400, 'invalid_request_error', 'messages required');

  try {
    // 요청마다 만들어야 서버를 켠 뒤에 한 로그인도 반영된다.
    const client = new Anthropic(options.apiKey ? { apiKey: options.apiKey } : {});
    const upstream = await client.beta.messages.create(
      {
        model: options.model || DEFAULT_MODEL,
        max_tokens: 64_000,
        stream: true,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        cache_control: { type: 'ephemeral' },
        // 안전 분류기가 요청을 거절하면 서버가 다른 모델로 한 번 더 시도한다.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM,
        tools: TOOLS,
        messages: messages as Message[],
      },
      { signal: options.signal },
    ).asResponse();
    return new Response(upstream.body, {
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!options.signal?.aborted) console.error('[turn]', message);
    if (error instanceof Anthropic.APIError && error.status) return errorResponse(error.status, error.type ?? 'api_error', message);
    if (error instanceof Anthropic.APIConnectionError) return errorResponse(502, 'api_error', message);
    // 인증 정보가 하나도 없으면 SDK는 요청을 보내기 전에 일반 오류를 던진다.
    if (/authentication|api ?key|credential/i.test(message)) return errorResponse(401, 'authentication_error', message);
    return errorResponse(500, 'api_error', message);
  }
}

/** Claude API와 같은 모양의 오류. 브라우저의 SDK가 그대로 알아듣는다. */
export function errorResponse(status: number, type: string, message: string): Response {
  return Response.json({ type: 'error', error: { type, message } }, { status, headers: { 'cache-control': 'no-store' } });
}
