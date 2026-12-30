import type { ContentBlock, ErrorCode, Message, ToolResult, TurnEvent } from '../shared/protocol.ts';
import { parameterValues, validateSpec, type ModelSpec } from '../shared/spec.ts';
import type { ImageBlock } from './drawings.ts';
import type { Version } from './history.ts';

export const MAX_STEPS = 8;

export class TurnError extends Error {
  code: ErrorCode | 'refusal' | 'max_tokens' | 'max_steps';
  constructor(code: TurnError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export type Progress =
  | { type: 'thinking' }
  | { type: 'text'; text: string }
  | { type: 'writing'; chars: number }
  | { type: 'building' }
  | { type: 'retrying' };

export interface AgentDeps {
  /** 대화 전체를 보내고 응답 이벤트를 차례로 받는다. */
  send(messages: Message[], signal: AbortSignal): AsyncIterable<TurnEvent>;
  /** 모델을 만들어 화면에 적용하고 AI에게 돌려줄 결과를 만든다. 실패하면 던진다. */
  apply(spec: ModelSpec, toolUseId: string): Promise<ToolResult['content']>;
  onProgress(p: Progress): void;
}

/**
 * 마지막이 사용자 메시지인 대화를 받아, AI가 말을 마칠 때까지 진행한다.
 * messages에는 온전한 메시지만 덧붙이므로, 중간에 끊겨도 같은 배열로 다시 부르면 이어진다.
 */
export async function runTurn(messages: Message[], deps: AgentDeps, signal: AbortSignal): Promise<void> {
  const turnStart = messages.findLastIndex((m) => m.role === 'user' && !isToolResultMessage(m));
  for (let step = 0; step < MAX_STEPS; step++) {
    signal.throwIfAborted();
    deps.onProgress({ type: 'thinking' });
    let done: Extract<TurnEvent, { type: 'done' }> | undefined;
    for await (const event of deps.send(messages, signal)) {
      if (event.type === 'error') throw new TurnError(event.code, event.message);
      if (event.type === 'done') done = event;
      else if (event.type === 'tool') deps.onProgress({ type: 'writing', chars: event.chars });
      else deps.onProgress(event);
    }
    signal.throwIfAborted();
    if (!done) throw new TurnError('network', 'stream ended early');

    if (done.stopReason === 'refusal') {
      // 거절된 요청을 남겨두면 이후 대화도 계속 거절될 수 있으므로 이번 요청을 통째로 뺀다.
      messages.splice(turnStart);
      throw new TurnError('refusal', 'refused');
    }
    if (done.content.length) messages.push({ role: 'assistant', content: done.content as Exclude<Message['content'], undefined> });
    const calls = done.content.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use');

    if (done.stopReason !== 'tool_use') {
      // 응답이 잘렸을 때 남은 도구 호출은 실행하지 않되, 대화 형식을 지키려면 결과는 채워야 한다.
      if (calls.length) messages.push({ role: 'user', content: calls.map((c) => failure(c.id, 'Not run: the response was cut off.')) });
      if (done.stopReason === 'max_tokens') throw new TurnError('max_tokens', 'cut off');
      return;
    }

    const results: ToolResult[] = [];
    for (const call of calls) {
      if (signal.aborted) {
        results.push(failure(call.id, 'Cancelled by the user before it ran.'));
        continue;
      }
      const parsed = done.brokenToolIds.includes(call.id)
        ? { error: 'The tool input was not valid JSON. Send the complete input again.' }
        : call.name === 'update_model' ? validateSpec(call.input) : { error: `Unknown tool: ${call.name}` };
      if ('error' in parsed) {
        results.push(failure(call.id, parsed.error));
        continue;
      }
      deps.onProgress({ type: 'building' });
      try {
        results.push({ type: 'tool_result', tool_use_id: call.id, content: await deps.apply(parsed.spec, call.id) });
      } catch (error) {
        results.push(failure(call.id, `${error instanceof Error ? error.message : error}\nThe previous model is still shown.`));
      }
    }
    messages.push({ role: 'user', content: results });
    if (results.some((r) => r.is_error)) deps.onProgress({ type: 'retrying' });
  }
  throw new TurnError('max_steps', 'too many steps');
}

const failure = (id: string, message: string): ToolResult => ({
  type: 'tool_result', tool_use_id: id, is_error: true, content: message,
});

export function isToolResultMessage(m: Message): boolean {
  return Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result');
}

/** 마지막으로 성공한 도구 호출. AI는 이 모델을 현재 모델로 알고 있다. */
function lastAppliedToolUse(messages: Message[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const { content } = messages[i]!;
    if (!Array.isArray(content)) continue;
    const ok = content.findLast((b) => b.type === 'tool_result' && !b.is_error);
    if (ok?.type === 'tool_result') return ok.tool_use_id;
  }
  return undefined;
}

/** 사용자의 말에, AI가 모를 수 있는 화면 상태(되돌리기·슬라이더·선택)를 덧붙인다. */
export function userMessage(text: string, messages: Message[], version: Version | undefined, selected: string | null, drawings: ImageBlock[] = []): Message {
  const state: Record<string, unknown> = {};
  if (version) {
    if (lastAppliedToolUse(messages) === version.toolUseId) state.current_parameter_values = parameterValues(version.spec);
    else state.current_model = version.spec;
    state.selected_part = selected;
  }
  const blocks: Extract<Message['content'], unknown[]> = [...drawings];
  if (version) blocks.push({ type: 'text', text: `<editor_state>${JSON.stringify(state)}</editor_state>` });
  blocks.push({ type: 'text', text });
  return { role: 'user', content: blocks };
}
