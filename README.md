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

- 내 claude.ai 계정에서 쓰는 용도입니다. 링크를 공개해도 조직 밖의 사람에게는 대화 기능이 열리지 않습니다. 여러 사람에게 공개하려면 아래 Cloudflare 배포를 쓰세요.
- 처음 말을 보낼 때 Claude 사용을 허용할지 묻습니다.
- claude.ai가 `.glb`와 `.dxf`를 바로 저장하지 못해 이 둘은 zip에 담아 저장합니다.
- 이 버전만의 코드는 `src/host-claude.ts`(연결·저장)와 `src/sample.ts`(대화를 글로 바꿔 주고받기)입니다.

## Cloudflare에 배포

인터넷 주소가 생기므로 로그인한 사람만 대화할 수 있습니다. 로그인은 비밀번호와 Claude 계정 두 가지이고, 하나만 켜도 되고 둘 다 켜도 됩니다. **어느 쪽이든 Claude API 요금은 `ANTHROPIC_API_KEY`의 주인이 냅니다.** 로그인 설정을 마치기 전에는 대화가 열리지 않습니다.

1. Cloudflare 대시보드의 **Workers & Pages → Create application → GitHub**에서 이 저장소를 고릅니다.
2. 이름은 `chat-3d-modeler`, Build command는 `npm run build`, Deploy command는 `npx wrangler deploy`로 두고, 배포할 브랜치가 `main`인지 확인합니다.
3. 배포가 끝나면 **Settings → Variables and Secrets**에서 아래 값을 추가합니다. 종류는 모두 **Secret**으로 고르고, 이름은 대문자 그대로 적습니다. (Text로 넣으면 다음 배포 때 지워집니다.)

| 이름 | 언제 필요한가 | 값 |
|---|---|---|
| `ANTHROPIC_API_KEY` | 항상 | Claude API 키 |
| `ACCESS_PASSWORD` | 비밀번호 로그인 | 아는 사람에게만 알려 줄 비밀번호(12자 이상, 다른 곳에서 쓰지 않는 것) |
| `CLAUDE_CLIENT_ID`, `CLAUDE_CLIENT_SECRET` | Claude 로그인 | 아래에서 만든 앱의 값 |
| `CONTACT` | Claude 로그인 | 개인정보 처리방침에 공개할 문의처(이메일 주소 등) |
| `DAILY_PER_PERSON` | 선택 | Claude로 로그인한 한 사람이 하루에 Claude를 부를 수 있는 횟수. 기본 40 |
| `DAILY_TOTAL` | 선택 | Claude로 로그인한 모든 사람을 합한 하루 횟수. 기본 200 |

말 한 번에 Claude를 보통 두 번 이상 부릅니다. 비밀번호로 들어온 사람은 횟수를 세지 않습니다. 횟수 한도만으로는 요금의 상한이 정해지지 않으므로, 공개하기 전에 [Claude Console](https://platform.claude.com)에서 월 지출 한도도 꼭 정해 두세요.

터미널에서 하려면 `npx wrangler login`, `npm run deploy`를 실행한 뒤 `npx wrangler secret put 이름`으로 값을 넣습니다. 비밀번호나 키를 바꾸면 모든 기기에서 다시 로그인해야 합니다. 작업은 서버가 아니라 각 브라우저에 저장됩니다.

### Claude 로그인 켜기

[Sign in with Claude](https://platform.claude.com/docs/en/manage-claude/oauth-apps/sign-in-with-claude)(베타)를 씁니다. 누구인지 확인할 뿐, 로그인한 사람의 Pro·Max 사용량을 쓰지는 못합니다.

1. Claude Console의 [OAuth apps](https://platform.claude.com/customers/oauth-apps)에서 **Create**를 누릅니다. 조직의 Admin이어야 합니다.
2. **What the app can do**는 **Sign in with Claude for individuals**만, **Authentication mode**는 confidential client를 고르고, **Redirect URI**에 `https://내-주소/auth/claude/callback`을 적습니다. 약관에 동의한 뒤 **Continue → Skip for now**를 누릅니다.
3. 앱 화면의 client ID를 `CLAUDE_CLIENT_ID`에, **Client authentication → Create client secret**에서 만든 값을 `CLAUDE_CLIENT_SECRET`에 넣습니다. 이 값은 한 번만 보입니다.
4. 새 앱은 시험 상태라 **Settings → Test users**에 적은 10명까지만 로그인할 수 있습니다.
5. 누구나 로그인하게 하려면 **Submit for review**로 Anthropic의 심사를 받습니다. 앱의 홈페이지가 **직접 가진 도메인**에 있어야 하며, `workers.dev` 주소로는 안 됩니다. Cloudflare의 **Settings → Domains & Routes**에서 도메인을 연결하고, 그 주소의 Redirect URI도 등록하세요.

로그인 창은 `/privacy`의 이용 안내와 개인정보 처리방침으로 연결됩니다. 공개하기 전에 `worker/privacy.ts`의 내용이 실제 운영과 맞는지 확인하세요. 회사 계정 중에는 Claude 로그인을 쓸 수 없는 경우가 있으므로 비밀번호 로그인도 함께 켜 두는 편이 좋습니다.

## 구조

| 위치 | 역할 |
|---|---|
| `server/` | 로컬 서버와 Claude 호출(`turn.ts`). 프롬프트와 도구 정의는 `prompt.ts` |
| `worker/` | Cloudflare용 서버. 비밀번호 로그인(`access.ts`), Claude 로그인(`claude-login.ts`), 하루 횟수(`usage.ts`)를 더한 것 |
| `src/agent.ts` | 대화 루프: 모델 코드를 받아 실행하고, 결과와 그림을 돌려주어 스스로 고치게 함 |
| `src/drawings.ts` | 스케치·도면 파일(그림, PDF)을 Claude에 보낼 그림으로 바꿈 |
| `src/projection.ts`, `src/drafting.ts`, `src/sheet-files.ts` | 모델을 2D 도면으로: 선 뽑기와 가려진 선 판단, 배치와 치수, SVG·PDF·DXF 저장 |
| `src/engine/` | AI가 쓴 코드를 격리된 Worker에서 실행하는 형상 엔진(Manifold) |
| `src/viewer.ts`, `src/main.ts` | 3D 화면과 UI |

개발할 때는 `npm run dev`, 검사는 `npm test`와 `npm run typecheck`를 씁니다. 모델링 함수를 바꾸면 `src/engine/kernel.ts`와 `server/prompt.ts`를 함께 고쳐야 합니다.
