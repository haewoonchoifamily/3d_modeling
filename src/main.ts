import type { Message } from '../shared/protocol.ts';
import { withParameter, type ModelSpec, type Parameter } from '../shared/spec.ts';
import { runTurn, TurnError, userMessage, type Progress } from './agent.ts';
import { browserClient, streamTurn } from './claude.ts';
import { BuildError, Engine } from './engine/client.ts';
import type { BuildResult } from './engine/kernel.ts';
import { toGlb, toStl } from './export.ts';
import { canRedo, canUndo, current, emptyHistory, goTo, push } from './history.ts';
import { deleteProject, listProjects, saveProject, type LogEntry, type Project } from './store.ts';
import { Viewer } from './viewer.ts';

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const log = $('#log');
const form = $<HTMLFormElement>('#form');
const input = $<HTMLTextAreaElement>('#input');
const send = $<HTMLButtonElement>('#send');
const picked = $('#picked');
const params = $('#params');
const notice = $('#notice');
const projectList = $<HTMLSelectElement>('#projects');
const buttons = {
  undo: $<HTMLButtonElement>('#undo'), redo: $<HTMLButtonElement>('#redo'), reset: $<HTMLButtonElement>('#reset'),
  stl: $<HTMLButtonElement>('#stl'), glb: $<HTMLButtonElement>('#glb'),
  new: $<HTMLButtonElement>('#new'), delete: $<HTMLButtonElement>('#delete'),
};

const EXAMPLES = ['손잡이가 달린 머그컵', '벽에 나사로 다는 헤드폰 걸이', '칸이 3개인 연필꽂이, 모서리는 둥글게', '지름 60mm, 이가 20개인 톱니바퀴'];

const HOSTED = !['localhost', '127.0.0.1'].includes(location.hostname);
const ERRORS: Record<TurnError['code'], string> = {
  login: '비밀번호를 입력해야 대화할 수 있습니다.',
  auth: HOSTED
    ? 'Claude API 키가 맞지 않습니다. Cloudflare에 등록한 ANTHROPIC_API_KEY를 확인해 주세요.'
    : 'Claude API 키를 확인할 수 없습니다. 프로그램 폴더의 .env 파일에 ANTHROPIC_API_KEY를 넣고 다시 실행해 주세요.',
  setup: '아직 배포 설정이 끝나지 않았습니다. Cloudflare에 비밀값 ANTHROPIC_API_KEY와 ACCESS_PASSWORD(12자 이상)를 등록해 주세요.',
  billing: 'Claude API 사용 잔액이 부족합니다. Claude Console에서 충전한 뒤 다시 시도해 주세요.',
  rate_limit: '짧은 시간에 요청이 많았습니다. 잠시 후 다시 시도해 주세요.',
  overloaded: '지금 Claude에 요청이 몰려 있습니다. 잠시 후 다시 시도해 주세요.',
  too_long: '대화가 너무 길어졌습니다. 모델을 파일로 저장하고 새 작업을 시작해 주세요.',
  network: '연결이 끊어졌습니다. 프로그램이 실행 중인지, 인터넷이 연결되어 있는지 확인해 주세요.',
  unknown: '요청을 처리하지 못했습니다.',
  refusal: 'Claude가 이 요청에는 답하지 않았습니다. 다르게 표현해 주세요.',
  max_tokens: '답이 너무 길어 중간에 끊겼습니다. 더 작은 단계로 나누어 말해 주세요.',
  max_steps: '여러 번 고쳐 봤지만 끝내지 못했습니다. 화면에는 마지막으로 성공한 모델이 있습니다. 더 단순하게 요청해 주세요.',
};
const RETRYABLE = new Set<string>(['auth', 'setup', 'billing', 'rate_limit', 'overloaded', 'network', 'unknown']);

const engine = new Engine();
const viewer = new Viewer($('#view'));
let project = newProject();
let selected: string | null = null;
let running: AbortController | null = null;
/** 화면 전환 중이거나 모델을 다시 만드는 중 */
let busy = false;

function newProject(): Project {
  return { id: crypto.randomUUID(), title: '', updatedAt: Date.now(), messages: [], log: [], history: emptyHistory() };
}

// ── 대화 ─────────────────────────────────────────────

form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (running) running.abort();
  else void say(input.value);
});
input.addEventListener('keydown', (e) => {
  // 한글을 조합하는 중의 Enter는 글자 확정이므로 보내지 않는다.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!running) void say(input.value);
  }
});

async function say(raw: string) {
  const text = raw.trim();
  if (!text || running || busy) return;
  input.value = '';
  project.messages.push(userMessage(text, project.messages, current(project.history), selected));
  project.title ||= text.slice(0, 40);
  addLog({ from: 'user', text });
  await converse();
}

async function converse() {
  const target = project;
  running = new AbortController();
  refresh();
  const status = document.createElement('p');
  status.className = 'status';
  log.append(status);
  let bubble: { entry: LogEntry; el: HTMLElement } | null = null;

  const onProgress = (p: Progress) => {
    if (p.type === 'text') {
      if (!bubble) {
        const entry: LogEntry = { from: 'ai', text: '' };
        target.log.push(entry);
        bubble = { entry, el: logElement(entry) };
        status.before(bubble.el);
      }
      bubble.entry.text += p.text;
      bubble.el.textContent = bubble.entry.text;
    } else {
      bubble = null;
      status.textContent = {
        thinking: '생각하는 중', building: '모델을 만드는 중', retrying: '문제를 찾아 고치는 중',
        writing: '모델을 설계하는 중',
      }[p.type];
    }
    status.hidden = p.type === 'text';
    scrollToEnd();
  };

  try {
    status.textContent = '생각하는 중';
    await runTurn(target.messages, { send: requestTurn, apply: applyFromAi, onProgress }, running.signal);
  } catch (error) {
    if (running.signal.aborted) {
      addLog({ from: 'note', text: '중단했습니다.' });
    } else {
      const code = error instanceof TurnError ? error.code : 'unknown';
      if (code === 'login') return login.showModal();
      if (code === 'unknown') console.error(error);
      const detail = code === 'unknown' && error instanceof Error ? `\n${error.message}` : '';
      addLog({ from: 'note', text: ERRORS[code] + detail });
      if (RETRYABLE.has(code)) offerRetry();
    }
  } finally {
    status.remove();
    running = null;
    refresh();
    void save();
    scrollToEnd();
  }
}

function offerRetry() {
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = '다시 시도';
  retry.onclick = () => {
    if (running || busy) return;
    retry.remove();
    void converse();
  };
  log.querySelector('.note:last-of-type')?.append(retry);
}

const claude = browserClient();
const requestTurn = (messages: Message[], signal: AbortSignal) => streamTurn(claude, messages, signal);

// 인터넷에 배포한 주소에서만 나온다. 비밀번호가 맞으면 하던 요청을 이어서 보낸다.
const login = $<HTMLDialogElement>('#login');
const password = $<HTMLInputElement>('#password');
login.querySelector('form')!.addEventListener('submit', async (e) => {
  e.preventDefault();
  const problem = $('#login-problem');
  problem.textContent = '';
  const response = await fetch('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: password.value }),
  }).catch(() => null);
  if (response?.ok) {
    password.value = '';
    login.close();
    void converse();
    return;
  }
  problem.textContent = response?.status === 401 ? '비밀번호가 맞지 않습니다.'
    : response?.status === 429 ? '여러 번 틀렸습니다. 1분 뒤에 다시 시도해 주세요.'
    : '로그인하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  password.select();
});
login.querySelector<HTMLButtonElement>('button[type=button]')!.onclick = () => login.close();
login.addEventListener('close', () => {
  if (running || project.messages.at(-1)?.role !== 'user') return;
  addLog({ from: 'note', text: ERRORS.login });
  offerRetry();
});

async function applyFromAi(spec: ModelSpec, toolUseId: string) {
  const result = await engine.build(spec);
  viewer.show(result);
  project.title = spec.title;
  project.history = push(project.history, { spec, label: spec.title, toolUseId });
  refresh();
  void save();
  const round = (v: number) => +v.toFixed(2);
  const summary = {
    ok: true,
    overall: { min: result.bounds.min.map(round), max: result.bounds.max.map(round) },
    separate_bodies: result.bodies,
    parts: result.parts.map((p) => ({ name: p.name, size: p.size.map(round), volume_cm3: round(p.volume / 1000) })),
    image: 'top-left: perspective, top-right: front, bottom-left: right side, bottom-right: top',
  };
  return [
    { type: 'text' as const, text: JSON.stringify(summary) },
    { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: viewer.capture() } },
  ];
}

function addLog(entry: LogEntry) {
  project.log.push(entry);
  log.querySelector('.empty')?.remove();
  const el = logElement(entry);
  const status = log.querySelector('.status');
  if (status) status.before(el); else log.append(el);
  scrollToEnd();
}
function logElement(entry: LogEntry) {
  const el = document.createElement('p');
  el.className = entry.from;
  el.textContent = entry.text;
  return el;
}
const scrollToEnd = () => { log.scrollTop = log.scrollHeight; };

function drawLog() {
  log.replaceChildren(...project.log.map(logElement));
  if (!project.log.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = '<h1>무엇을 만들까요?</h1><p>만들고 싶은 물건을 말로 설명해 주세요. 크기를 알면 함께 적어 주세요.</p>';
    for (const text of EXAMPLES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.onclick = () => void say(text);
      empty.append(button);
    }
    log.append(empty);
  }
  scrollToEnd();
}

// ── 모델 ─────────────────────────────────────────────

/** 기록의 다른 시점으로 옮긴다. */
async function travel(step: -1 | 1) {
  if (running || busy) return;
  const next = goTo(project.history, project.history.index + step);
  const version = current(next);
  if (!version || next.index === project.history.index) return;
  await whileBusy(async () => {
    viewer.show(await engine.build(version.spec));
    project.history = next;
    void save();
  });
}
buttons.undo.onclick = () => void travel(-1);
buttons.redo.onclick = () => void travel(1);
buttons.reset.onclick = () => viewer.resetView();
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
  if (e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && e.target.type === 'number')) return;
  e.preventDefault();
  void travel(e.shiftKey ? 1 : -1);
});

async function whileBusy(work: () => Promise<void>) {
  busy = true;
  refresh();
  try {
    await work();
  } catch (error) {
    console.error(error);
    notify(error instanceof BuildError ? '모델을 만들지 못했습니다.' : '작업을 마치지 못했습니다.');
  } finally {
    busy = false;
    refresh();
  }
}

viewer.onSelect = (name) => {
  selected = name;
  picked.hidden = !name;
  picked.querySelector('span')!.textContent = name ?? '';
  input.placeholder = placeholder();
};
picked.querySelector('button')!.onclick = () => viewer.select(null);
const placeholder = () =>
  selected ? '선택한 부품을 어떻게 바꿀까요?' : current(project.history) ? '고칠 점을 말해 주세요' : '예: 지름 80mm 화분';

// 슬라이더: 움직이는 동안에는 최신 값만 이어서 그리고, 놓으면 기록한다.
let preview: { name: string; value: number } | null = null;
let previewing: Promise<BuildResult | null> | null = null;

function drawPreview(name: string, value: number): Promise<BuildResult | null> {
  preview = { name, value };
  return (previewing ??= (async () => {
    let result: BuildResult | null = null;
    while (preview) {
      const { name, value } = preview;
      preview = null;
      try {
        result = await engine.build(withParameter(current(project.history)!.spec, name, value));
        viewer.show(result);
      } catch {
        result = null;
      }
    }
    previewing = null;
    return result;
  })());
}

// 앞의 변경이 끝나기 전에 다음 변경이 와도 순서대로 모두 반영한다.
let commits: Promise<void> = Promise.resolve();
function commitParameter(name: string, value: number) {
  commits = commits.then(() => applyParameter(name, value)).catch(console.error);
}

async function applyParameter(name: string, value: number) {
  const version = current(project.history);
  const p = version?.spec.parameters.find((x) => x.name === name);
  if (!version || !p || running) return;
  if (value === p.value && !previewing) return;
  busy = true;
  lock();
  try {
    if (await drawPreview(name, value)) {
      if (value !== p.value) {
        project.history = push(project.history, { ...version, spec: withParameter(version.spec, name, value), label: p.label, tweaked: name });
        void save();
      }
    } else {
      notify(`${p.label} ${value}${p.unit}: 이 값으로는 모양이 만들어지지 않아 이전 값으로 되돌렸습니다.`);
      viewer.show(await engine.build(version.spec));
    }
  } finally {
    busy = false;
    refresh();
  }
}

let drawnFor = '';
function drawParameters() {
  const spec = current(project.history)?.spec;
  const list = spec?.parameters ?? [];
  // 값만 바뀌었으면 끌고 있는 슬라이더가 끊기지 않게 줄을 새로 만들지 않는다.
  const shape = JSON.stringify([project.id, list.map((p) => ({ ...p, value: 0 }))]);
  if (shape !== drawnFor) {
    params.replaceChildren(...list.map(parameterRow));
    drawnFor = shape;
  }
  for (const p of list) {
    for (const el of params.querySelectorAll<HTMLInputElement>(`[data-param="${p.name}"]`)) {
      if (!el.matches(':active')) el.value = String(p.value);
    }
  }
}

function parameterRow(p: Parameter) {
  const row = document.createElement('div');
  row.className = 'param';
  const label = document.createElement('label');
  const unit = document.createElement('span');
  const number = document.createElement('input');
  const range = document.createElement('input');
  number.type = 'number';
  range.type = 'range';
  number.id = `param-${p.name}`;
  label.htmlFor = number.id;
  label.textContent = p.label;
  unit.textContent = p.unit;
  range.setAttribute('aria-label', `${p.label} 조절`);
  for (const el of [number, range]) {
    el.dataset.param = p.name;
    el.min = String(p.min);
    el.max = String(p.max);
  }
  range.step = String(p.step);
  // 길이는 눈금 사이의 값도 직접 적을 수 있고, 개수는 정수만 받는다.
  const whole = p.unit !== 'mm' && [p.step, p.min].every(Number.isInteger);
  number.step = whole ? '1' : 'any';
  range.oninput = () => {
    number.value = range.value;
    void drawPreview(p.name, Number(range.value));
  };
  range.onchange = () => commitParameter(p.name, Number(range.value));
  number.onchange = () => {
    if (number.value === '') return refresh();
    const typed = Number(number.value);
    const inside = Math.max(p.min, Math.min(p.max, typed));
    const value = whole ? Math.round(inside) : inside;
    if (inside !== typed) notify(`${p.label}: ${p.min}~${p.max}${p.unit} 사이에서 정할 수 있습니다.`);
    number.value = range.value = String(value);
    commitParameter(p.name, value);
  };
  row.append(label, number, unit, range);
  return row;
}

// ── 내보내기 ─────────────────────────────────────────

function download(data: ArrayBuffer, extension: string, type: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.download = `${(project.title || '모델').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim()}.${extension}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
buttons.stl.onclick = () => void whileBusy(async () => {
  download(toStl((await engine.build(current(project.history)!.spec, { merged: true })).merged!), 'stl', 'model/stl');
});
buttons.glb.onclick = () => void whileBusy(async () => {
  download(await toGlb(await engine.build(current(project.history)!.spec)), 'glb', 'model/gltf-binary');
});

// ── 작업 목록과 저장 ──────────────────────────────────

let saveFailed = false;
async function save() {
  project.updatedAt = Date.now();
  try {
    await saveProject(project);
    saveFailed = false;
  } catch (error) {
    console.error(error);
    if (!saveFailed) notify('브라우저에 저장하지 못했습니다. 모델을 파일로 저장해 두세요.');
    saveFailed = true;
  }
  await drawProjects();
}

async function drawProjects() {
  const saved = await listProjects().catch(() => []);
  const all = saved.some((p) => p.id === project.id) ? saved : [project, ...saved];
  projectList.replaceChildren(...all.map((p) => new Option(p.title || '새 작업', p.id, false, p.id === project.id)));
}

async function open(next: Project) {
  project = next;
  viewer.select(null);
  viewer.show(null);
  drawLog();
  refresh();
  await drawProjects();
  const version = current(project.history);
  if (version) await whileBusy(async () => viewer.show(await engine.build(version.spec)));
}

projectList.onchange = async () => {
  const next = (await listProjects()).find((p) => p.id === projectList.value);
  if (next && !running && !busy) await open(next);
};
buttons.new.onclick = async () => {
  await open(newProject());
  input.focus();
};
buttons.delete.onclick = async () => {
  if (!confirm(`‘${project.title || '새 작업'}’ 작업을 삭제할까요? 삭제하면 되돌릴 수 없습니다.`)) return;
  await deleteProject(project.id).catch(console.error);
  await open((await listProjects().catch(() => []))[0] ?? newProject());
};

// ── 화면 상태 ────────────────────────────────────────

/** 지금 할 수 없는 조작을 막는다. */
function lock() {
  const blocked = !!running || busy;
  const has = !!current(project.history);
  buttons.undo.disabled = blocked || !canUndo(project.history);
  buttons.redo.disabled = blocked || !canRedo(project.history);
  buttons.reset.disabled = !has;
  buttons.stl.disabled = buttons.glb.disabled = blocked || !has;
  buttons.new.disabled = buttons.delete.disabled = blocked || !project.log.length;
  projectList.disabled = blocked;
  send.disabled = busy && !running;
  for (const el of params.querySelectorAll('input')) el.disabled = !!running;
}
function refresh() {
  drawParameters();
  lock();
  send.textContent = running ? '중단' : '보내기';
  input.placeholder = placeholder();
}

let noticeTimer: ReturnType<typeof setTimeout>;
function notify(text: string) {
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 6000);
}

await open((await listProjects().catch(() => []))[0] ?? newProject());
input.focus();
