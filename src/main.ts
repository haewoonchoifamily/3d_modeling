import { withParameter, type ModelSpec, type Parameter } from '../shared/spec.ts';
import { runTurn, TurnError, userMessage, type Progress } from './agent.ts';
import { DrawingError, drawingBlocks, MAX_DRAWINGS, readDrawings, type Drawing } from './drawings.ts';
import { BuildError, Engine } from './engine/client.ts';
import type { BuildResult, MeshData } from './engine/kernel.ts';
import { toGlb, toStl } from './export.ts';
import { makeSheet, type Paper, type Sheet } from './drafting.ts';
import * as host from './host.ts';
import { canRedo, canUndo, current, emptyHistory, goTo, push } from './history.ts';
import { toDxf, toPdf, toSvg, type DrawText } from './sheet-files.ts';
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
  sheet: $<HTMLButtonElement>('#sheet'), stl: $<HTMLButtonElement>('#stl'), glb: $<HTMLButtonElement>('#glb'),
  new: $<HTMLButtonElement>('#new'), delete: $<HTMLButtonElement>('#delete'),
};

const EXAMPLES = ['손잡이가 달린 머그컵', '벽에 나사로 다는 헤드폰 걸이', '칸이 3개인 연필꽂이, 모서리는 둥글게', '지름 60mm, 이가 20개인 톱니바퀴'];

const ERRORS: Record<TurnError['code'], string> = {
  login: '로그인해야 대화할 수 있습니다.',
  setup: '아직 배포 설정이 끝나지 않았습니다. Cloudflare에 비밀값 ANTHROPIC_API_KEY와 로그인 설정을 등록해 주세요. 방법은 README에 있습니다.',
  billing: 'Claude API 사용 잔액이 부족합니다. Claude Console에서 충전한 뒤 다시 시도해 주세요.',
  rate_limit: '짧은 시간에 요청이 많았습니다. 잠시 후 다시 시도해 주세요.',
  overloaded: '지금 Claude에 요청이 몰려 있습니다. 잠시 후 다시 시도해 주세요.',
  too_long: '대화가 너무 길어졌습니다. 모델을 파일로 저장하고 새 작업을 시작해 주세요.',
  usage_limit: 'Claude 사용 한도에 도달했습니다. 한도가 풀린 뒤 다시 시도해 주세요.',
  daily_limit: '오늘 쓸 수 있는 횟수를 모두 썼습니다. 내일(한국 시각 자정 이후) 이어서 할 수 있습니다. 치수 조절과 저장은 지금도 됩니다.',
  denied: 'Claude 사용을 허용해야 대화할 수 있습니다. 페이지를 새로고침한 뒤 다시 보내고, 물어보면 허용을 눌러 주세요.',
  session: 'Claude 로그인이 끝났습니다. claude.ai에 다시 로그인해 주세요.',
  unavailable: '여기서는 Claude와 대화할 수 없습니다. claude.ai에 로그인한 뒤 이 페이지를 열어 주세요.',
  unknown: '요청을 처리하지 못했습니다.',
  refusal: 'Claude가 이 요청에는 답하지 않았습니다. 다르게 표현해 주세요.',
  max_tokens: '답이 너무 길어 중간에 끊겼습니다. 더 작은 단계로 나누어 말해 주세요.',
  max_steps: '여러 번 고쳐 봤지만 끝내지 못했습니다. 화면에는 마지막으로 성공한 모델이 있습니다. 더 단순하게 요청해 주세요.',
  ...host.errors,
};
const RETRYABLE = new Set<string>(['auth', 'setup', 'billing', 'rate_limit', 'overloaded', 'network', 'unknown', 'usage_limit', 'daily_limit', 'session']);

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
  if (running || busy || reading) return;
  const text = raw.trim() || (drawings.length ? '이 그림을 3D 모델로 만들어 주세요.' : '');
  if (!text) return;
  input.value = '';
  const attached = drawings;
  setDrawings([]);
  project.messages.push(userMessage(text, project.messages, current(project.history), selected, drawingBlocks(attached)));
  project.title ||= text.slice(0, 40);
  addLog({ from: 'user', text, ...(attached.length ? { thumbnails: attached.map((d) => d.thumbnail) } : {}) });
  await converse();
}

// ── 스케치와 도면 ─────────────────────────────────────

const attach = $<HTMLButtonElement>('#attach');
const files = $<HTMLInputElement>('#files');
const drawingList = $('#drawings');
let drawings: Drawing[] = [];
/** 파일을 그림으로 바꾸는 중 */
let reading = false;

function setDrawings(next: Drawing[]) {
  drawings = next;
  drawingList.hidden = !next.length;
  drawingList.replaceChildren(...next.map((d) => {
    const item = document.createElement('li');
    const image = new Image();
    image.src = d.thumbnail;
    image.alt = image.title = d.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `${d.name} 빼기`);
    remove.onclick = () => { setDrawings(drawings.filter((x) => x !== d)); input.focus(); };
    item.append(image, remove);
    return item;
  }));
  refresh();
}

async function addFiles(list: Iterable<File>) {
  if (reading) return;
  const target = project;
  reading = true;
  refresh();
  let problem = '';
  for (const file of list) {
    const room = MAX_DRAWINGS - drawings.length;
    if (room <= 0) {
      problem = `그림은 한 번에 ${MAX_DRAWINGS}장까지 붙일 수 있습니다.`;
      break;
    }
    try {
      const { drawings: added, skipped } = await readDrawings(file, room);
      if (project !== target) break;
      setDrawings([...drawings, ...added]);
      if (skipped) problem = `그림은 한 번에 ${MAX_DRAWINGS}장까지라 ${file.name}의 뒤쪽 ${skipped}쪽은 뺐습니다.`;
    } catch (error) {
      problem = error instanceof DrawingError ? error.message : `${file.name}: 읽지 못했습니다.`;
    }
  }
  reading = false;
  refresh();
  if (problem) notify(problem);
  input.focus();
}

attach.onclick = () => files.click();
files.onchange = () => {
  const chosen = [...files.files!];
  files.value = '';
  void addFiles(chosen);
};
addEventListener('paste', (e) => {
  const pasted = [...(e.clipboardData?.files ?? [])];
  if (!pasted.length) return;
  e.preventDefault();
  void addFiles(pasted);
});
const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  document.body.classList.add('dropping');
});
addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('dropping');
});
addEventListener('drop', (e) => {
  document.body.classList.remove('dropping');
  if (!hasFiles(e)) return;
  e.preventDefault();
  void addFiles(e.dataTransfer!.files);
});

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
    await runTurn(target.messages, { send: host.send, apply: applyFromAi, onProgress }, running.signal);
  } catch (error) {
    if (running.signal.aborted) {
      addLog({ from: 'note', text: '중단했습니다.' });
    } else {
      const code = error instanceof TurnError ? error.code : 'unknown';
      if (code === 'login') return void logIn();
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
  [...log.querySelectorAll('.note')].at(-1)?.append(retry);
}

/** 로그인하면 하던 요청을 이어서 보낸다. */
async function logIn() {
  if (await host.askLogin()) return converse();
  addLog({ from: 'note', text: ERRORS.login });
  offerRetry();
}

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
  const elements = logElements(entry);
  const status = log.querySelector('.status');
  if (status) status.before(...elements); else log.append(...elements);
  scrollToEnd();
}
function logElement(entry: LogEntry) {
  const el = document.createElement('p');
  el.className = entry.from;
  el.textContent = entry.text;
  return el;
}
function logElements(entry: LogEntry): HTMLElement[] {
  if (!entry.thumbnails?.length) return [logElement(entry)];
  const row = document.createElement('div');
  row.className = 'thumbnails';
  for (const src of entry.thumbnails) {
    const image = new Image();
    image.src = src;
    image.alt = '붙인 그림';
    row.append(image);
  }
  return [row, logElement(entry)];
}
const scrollToEnd = () => { log.scrollTop = log.scrollHeight; };

function drawLog() {
  log.replaceChildren(...project.log.flatMap(logElements));
  if (!project.log.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = '<h1>무엇을 만들까요?</h1><p>만들고 싶은 물건을 말로 설명해 주세요. 크기를 알면 함께 적어 주세요. 스케치나 도면이 있으면 그림이나 PDF로 붙여 주세요.</p>';
    for (const text of EXAMPLES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.onclick = () => void say(text);
      empty.append(button);
    }
    const fromDrawing = document.createElement('button');
    fromDrawing.type = 'button';
    fromDrawing.textContent = '스케치나 도면으로 만들기 (사진, 캡처, PDF)';
    fromDrawing.onclick = () => files.click();
    empty.append(fromDrawing);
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
  drawings.length ? '그림에 대해 덧붙일 말 (없으면 바로 보내기)' : selected ? '선택한 부품을 어떻게 바꿀까요?' : current(project.history) ? '고칠 점을 말해 주세요' : '예: 지름 80mm 화분';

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

const fileName = () => (project.title || '모델').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim();
buttons.stl.onclick = () => void whileBusy(async () => {
  const { merged } = await engine.build(current(project.history)!.spec, { merged: true });
  await host.saveFile(fileName(), 'stl', toStl(merged!));
});
buttons.glb.onclick = () => void whileBusy(async () => {
  await host.saveFile(fileName(), 'glb', await toGlb(await engine.build(current(project.history)!.spec)));
});

// ── 2D 도면 ──────────────────────────────────────────

const sheetDialog = $<HTMLDialogElement>('#sheet-dialog');
const paper = $<HTMLSelectElement>('#sheet-paper');
const hiddenLines = $<HTMLInputElement>('#sheet-hidden');
let sheetMesh: MeshData | null = null;
let sheet: Sheet | null = null;

function drawSheet() {
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  sheet = makeSheet(sheetMesh!, { title: project.title || '모델', date, paper: paper.value as Paper, hidden: hiddenLines.checked });
  $('#sheet-view').innerHTML = toSvg(sheet);
}
buttons.sheet.onclick = () => void whileBusy(async () => {
  sheetMesh = (await engine.build(current(project.history)!.spec, { merged: true })).merged!;
  drawSheet();
  sheetDialog.showModal();
});
paper.onchange = hiddenLines.onchange = drawSheet;
sheetDialog.querySelector('form')!.onsubmit = (e) => e.preventDefault();
$('#sheet-close').onclick = () => sheetDialog.close();
sheetDialog.addEventListener('close', () => { sheetMesh = sheet = null; });

/** 한글은 화면 글꼴로 그려 그림으로 넣는다. */
const drawText: DrawText = (text, size) => {
  const scale = 16; // 1mm에 16점, 약 400dpi
  const font = `${size * scale}px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.font = font;
  canvas.width = Math.ceil(context.measureText(text).width) + 2;
  canvas.height = Math.ceil(size * scale * 1.4);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  context.font = font;
  context.fillText(text, 0, size * scale * 1.05);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return {
    width: canvas.width, height: canvas.height, gray: Uint8Array.from({ length: data.length / 4 }, (_, i) => data[i * 4]!),
    mmWidth: canvas.width / scale, mmHeight: canvas.height / scale, mmBase: canvas.height / scale - size * 1.05,
  };
};
async function saveSheet(extension: 'pdf' | 'dxf') {
  if (!sheet) return;
  const data = extension === 'pdf' ? toPdf(sheet, drawText).buffer : new TextEncoder().encode(toDxf(sheet)).buffer;
  try {
    await host.saveFile(`${fileName()} 도면`, extension, data);
  } catch (error) {
    console.error(error);
    sheetDialog.close();
    notify('도면을 저장하지 못했습니다.');
  }
}
$('#sheet-pdf').onclick = () => void saveSheet('pdf');
$('#sheet-dxf').onclick = () => void saveSheet('dxf');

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
  setDrawings([]);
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
const confirmDelete = $<HTMLDialogElement>('#confirm-delete');
buttons.delete.onclick = () => {
  confirmDelete.querySelector('h2')!.textContent = `‘${project.title || '새 작업'}’ 작업을 삭제할까요?`;
  confirmDelete.returnValue = '';
  confirmDelete.showModal();
};
confirmDelete.querySelectorAll('button').forEach((b) => { b.onclick = () => confirmDelete.close(b.value); });
confirmDelete.addEventListener('close', async () => {
  if (confirmDelete.returnValue !== 'delete') return;
  await deleteProject(project.id).catch(console.error);
  await open((await listProjects().catch(() => []))[0] ?? newProject());
});

// ── 화면 상태 ────────────────────────────────────────

/** 지금 할 수 없는 조작을 막는다. */
function lock() {
  const blocked = !!running || busy;
  const has = !!current(project.history);
  buttons.undo.disabled = blocked || !canUndo(project.history);
  buttons.redo.disabled = blocked || !canRedo(project.history);
  buttons.reset.disabled = !has;
  buttons.sheet.disabled = buttons.stl.disabled = buttons.glb.disabled = blocked || !has;
  buttons.new.disabled = buttons.delete.disabled = blocked || !project.log.length;
  projectList.disabled = blocked;
  send.disabled = (busy || reading) && !running;
  attach.disabled = reading;
  for (const el of params.querySelectorAll('input')) el.disabled = !!running;
}
function refresh() {
  drawParameters();
  lock();
  send.textContent = running ? '중단' : '보내기';
  attach.textContent = reading ? '읽는 중' : '그림 붙이기';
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
host.keepDraft(input);
input.focus();

// Claude로 로그인하러 떠나기 전에 보낸 말을 이어서 보낸다.
const login = host.loginResult();
if (login === 'ok' && project.messages.at(-1)?.role === 'user') void converse();
if (login === 'failed') {
  addLog({ from: 'note', text: 'Claude 로그인을 마치지 못했습니다. 다시 시도해 주세요. 계속 안 되면 다른 방법으로 로그인하거나 이 주소의 주인에게 알려 주세요.' });
  offerRetry();
}
