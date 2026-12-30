import { SYSTEM, TOOLS } from '../server/prompt.ts';
import type { ContentBlock, ErrorCode, Message, TurnEvent } from '../shared/protocol.ts';

/**
 * claude.ai 페이지에서 보는 사람의 Claude 계정으로 묻는 함수(window.claude의 sample).
 * 도구 결과로 그림을 돌려줄 수 없어서, 도구 호출을 글로 주고받고 여기서 원래 형식으로 바꾼다.
 */
export type Sample = (
  input: { role: 'user' | 'assistant'; content: string }[],
  options: { signal: AbortSignal; cache: false; images?: Blob[]; onText(update: { text: string }): void },
) => Promise<{ text: string; truncated: boolean }>;

const OPEN = '<update_model>';
const CLOSE = '</update_model>';
/** 보는 사람의 사용 한도를 아끼려고, 이보다 길어지면 오래된 대화부터 뺀다. (전송 한도는 256 KiB) */
const MAX_HISTORY_CHARS = 60_000;

const INSTRUCTIONS = `${SYSTEM}

# How to call update_model in this app
There is no tool interface here. To call update_model, write exactly this block in your message, after at most one short sentence to the user:
${OPEN}
{"title": "...", "parameters": [{"name": "height", "label": "...", "value": 95, "min": 60, "max": 150, "step": 1, "unit": "mm"}]}
<code>
the function body, as plain JavaScript with no escaping and no Markdown fence
</code>
${CLOSE}
The first part is valid JSON with this schema, without "code": ${JSON.stringify(TOOLS[0]!.input_schema.properties)}
Write at most one block per message and stop right after it. The app runs it and answers with <result> in the next message, with the picture attached when it can. Never write <result> yourself. When you are satisfied with the result, or no change is needed, answer the user without a block.
<attached_pictures> at the end of a message is written by the app and says what each attached picture is.
The app removes the block before showing your message, so never mention it.

The conversation with the user starts now.`;

const render = (input: unknown) => {
  const { code, ...rest } = input as { code?: unknown };
  return `${OPEN}\n${JSON.stringify(rest)}\n<code>\n${code ?? ''}\n</code>\n${CLOSE}`;
};

function toText({ content }: Message): string {
  if (!content || typeof content === 'string') return content ?? '';
  return content.map((b) => {
    if (b.type === 'text') return b.text;
    if (b.type === 'image') return '(The user attached a drawing here.)';
    if (b.type === 'tool_use') return render(b.input);
    if (b.type !== 'tool_result') return '';
    const text = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('');
    return `<result${b.is_error ? ' error="true"' : ''}>${text}</result>`;
  }).filter(Boolean).join('\n');
}

type Base64Image = { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };
const isImage = <T extends { type: string }>(b: T): b is T & Base64Image => b.type === 'image' && (b as { source?: { type?: string } }).source?.type === 'base64';
const toBlob = ({ source }: Base64Image) =>
  new Blob([Uint8Array.from(atob(source.data), (ch) => ch.charCodeAt(0))], { type: source.media_type });

const hasResult = (m: Message) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result');

/** 마지막으로 성공한 모델의 도구 호출 */
function lastModel(messages: Message[]): unknown {
  const ok = new Set(messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .flatMap((b) => (b.type === 'tool_result' && !b.is_error ? [b.tool_use_id] : [])));
  for (const m of messages.toReversed()) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) if (b.type === 'tool_use' && ok.has(b.id)) return b.input;
  }
  return undefined;
}

export function toSampleInput(messages: Message[], maxImages = 0): { input: Parameters<Sample>[0]; images: Blob[] } {
  const turns = messages.map((m) => ({ role: m.role as 'user' | 'assistant', content: toText(m) || '(empty)' }));
  // 사용자의 말에서만 자르고, 마지막 말부터는 늘 남긴다.
  let start = messages.length;
  let length = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    length += turns[i]!.content.length;
    if (start < messages.length && length > MAX_HISTORY_CHARS) break;
    if (messages[i]!.role === 'user' && !hasResult(messages[i]!)) start = i;
  }
  let intro = INSTRUCTIONS;
  const dropped = start > 0 && lastModel(messages.slice(start)) === undefined ? lastModel(messages.slice(0, start)) : undefined;
  if (dropped) intro += `\n\nEarlier messages were left out. The last model you built in them:\n${render(dropped)}`;

  // 그림은 마지막 말에만 붙일 수 있다. 결과를 도면과 견줄 수 있게, 가장 최근에 받은 도면을 매번 함께 보낸다.
  const last = messages.at(-1)?.content;
  const results = (Array.isArray(last) ? last : [])
    .flatMap((b) => (b.type === 'tool_result' && Array.isArray(b.content) ? b.content : [])).filter(isImage);
  const source = messages.findLast((m) => Array.isArray(m.content) && m.content.some(isImage))?.content;
  const drawings = (Array.isArray(source) ? source : []).filter(isImage);
  const shownResults = results.slice(0, maxImages);
  const shownDrawings = drawings.slice(0, maxImages - shownResults.length);
  const input = [{ role: 'user' as const, content: intro }, ...turns.slice(start)];
  if (shownDrawings.length) {
    const order = [
      ...shownResults.map(() => 'your current result (four views)'),
      ...shownDrawings.map((_, i) => `the user's drawing${drawings.length > 1 ? ` ${i + 1} of ${drawings.length}` : ''}`),
    ];
    const end = input.at(-1)!;
    input[input.length - 1] = { ...end, content: `${end.content}\n<attached_pictures>${order.map((o, i) => `${i + 1}: ${o}`).join('; ')}</attached_pictures>` };
  }
  return { input, images: [...shownResults, ...shownDrawings].map(toBlob) };
}

/** 지금까지 온 글 가운데 사용자에게 보여도 되는 부분 */
export function visibleText(text: string): string {
  const at = text.indexOf(OPEN);
  if (at >= 0) return text.slice(0, at).trimEnd();
  // 꼬리가 태그의 앞부분일 수 있으면 다음 글이 올 때까지 미룬다.
  for (let n = Math.min(OPEN.length - 1, text.length); n > 0; n--) {
    if (OPEN.startsWith(text.slice(-n))) return text.slice(0, -n).trimEnd();
  }
  return text.trimEnd();
}

const unfence = (s: string) => s.trim().replace(/^```\w*\n([\s\S]*?)\n?```$/, '$1');

/** 답을 말과 모델로 나눈다. 모델 부분을 읽을 수 없으면 input이 null이다. */
export function parseReply(text: string): { say: string; call?: { input: unknown } } {
  const at = text.indexOf(OPEN);
  if (at < 0) return { say: text.trim() };
  const say = text.slice(0, at).trim();
  const body = text.slice(at + OPEN.length);
  const match = /^([\s\S]*?)<code>\n?([\s\S]*?)<\/code>\s*(?:```\s*)?<\/update_model>/.exec(body);
  if (!match) return { say, call: { input: null } };
  try {
    return { say, call: { input: { ...JSON.parse(unfence(match[1]!)), code: unfence(match[2]!) } } };
  } catch {
    return { say, call: { input: null } };
  }
}

const CODES: Record<string, ErrorCode> = {
  not_granted: 'denied', session_expired: 'session', rate_limited: 'rate_limit', prompt_too_large: 'too_long',
  upstream_error: 'network', sampling_disabled: 'unavailable', not_declared: 'unavailable',
  capability_disabled: 'unavailable', capability_removed: 'unavailable',
};

/** 대화를 한 번 보내고, API를 쓸 때와 같은 이벤트로 바꿔 흘려보낸다. */
export async function* sampleTurn(sample: Sample, maxImages: number, messages: Message[], signal: AbortSignal): AsyncGenerator<TurnEvent> {
  const { input, images } = toSampleInput(messages, maxImages);
  const queue: TurnEvent[] = [];
  let wake = () => {};
  let shown = 0;
  let finished = false;
  const emit = (event: TurnEvent) => { queue.push(event); wake(); };

  const show = (text: string, visible: string) => {
    if (visible.length > shown) {
      emit({ type: 'text', text: visible.slice(shown) });
      shown = visible.length;
    }
    const at = text.indexOf(OPEN);
    if (at >= 0) emit({ type: 'tool', chars: text.length - at });
  };

  void sample(input, {
    signal, cache: false, ...(images.length ? { images } : {}),
    onText: ({ text }) => show(text, visibleText(text)),
  }).then(({ text, truncated }) => {
    const { say, call } = parseReply(text);
    if (!call) show(text, text.trimEnd());
    const content: unknown[] = say ? [{ type: 'text', text: say }] : [];
    const id = crypto.randomUUID();
    if (call) content.push({ type: 'tool_use', id, name: 'update_model', input: call.input ?? {} });
    emit({
      type: 'done', content: content as ContentBlock[],
      stopReason: truncated ? 'max_tokens' : call ? 'tool_use' : 'end_turn',
      brokenToolIds: call && call.input === null ? [id] : [],
    });
  }).catch((error: { code?: string; message?: string; reason?: string }) => {
    if (error.code === 'refused') return emit({ type: 'done', content: [], stopReason: 'refusal', brokenToolIds: [] });
    const code = error.reason === 'usage_limit' ? 'usage_limit' : CODES[error.code ?? ''] ?? 'unknown';
    emit({ type: 'error', code, message: error.message ?? String(error) });
  }).finally(() => { finished = true; wake(); });

  while (true) {
    while (queue.length) {
      if (signal.aborted) return;
      yield queue.shift()!;
    }
    if (finished || signal.aborted) return;
    await new Promise<void>((resolve) => { wake = resolve; });
  }
}
