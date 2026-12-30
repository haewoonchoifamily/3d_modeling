import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const ABOUT = 'Chat-driven 3D modeler in Korean. Describe an object in words and Claude builds it as a solid model beside the chat; adjust sizes with sliders, click a part to change it, undo, and save STL for 3D printing or GLB. Also: text to CAD, parametric modeling, 대화형 3D 모델링.';

// `--mode claude`는 claude.ai 페이지(아티팩트)용 빌드다. Claude 호출과 파일 저장 방법만 다르다.
export default defineConfig(({ mode }) => ({
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['manifold-3d'] },
  build: { target: 'es2023', chunkSizeWarningLimit: 1200, outDir: mode === 'claude' ? 'dist-claude' : 'dist' },
  ...(mode === 'claude' && {
    base: './',
    resolve: { alias: [{ find: /^\.\/host\.ts$/, replacement: fileURLToPath(new URL('src/host-claude.ts', import.meta.url)) }] },
    plugins: [{
      name: 'claude-page',
      transformIndexHtml: (html: string) => html
        .replace(/\s*<dialog id="login"[\s\S]*?<\/dialog>/, '')
        .replace('</title>', `</title>\n    <meta name="claude:search" content="${ABOUT}" />`)
        .replace('title="다른 3D 프로그램용 파일 (색 포함)"', 'title="다른 3D 프로그램용 파일 (색 포함). 압축(zip)을 풀어서 쓰세요."')
        .replace(/(<button id="glb"[\s\S]*?<\/button>)/, '$1\n            <claude-share></claude-share>'),
    }],
  }),
}));
