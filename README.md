# 대화형 3D 모델러

만들고 싶은 물건을 말로 설명하면 3D 모델이 되고, 이어서 말하면 고쳐집니다. 단위는 mm이고, 3D 프린팅용 STL과 다른 3D 프로그램용 GLB로 저장할 수 있습니다.

## 실행

[Node.js](https://nodejs.org) 22.18 이상과 Claude API 키가 필요합니다. 키는 [Claude Console](https://platform.claude.com)에서 만들고, 사용한 만큼 요금이 듭니다.

```bash
npm install
```

프로그램 폴더에 `.env` 파일을 만들고 키를 넣습니다. (`ant auth login`으로 로그인했다면 건너뜁니다. [ant CLI 안내](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart))

```
ANTHROPIC_API_KEY=여기에-키
```

```bash
npm start
```

브라우저에서 http://localhost:5173 을 엽니다.

## 사용법

- **만들기:** "지름 80mm, 높이 90mm 화분. 바닥에 물구멍 3개"
- **고치기:** "더 낮게", "모서리를 둥글게"처럼 이어서 말합니다.
- **스케치·도면으로 만들기:** 사진, 화면 캡처, PDF를 **그림 붙이기**로 고르거나, 끌어다 놓거나, 붙여 넣습니다. 한 번에 4장까지입니다. 적힌 치수를 읽고, 없는 치수는 비율로 짐작해 무엇을 짐작했는지 알려 줍니다. DXF·DWG 같은 CAD 파일은 PDF로 저장해서 붙이세요.
- **가리키기:** 3D 화면에서 부품을 클릭한 뒤 "이걸 빨갛게"라고 말합니다.
- **치수 조절:** 화면 아래 슬라이더나 숫자 칸을 씁니다. API를 쓰지 않아 요금이 들지 않습니다.
- **2D 도면 만들기:** 3D 화면 위의 **2D 도면**을 누르면 정면도·평면도·우측면도(삼각법)와 입체도에 치수를 적어 보여 줍니다. PDF(인쇄용)나 DXF(CAD용, 실제 크기)로 저장합니다. 치수는 모델에서 바로 계산하므로 API를 쓰지 않습니다. 공차, 표면 거칠기, 단면도는 넣지 않습니다.
- **되돌리기:** 버튼이나 Ctrl+Z(다시하기는 Ctrl+Shift+Z).

작업은 이 브라우저에만 저장됩니다. 글자 새기기, 파일 불러오기, 사람·동물 같은 사실적인 형태는 지원하지 않습니다.

## 설정 (환경 변수)

| 이름 | 기본값 | 설명 |
|---|---|---|
| `PORT` | `5173` | 서버 포트 |
| `MODELER_MODEL` | `claude-opus-5-6` | 사용할 Claude 모델 |

## claude.ai 페이지로 쓰기

API 키 없이, 페이지를 여는 사람의 Claude 계정(Pro 등) 사용 한도로 대화하는 버전입니다. `npm run build:claude`로 만든 `dist-claude/`의 파일을 claude.ai 아티팩트로 올립니다. 아티팩트에는 `sample`(이미지 포함), `downloads`, `ui` 기능을 선언해야 합니다.

- 처음 말을 보낼 때 Claude 사용을 허용할지 묻습니다.
- claude.ai가 `.glb`와 `.dxf`를 바로 저장하지 못해 이 둘은 zip에 담아 저장합니다.
- 이 버전만의 코드는 `src/host-claude.ts`(연결·저장)와 `src/sample.ts`(대화를 글로 바꿔 주고받기)입니다.

## Cloudflare에 배포

인터넷 주소가 생기므로 비밀번호를 아는 사람만 대화할 수 있게 되어 있습니다. 비밀값 두 개를 등록하기 전에는 대화가 열리지 않습니다.

1. Cloudflare 대시보드의 **Workers & Pages → Create application → GitHub**에서 이 저장소를 고릅니다.
2. 이름은 `chat-3d-modeler`, Build command는 `npm run build`, Deploy command는 `npx wrangler deploy`로 두고, 배포할 브랜치가 `main`인지 확인합니다.
3. 배포가 끝나면 **Settings → Variables and Secrets**에서 Secret 두 개를 추가합니다.
   - `ANTHROPIC_API_KEY`: Claude API 키
   - `ACCESS_PASSWORD`: 접속 비밀번호(12자 이상, 다른 곳에서 쓰지 않는 것)

터미널에서 하려면 `npx wrangler login`, `npm run deploy`를 실행한 뒤 `npx wrangler secret put 이름`으로 비밀값을 넣습니다. 비밀번호나 API 키를 바꾸면 모든 기기에서 다시 로그인해야 합니다. 작업은 서버가 아니라 각 브라우저에 저장됩니다.

## 구조

| 위치 | 역할 |
|---|---|
| `server/` | 로컬 서버와 Claude 호출(`turn.ts`). 프롬프트와 도구 정의는 `prompt.ts` |
| `worker/` | Cloudflare용 서버. 비밀번호 로그인을 더한 것 |
| `src/agent.ts` | 대화 루프: 모델 코드를 받아 실행하고, 결과와 그림을 돌려주어 스스로 고치게 함 |
| `src/drawings.ts` | 스케치·도면 파일(그림, PDF)을 Claude에 보낼 그림으로 바꿈 |
| `src/projection.ts`, `src/drafting.ts`, `src/sheet-files.ts` | 모델을 2D 도면으로: 선 뽑기와 가려진 선 판단, 배치와 치수, SVG·PDF·DXF 저장 |
| `src/engine/` | AI가 쓴 코드를 격리된 Worker에서 실행하는 형상 엔진(Manifold) |
| `src/viewer.ts`, `src/main.ts` | 3D 화면과 UI |

개발할 때는 `npm run dev`, 검사는 `npm test`와 `npm run typecheck`를 씁니다. 모델링 함수를 바꾸면 `src/engine/kernel.ts`와 `server/prompt.ts`를 함께 고쳐야 합니다.
