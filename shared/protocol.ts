import type Anthropic from '@anthropic-ai/sdk';

export type Message = Anthropic.Beta.Messages.BetaMessageParam;
export type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

export type ErrorCode = 'login' | 'setup' | 'daily_limit' | 'auth' | 'billing' | 'rate_limit' | 'overloaded' | 'too_long' | 'network' | 'unknown'
  // claude.ai 페이지에서만 나온다.
  | 'usage_limit' | 'denied' | 'session' | 'unavailable';

/** Claude의 응답에서 추린 이벤트 */
export type TurnEvent =
  | { type: 'thinking' }
  | { type: 'text'; text: string }
  | { type: 'tool'; chars: number }
  | { type: 'done'; content: ContentBlock[]; stopReason: string | null; brokenToolIds: string[] }
  | { type: 'error'; code: ErrorCode; message: string };
