/** 모델 하나를 완전히 기술하는 값. AI의 update_model 도구 입력과 같은 모양이다. */
export interface Parameter {
  name: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
}

export interface ModelSpec {
  title: string;
  parameters: Parameter[];
  code: string;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_CODE = 60_000;

/**
 * 모델이 보낸 도구 입력은 잘리거나 틀릴 수 있으므로 실행 전에 반드시 검사한다.
 * 오류 문구는 AI가 읽고 고칠 수 있게 영어로 쓴다.
 */
export function validateSpec(input: unknown): { spec: ModelSpec } | { error: string } {
  if (!isRecord(input)) return { error: 'Input must be an object.' };
  const { title, parameters, code } = input;
  if (typeof title !== 'string' || !title.trim()) return { error: '`title` must be a non-empty string.' };
  if (typeof code !== 'string' || !code.trim()) return { error: '`code` must be a non-empty string.' };
  if (code.length > MAX_CODE) return { error: `\`code\` is longer than ${MAX_CODE} characters.` };
  if (!Array.isArray(parameters)) return { error: '`parameters` must be an array.' };

  const seen = new Set<string>();
  const clean: Parameter[] = [];
  for (const raw of parameters) {
    if (!isRecord(raw)) return { error: 'Each parameter must be an object.' };
    const { name, label, value, min, max, step, unit } = raw;
    if (typeof name !== 'string' || !IDENTIFIER.test(name) || name === '__proto__') {
      return { error: `Parameter name ${JSON.stringify(name)} is not a valid identifier.` };
    }
    if (seen.has(name)) return { error: `Parameter "${name}" is defined twice.` };
    seen.add(name);
    if (typeof label !== 'string') return { error: `Parameter "${name}": \`label\` must be a string.` };
    if (!isNumber(value) || !isNumber(min) || !isNumber(max) || !isNumber(step)) {
      return { error: `Parameter "${name}": value, min, max and step must be finite numbers.` };
    }
    if (min >= max) return { error: `Parameter "${name}": min must be less than max.` };
    if (value < min || value > max) return { error: `Parameter "${name}": value ${value} is outside ${min}..${max}.` };
    if (step <= 0) return { error: `Parameter "${name}": step must be positive.` };
    clean.push({ name, label: label || name, value, min, max, step, unit: typeof unit === 'string' ? unit : '' });
  }
  return { spec: { title: title.trim(), parameters: clean, code } };
}

export function parameterValues(spec: ModelSpec): Record<string, number> {
  return Object.fromEntries(spec.parameters.map((p) => [p.name, p.value]));
}

export function withParameter(spec: ModelSpec, name: string, value: number): ModelSpec {
  return { ...spec, parameters: spec.parameters.map((p) => (p.name === name ? { ...p, value } : p)) };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
