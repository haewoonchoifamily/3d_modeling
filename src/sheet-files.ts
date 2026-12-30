import { zlibSync } from 'three/addons/libs/fflate.module.js';
import type { Item, Sheet, Stroke } from './drafting.ts';

/** 선 굵기와 끊는 모양 (mm) */
const STROKES: Record<Stroke, { width: number; dash?: number[]; color: number }> = {
  outline: { width: 0.4, color: 7 },
  frame: { width: 0.5, color: 7 },
  hidden: { width: 0.2, dash: [2, 1], color: 8 },
  center: { width: 0.13, dash: [6, 1, 1, 1], color: 1 },
  thin: { width: 0.13, color: 3 },
};
const ARROW = 2.5;
const f = (v: number) => String(+v.toFixed(3));

function arrowPoints({ x, y, angle }: Extract<Item, { type: 'arrow' }>): [number, number][] {
  const back = (side: number): [number, number] => [
    x - ARROW * Math.cos(angle) - side * 0.45 * Math.sin(angle), y - ARROW * Math.sin(angle) + side * 0.45 * Math.cos(angle),
  ];
  return [[x, y], back(1), back(-1)];
}
const byStroke = (sheet: Sheet) => (Object.keys(STROKES) as Stroke[]).map((stroke) => ({
  stroke, items: sheet.items.filter((i): i is Extract<Item, { stroke: Stroke }> => 'stroke' in i && i.stroke === stroke),
}));

export function toSvg(sheet: Sheet): string {
  const y = (v: number) => sheet.height - v;
  const strokes = byStroke(sheet).map(({ stroke, items }) => {
    const { width, dash } = STROKES[stroke];
    const path = items.map((i) => (i.type === 'line'
      ? `M${f(i.x1)} ${f(y(i.y1))}L${f(i.x2)} ${f(y(i.y2))}`
      : i.type === 'path' ? `M${i.points.map((p) => `${f(p[0])} ${f(y(p[1]))}`).join('L')}`
      : `M${f(i.x - i.r)} ${f(y(i.y))}a${f(i.r)} ${f(i.r)} 0 1 0 ${f(2 * i.r)} 0a${f(i.r)} ${f(i.r)} 0 1 0 ${f(-2 * i.r)} 0`)).join('');
    return `<path d="${path}" fill="none" stroke="#000" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="${dash ? 'butt' : 'round'}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  });
  const rest = sheet.items.map((i) => {
    if (i.type === 'arrow') return `<path d="M${arrowPoints(i).map((p) => `${f(p[0])} ${f(y(p[1]))}`).join('L')}Z"/>`;
    if (i.type !== 'text') return '';
    const text = i.text.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
    return `<text x="${f(i.x)}" y="${f(y(i.y))}" font-size="${i.size}"${i.middle ? ' text-anchor="middle"' : ''}${i.vertical ? ` transform="rotate(-90 ${f(i.x)} ${f(y(i.y))})"` : ''}>${text}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sheet.width} ${sheet.height}" font-family="Arial, 'Malgun Gothic', sans-serif"><rect width="100%" height="100%" fill="#fff"/>${strokes.join('')}${rest.join('')}</svg>`;
}

/** 글자를 그린 흑백 그림. 한글 글꼴을 파일에 넣지 않아도 어디서나 같게 보이게 한다. */
export type DrawText = (text: string, size: number) => { width: number; height: number; gray: Uint8Array; /** 종이 위 크기(mm)와 글자 밑줄까지의 높이 */ mmWidth: number; mmHeight: number; mmBase: number };

/** Helvetica의 글자 폭 (1/1000) */
const helvetica = (text: string) => [...text].reduce((sum, c) => sum
  + (/[.,: ']/.test(c) ? 278 : /[-()]/.test(c) ? 333 : /[A-ZØ]/.test(c) ? 700 : 556), 0) / 1000;

export function toPdf(sheet: Sheet, drawText: DrawText): Uint8Array<ArrayBuffer> {
  const out: string[] = [`${f(72 / 25.4)} 0 0 ${f(72 / 25.4)} 0 0 cm 1 j`];
  for (const { stroke, items } of byStroke(sheet)) {
    const { width, dash } = STROKES[stroke];
    out.push(`${width} w [${dash?.join(' ') ?? ''}] 0 d ${dash ? 0 : 1} J`);
    for (const i of items) {
      if (i.type === 'line') out.push(`${f(i.x1)} ${f(i.y1)} m ${f(i.x2)} ${f(i.y2)} l S`);
      else if (i.type === 'path') out.push(`${i.points.map((p, n) => `${f(p[0])} ${f(p[1])} ${n ? 'l' : 'm'}`).join(' ')} S`);
      else {
        const [k, { x, y, r }] = [i.r * 0.5523, i];
        out.push(`${f(x + r)} ${f(y)} m ${f(x + r)} ${f(y + k)} ${f(x + k)} ${f(y + r)} ${f(x)} ${f(y + r)} c ${f(x - k)} ${f(y + r)} ${f(x - r)} ${f(y + k)} ${f(x - r)} ${f(y)} c ${f(x - r)} ${f(y - k)} ${f(x - k)} ${f(y - r)} ${f(x)} ${f(y - r)} c ${f(x + k)} ${f(y - r)} ${f(x + r)} ${f(y - k)} ${f(x + r)} ${f(y)} c S`);
      }
    }
  }
  const images: { width: number; height: number; gray: Uint8Array }[] = [];
  for (const i of sheet.items) {
    if (i.type === 'arrow') out.push(`${arrowPoints(i).map((p, n) => `${f(p[0])} ${f(p[1])} ${n ? 'l' : 'm'}`).join(' ')} f`);
    if (i.type !== 'text') continue;
    if (/^[\x20-\x7eØ]*$/.test(i.text)) {
      const shift = i.middle ? (helvetica(i.text) * i.size) / 2 : 0;
      const text = i.text.replace(/[\\()]/g, '\\$&').replace(/Ø/g, '\\330');
      out.push(`BT /F1 ${i.size} Tf ${i.vertical ? `0 1 -1 0 ${f(i.x)} ${f(i.y - shift)}` : `1 0 0 1 ${f(i.x - shift)} ${f(i.y)}`} Tm (${text}) Tj ET`);
    } else {
      const image = drawText(i.text, i.size);
      out.push(`q ${f(image.mmWidth)} 0 0 ${f(image.mmHeight)} ${f(i.x)} ${f(i.y - image.mmBase)} cm /I${images.length} Do Q`);
      images.push(image);
    }
  }

  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const write = (data: string | Uint8Array) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (head: string, stream?: Uint8Array) => {
    offsets.push(length);
    write(`${offsets.length} 0 obj\n`);
    if (!stream) return write(`${head}\nendobj\n`);
    const packed = zlibSync(stream);
    write(`<< ${head} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`);
    write(packed);
    write('\nendstream\nendobj\n');
  };
  write('%PDF-1.4\n');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  const xobjects = images.map((_, i) => `/I${i} ${i + 6} 0 R`).join(' ');
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f((sheet.width * 72) / 25.4)} ${f((sheet.height * 72) / 25.4)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << ${xobjects} >> >> >>`);
  object('', encoder.encode(out.join('\n')));
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  for (const i of images) object(`/Type /XObject /Subtype /Image /Width ${i.width} /Height ${i.height} /ColorSpace /DeviceGray /BitsPerComponent 8`, i.gray);
  const start = length;
  write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  write(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  const pdf = new Uint8Array(length);
  let at = 0;
  for (const p of parts) { pdf.set(p, at); at += p.length; }
  return pdf;
}

/** CAD용 DXF(R12). 캐드에서 재면 실제 치수가 나오도록 도면 전체를 실물 크기로 되돌린다. */
export function toDxf(sheet: Sheet): string {
  const k = 1 / sheet.scale;
  const v = (n: number) => f(n * k);
  const out: (string | number)[] = [];
  const put = (...pairs: (string | number)[]) => out.push(...pairs);
  put(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$LTSCALE', 40, 1, 0, 'ENDSEC');
  put(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LTYPE', 70, 3);
  put(0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid', 72, 65, 73, 0, 40, 0);
  for (const stroke of ['hidden', 'center'] as const) {
    const dash = STROKES[stroke].dash!;
    put(0, 'LTYPE', 2, stroke.toUpperCase(), 70, 0, 3, stroke, 72, 65, 73, dash.length, 40, v(dash.reduce((s, d) => s + d)));
    dash.forEach((d, i) => put(49, v(i % 2 ? -d : d)));
  }
  put(0, 'ENDTAB', 0, 'TABLE', 2, 'LAYER', 70, 6);
  for (const [stroke, { dash, color }] of Object.entries(STROKES)) {
    put(0, 'LAYER', 2, stroke.toUpperCase(), 70, 0, 62, color, 6, dash ? stroke.toUpperCase() : 'CONTINUOUS');
  }
  put(0, 'LAYER', 2, 'TEXT', 70, 0, 62, 7, 6, 'CONTINUOUS', 0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  for (const i of sheet.items) {
    if (i.type === 'line') put(0, 'LINE', 8, i.stroke.toUpperCase(), 10, v(i.x1), 20, v(i.y1), 11, v(i.x2), 21, v(i.y2));
    else if (i.type === 'path') {
      const layer = i.stroke.toUpperCase();
      if (i.points.length === 2) {
        const [[x1, y1], [x2, y2]] = i.points as [[number, number], [number, number]];
        put(0, 'LINE', 8, layer, 10, v(x1), 20, v(y1), 11, v(x2), 21, v(y2));
        continue;
      }
      put(0, 'POLYLINE', 8, layer, 66, 1, 70, 128, 10, 0, 20, 0, 30, 0); // 128: 점선 무늬를 꼭짓점마다 새로 시작하지 않는다
      for (const [x, y] of i.points) put(0, 'VERTEX', 8, layer, 10, v(x), 20, v(y));
      put(0, 'SEQEND', 8, layer);
    } else if (i.type === 'circle') put(0, 'CIRCLE', 8, i.stroke.toUpperCase(), 10, v(i.x), 20, v(i.y), 40, v(i.r));
    else if (i.type === 'arrow') {
      const [p, q, r] = arrowPoints(i) as [[number, number], [number, number], [number, number]];
      put(0, 'SOLID', 8, 'THIN', 10, v(p[0]), 20, v(p[1]), 11, v(q[0]), 21, v(q[1]), 12, v(r[0]), 22, v(r[1]), 13, v(r[0]), 23, v(r[1]));
    } else {
      const text = i.text.replace(/Ø/g, '%%c').replace(/[^\x20-\x7e]/g, (c) => `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
      put(0, 'TEXT', 8, 'TEXT', 10, v(i.x), 20, v(i.y), 40, v(i.size), 1, text);
      if (i.vertical) put(50, 90);
      if (i.middle) put(72, 1, 11, v(i.x), 21, v(i.y));
    }
  }
  put(0, 'ENDSEC', 0, 'EOF');
  return `${out.join('\n')}\n`;
}
