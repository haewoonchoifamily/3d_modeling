import type { Message } from '../shared/protocol.ts';

/** 사용자가 붙인 스케치·도면. 원본이 무엇이든 JPEG로 바꿔 둔다. */
export interface Drawing { name: string; data: string; thumbnail: string }

export const MAX_DRAWINGS = 4;
/** 그림이 많은 대화에서 Claude API가 받는 가장 긴 변 */
const MAX_EDGE = 2000;
const THUMBNAIL_EDGE = 320;

export class DrawingError extends Error {}

/** 파일을 그림으로 바꾼다. PDF는 쪽마다 한 장이 되고, room장까지만 읽는다. */
export async function readDrawings(file: File, room: number): Promise<{ drawings: Drawing[]; skipped: number }> {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return readPdf(file, room);
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    // 크기가 적혀 있지 않은 SVG는 0으로 나온다.
    return { drawings: [toDrawing(file.name, image, image.naturalWidth || 1000, image.naturalHeight || 1000, /svg/.test(file.type))], skipped: 0 };
  } catch {
    throw new DrawingError(`${file.name}: 읽을 수 없는 파일입니다. PNG, JPG, PDF로 바꾸거나 화면을 캡처해 붙여 넣어 주세요.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * PDF 해석기가 필요할 때 찾는 파일: 스캔한 PDF의 압축(JBIG2, CCITT, JPEG 2000)과,
 * 글꼴이 들어 있지 않은 한글 PDF의 글자표. 없으면 그림이나 치수가 말없이 빠진다.
 */
const PDF_FILES: Record<string, () => Promise<string>> = {
  ...import.meta.glob<string>('/node_modules/pdfjs-dist/wasm/{openjpeg,jbig2,qcms_bg}.wasm', { query: '?url', import: 'default' }),
  ...import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/{KSC,UniKS,Adobe-Korea1}*.bcmap', { query: '?url&inline', import: 'default' }),
};
class PdfFiles {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const load = Object.entries(PDF_FILES).find(([path]) => path.endsWith(`/${filename}`))?.[1];
    if (!load) throw new Error(`${filename} is not included`);
    const url = await load();
    const inline = /^data:[^,]*;base64,(.*)$/.exec(url);
    if (inline) return Uint8Array.from(atob(inline[1]!), (c) => c.charCodeAt(0));
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  }
}

async function readPdf(file: File, room: number) {
  try {
    const [pdf, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
    pdf.GlobalWorkerOptions.workerSrc = worker.default;
    const task = pdf.getDocument({ data: new Uint8Array(await file.arrayBuffer()), BinaryDataFactory: PdfFiles, useWorkerFetch: false });
    try {
      const doc = await task.promise;
      const count = Math.min(doc.numPages, room);
      const drawings: Drawing[] = [];
      for (let i = 1; i <= count; i++) {
        const page = await doc.getPage(i);
        const { width, height } = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: MAX_EDGE / Math.max(width, height) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        await page.render({ canvas, viewport }).promise;
        drawings.push(toDrawing(doc.numPages > 1 ? `${file.name} ${i}쪽` : file.name, canvas, canvas.width, canvas.height));
      }
      return { drawings, skipped: doc.numPages - count };
    } finally {
      await task.destroy();
    }
  } catch (error) {
    if ((error as Error).name === 'PasswordException') throw new DrawingError(`${file.name}: 암호가 걸린 PDF는 읽을 수 없습니다.`);
    console.error(error);
    throw new DrawingError(`${file.name}: PDF를 읽지 못했습니다. 화면을 캡처해 붙여 넣어 주세요.`);
  }
}

function toDrawing(name: string, source: CanvasImageSource, width: number, height: number, vector = false): Drawing {
  const jpeg = (edge: number, quality: number, enlarge = false) => {
    const scale = enlarge ? edge / Math.max(width, height) : Math.min(1, edge / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d')!;
    // 배경이 투명한 그림의 검은 선이 검은 바탕에 묻히지 않게 한다.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  };
  const full = jpeg(MAX_EDGE, 0.88, vector);
  return { name, data: full.slice(full.indexOf(',') + 1), thumbnail: jpeg(THUMBNAIL_EDGE, 0.75) };
}

export type ImageBlock = Extract<Exclude<Message['content'], string | undefined>[number], { type: 'image' }>;

export const drawingBlocks = (drawings: Drawing[]): ImageBlock[] => drawings.map((d) => ({
  type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d.data },
}));
