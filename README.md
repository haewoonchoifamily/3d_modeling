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
- **가리키기:** 3D 화면에서 부품을 클릭한 뒤 "이걸 빨갛게"라고 말합니다.
- **치수 조절:** 화면 아래 슬라이더나 숫자 칸을 씁니다. API를 쓰지 않아 요금이 들지 않습니다.
- **되돌리기:** 버튼이나 Ctrl+Z(다시하기는 Ctrl+Shift+Z).

작업은 이 브라우저에만 저장됩니다. 글자 새기기, 파일 불러오기, 사람·동물 같은 사실적인 형태는 지원하지 않습니다.

## 설정 (환경 변수)

| 이름 | 기본값 | 설명 |
|---|---|---|
| `PORT` | `5173` | 서버 포트 |
| `MODELER_MODEL` | `claude-opus-5-6` | 사용할 Claude 모델 |

## 구조

| 위치 | 역할 |
|---|---|
| `server/` | 키를 보관하고 Claude API를 호출하는 로컬 서버. 프롬프트와 도구 정의는 `prompt.ts` |
| `src/agent.ts` | 대화 루프: 모델 코드를 받아 실행하고, 결과와 그림을 돌려주어 스스로 고치게 함 |
| `src/engine/` | AI가 쓴 코드를 격리된 Worker에서 실행하는 형상 엔진(Manifold) |
| `src/viewer.ts`, `src/main.ts` | 3D 화면과 UI |

개발할 때는 `npm run dev`, 검사는 `npm test`와 `npm run typecheck`를 씁니다. 모델링 함수를 바꾸면 `src/engine/kernel.ts`와 `server/prompt.ts`를 함께 고쳐야 합니다.
