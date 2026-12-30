import { describe, expect, it } from 'vitest';
import type { Message, TurnEvent } from '../shared/protocol.ts';
import { parseReply, sampleTurn, toSampleInput, visibleText, type Sample } from '../src/sample.ts';

const block = (code = 'return [part("a", box(1, 2, 3), "#ffffff")];') =>
  `<update_model>\n{"title":"컵","parameters":[]}\n<code>\n${code}\n</code>\n</update_model>`;
const model = (id: string, code: string): Message[] => [
  { role: 'assistant', content: [{ type: 'tool_use', id, name: 'update_model', input: { title: '컵', parameters: [], code } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [
    { type: 'text', text: '{"ok":true}' },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: btoa('jpg') } },
  ] }] },
];

describe('parseReply', () => {
  it('말과 모델을 나눈다', () => {
    const code = 'const a = `</b>` && 1 < 2;\nreturn [];';
    expect(parseReply(`만들게요.\n${block(code)}\n<result>지어낸 결과</result>`))
      .toEqual({ say: '만들게요.', call: { input: { title: '컵', parameters: [], code } } });
  });
  it('마크다운 울타리를 벗긴다', () => {
    expect(parseReply('<update_model>\n```json\n{"title":"컵"}\n```\n<code>\n```js\nreturn [];\n```\n</code>\n</update_model>').call)
      .toEqual({ input: { title: '컵', code: 'return [];' } });
  });
  it('잘리거나 깨진 모델은 null로 알린다', () => {
    expect(parseReply(block().slice(0, -10)).call).toEqual({ input: null });
    expect(parseReply('<update_model>{title}<code>x</code></update_model>').call).toEqual({ input: null });
  });
  it('모델이 없으면 말만 있다', () => expect(parseReply('네. ')).toEqual({ say: '네.' }));
});

it('visibleText는 태그가 되다 만 꼬리를 숨긴다', () => {
  expect(visibleText('만들게요.\n<upda')).toBe('만들게요.');
  expect(visibleText(`만들게요.\n${block()}`)).toBe('만들게요.');
  expect(visibleText('1 < 2')).toBe('1 < 2');
});

describe('toSampleInput', () => {
  it('도구 호출과 결과를 글로 바꾸고 마지막 그림만 붙인다', () => {
    const { input, images } = toSampleInput([{ role: 'user', content: '컵' }, ...model('a', 'A'), ...model('b', 'B')], 4);
    expect(input.map((m) => m.role)).toEqual(['user', 'user', 'assistant', 'user', 'assistant', 'user']);
    expect(input[4]!.content).toContain('<code>\nB\n</code>');
    expect(input[5]!.content).toBe('<result>{"ok":true}</result>');
    expect(images).toHaveLength(1);
  });
  it('도면은 결과 그림 뒤에 매번 함께 보내고 순서를 알려 준다', () => {
    const picture = (data: string) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: btoa(data) } });
    const messages: Message[] = [{ role: 'user', content: [picture('one'), picture('three'), { type: 'text', text: '만들어 줘' }] }, ...model('a', 'A')];
    const all = toSampleInput(messages, 4);
    expect(all.images.map((b) => b.size)).toEqual([3, 3, 5]);
    expect(all.input.at(-1)!.content).toContain("1: your current result (four views); 2: the user's drawing 1 of 2; 3: the user's drawing 2 of 2");
    expect(all.input[1]!.content).toContain('만들어 줘');
    expect(toSampleInput(messages, 2).images).toHaveLength(2);
    expect(toSampleInput(messages, 0).images).toHaveLength(0);
    expect(toSampleInput(messages.slice(0, 1), 4).input.at(-1)!.content).toContain("1: the user's drawing 1 of 2");
  });
  it('길어지면 오래된 말부터 빼되 마지막 모델은 남긴다', () => {
    const { input } = toSampleInput([
      { role: 'user', content: '처음' }, ...model('a', 'OLD'.repeat(9000)), ...model('b', `NEW${'x'.repeat(40_000)}`),
      { role: 'assistant', content: '됐어요' }, { role: 'user', content: '고마워' },
    ]);
    expect(input).toHaveLength(2);
    expect(input[0]!.content).toContain('NEW');
    expect(input[0]!.content).not.toContain('OLD');
    expect(input[1]!.content).toBe('고마워');
  });
});

describe('sampleTurn', () => {
  const collect = async (sample: Sample, signal = new AbortController().signal) => {
    const events: TurnEvent[] = [];
    for await (const e of sampleTurn(sample, 4, [{ role: 'user', content: '컵' }], signal)) events.push(e);
    return events;
  };
  const streaming = (text: string, truncated = false): Sample => async (_, { onText }) => {
    for (let i = 7; i < text.length; i += 7) { onText({ text: text.slice(0, i) }); await Promise.resolve(); }
    onText({ text });
    return { text, truncated };
  };
  const shown = (events: TurnEvent[]) => events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');

  it('말은 바로 보여 주고 모델은 도구 호출로 바꾼다', async () => {
    const events = await collect(streaming(`컵을 만들게요.\n\n${block()}`));
    expect(shown(events)).toBe('컵을 만들게요.');
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'tool_use', brokenToolIds: [], content: [{ type: 'text' }, { type: 'tool_use', input: { title: '컵' } }] });
  });
  it('말만 하면 전부 보여 주고 끝낸다', async () => {
    const events = await collect(streaming('두 줄로\n\n답해요 <'));
    expect(shown(events)).toBe('두 줄로\n\n답해요 <');
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'end_turn' });
  });
  it('잘린 답과 깨진 모델을 구분해 알린다', async () => {
    expect((await collect(streaming(block().slice(0, 40), true))).at(-1)).toMatchObject({ stopReason: 'max_tokens' });
    const done = (await collect(streaming(block().slice(0, 40)))).at(-1) as Extract<TurnEvent, { type: 'done' }>;
    expect(done.brokenToolIds).toHaveLength(1);
  });
  it('오류를 화면에 쓸 종류로 바꾼다', async () => {
    const fail = (e: object) => collect(() => Promise.reject(e));
    expect(await fail({ code: 'not_granted' })).toMatchObject([{ type: 'error', code: 'denied' }]);
    expect(await fail({ code: 'rate_limited', reason: 'usage_limit' })).toMatchObject([{ code: 'usage_limit' }]);
    expect(await fail({ code: 'refused' })).toMatchObject([{ type: 'done', stopReason: 'refusal' }]);
    expect(await fail({ code: 'something_new' })).toMatchObject([{ code: 'unknown' }]);
  });
  it('중단하면 조용히 끝난다', async () => {
    const abort = new AbortController();
    const events = await collect((_, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject({ code: 'cancelled' }));
      setTimeout(() => abort.abort());
    }), abort.signal);
    expect(events).toEqual([]);
  });
});
