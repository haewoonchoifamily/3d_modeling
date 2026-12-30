import { describe, expect, it, vi } from 'vitest';
import type { Message, TurnEvent } from '../shared/protocol.ts';
import { MAX_STEPS, runTurn, userMessage, type AgentDeps } from '../src/agent.ts';

const input = { title: '컵', parameters: [], code: 'return []' };
const call = (id: string, over = {}) => ({ type: 'tool_use', id, name: 'update_model', input, ...over });
const say = (text: string) => ({ type: 'text', text });
const done = (content: unknown[], stopReason = 'tool_use', brokenToolIds: string[] = []) =>
  ({ type: 'done', content, stopReason, brokenToolIds }) as unknown as TurnEvent;

function setup(responses: TurnEvent[][], apply: AgentDeps['apply'] = async () => 'ok') {
  const messages: Message[] = [{ role: 'user', content: '컵' }];
  const deps = {
    async *send() { yield* responses.shift() ?? []; },
    apply: vi.fn(apply),
    onProgress: vi.fn(),
  };
  const abort = new AbortController();
  return { messages, deps, abort, run: () => runTurn(messages, deps, abort.signal) };
}
const roles = (m: Message[]) => m.map((x) => x.role);
const lastResult = (m: Message[]) => (m.findLast((x) => x.role === 'user')!.content as { is_error?: boolean; content: string }[])[0]!;

describe('runTurn', () => {
  it('모델을 만들고 말로 마무리한다', async () => {
    const t = setup([[done([call('a')])], [done([say('됐어요')], 'end_turn')]]);
    await t.run();
    expect(t.deps.apply).toHaveBeenCalledWith(input, 'a');
    expect(roles(t.messages)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('실패하면 오류를 돌려주고 다시 시도하게 한다', async () => {
    const t = setup([[done([call('a')])], [done([call('b')])], [done([say('ok')], 'end_turn')]],
      vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue('ok'));
    await t.run();
    expect(t.messages[2]!.content).toMatchObject([{ tool_use_id: 'a', is_error: true, content: expect.stringContaining('boom') }]);
    expect(t.messages[4]!.content).toMatchObject([{ tool_use_id: 'b', content: 'ok' }]);
  });

  it('깨진 JSON과 잘못된 입력은 실행하지 않는다', async () => {
    const t = setup([[done([call('a')], 'tool_use', ['a'])], [done([call('b', { input: {} })])], [done([say('x')], 'end_turn')]]);
    await t.run();
    expect(t.deps.apply).not.toHaveBeenCalled();
    expect(t.messages[2]!.content).toMatchObject([{ is_error: true }]);
    expect(t.messages[4]!.content).toMatchObject([{ is_error: true }]);
  });

  it('응답이 잘리면 도구를 실행하지 않고 결과 자리만 채운다', async () => {
    const t = setup([[done([call('a')], 'max_tokens')]]);
    await expect(t.run()).rejects.toMatchObject({ code: 'max_tokens' });
    expect(t.deps.apply).not.toHaveBeenCalled();
    expect(lastResult(t.messages).is_error).toBe(true);
  });

  it('거절되면 이번 요청 전체를 대화에서 뺀다', async () => {
    const t = setup([[done([call('a')])], [done([], 'refusal')]]);
    t.messages.unshift({ role: 'user', content: '이전' }, { role: 'assistant', content: '네' });
    await expect(t.run()).rejects.toMatchObject({ code: 'refusal' });
    expect(t.messages).toHaveLength(2);
  });

  it('스트림이 끊기면 대화를 건드리지 않아 다시 시도할 수 있다', async () => {
    const t = setup([[{ type: 'text', text: '음' }], [done([say('ok')], 'end_turn')]]);
    await expect(t.run()).rejects.toMatchObject({ code: 'network' });
    expect(t.messages).toHaveLength(1);
    await t.run();
    expect(roles(t.messages)).toEqual(['user', 'assistant']);
  });

  it('실행 중에 중단해도 모든 도구 호출에 결과가 남는다', async () => {
    const t = setup([[done([call('a'), call('b')])]], async () => { t.abort.abort(); return 'ok'; });
    await expect(t.run()).rejects.toThrow();
    expect(t.messages[2]!.content).toMatchObject([{ tool_use_id: 'a' }, { tool_use_id: 'b', is_error: true }]);
  });

  it('끝없이 반복하지 않는다', async () => {
    const t = setup(Array.from({ length: 20 }, (_, i) => [done([call(`t${i}`)])]));
    await expect(t.run()).rejects.toMatchObject({ code: 'max_steps' });
    expect(t.deps.apply).toHaveBeenCalledTimes(MAX_STEPS);
  });
});

describe('userMessage', () => {
  const version = { spec: { ...input, code: 'CODE' }, label: '', toolUseId: 'a' };
  const applied = (id: string, is_error = false): Message => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error }] });
  const text = (m: Message) => JSON.stringify(m.content);
  it('AI가 아는 모델이면 코드를 다시 보내지 않는다', () => {
    const m = text(userMessage('빨갛게', [applied('a'), applied('z', true)], version, '손잡이'));
    expect(m).not.toContain('CODE');
    expect(m).toContain('손잡이');
  });
  it('되돌린 모델이면 코드를 함께 보낸다', () => {
    expect(text(userMessage('빨갛게', [applied('a'), applied('b')], version, null))).toContain('CODE');
  });
  it('도면은 말보다 앞에 붙인다', () => {
    const m = userMessage('이대로', [], undefined, null, [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'x' } }]);
    expect((m.content as { type: string }[]).map((b) => b.type)).toEqual(['image', 'text']);
  });
  it('모델이 없으면 말만 보낸다', () => {
    expect(userMessage('컵', [], undefined, null).content).toEqual([{ type: 'text', text: '컵' }]);
  });
});
