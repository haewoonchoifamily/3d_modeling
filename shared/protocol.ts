import type Anthropic from '@anthropic-ai/sdk';

export type Message = Anthropic.Beta.Messages.BetaMessageParam;
export type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

export type ErrorCode = 'auth' | 'billing' | 'rate_limit' | 'overloaded' | 'too_long' | 'network' | 'unknown';

/** /api/turn이 한 줄에 하나씩 보내는 이벤트 */
export type TurnEvent =
  | { type: 'thinking' }
  | { type: 'text'; text: string }
  | { type: 'tool'; chars: number }
  | { type: 'done'; content: ContentBlock[]; stopReason: string | null; brokenToolIds: string[] }
  | { type: 'error'; code: ErrorCode; message: string };
