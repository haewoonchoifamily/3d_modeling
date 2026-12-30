# 대화형 3D 모델러 구현 계획

**Spec:** docs/superpowers/specs/2026-12-29-chat-3d-modeler-design.md
**Stack:** TypeScript, Node ≥22.18(내장 타입 제거), Vite, three, manifold-3d, @anthropic-ai/sdk, vitest

- [x] 1. `shared/spec.ts`: `ModelSpec`, `validateSpec(input): {spec}|{error}`
- [x] 2. `src/engine/kernel.ts`: `createKernel()`, `runModel(kernel, spec, {merged})` → 부품 메시와 통계
- [x] 3. `src/engine/worker.ts`, `client.ts`: 전역 차단, 20초 제한, 재시작
- [x] 4. `src/history.ts`: 버전 기록, 되돌리기/다시하기, 연속 슬라이더 조작 병합
- [x] 5. `src/agent.ts`: 도구 루프(최대 8회), 중단·거절·잘림 처리
- [x] 6. `src/export.ts`: 바이너리 STL(합친 입체, mm), GLB(m, Y-up, 색)
- [x] 7. `server/`: 로컬 전용 HTTP, `/api/turn` 스트림, 정적 파일, CSP
- [x] 8. UI: 화면, 부품 선택, 슬라이더, 저장, 모바일 배치
- [x] 9. 가짜 API로 브라우저 전체 흐름 확인, README

## 특히 확인할 실패 상황
1. 무한 루프 코드 → 시간 제한 후 이전 모델 유지
2. 작업 도중 중단·네트워크 끊김 → 대화 기록이 깨지지 않고 이어짐
3. 되돌린 뒤 대화 → AI가 되돌린 모델을 기준으로 수정
4. 슬라이더가 불가능한 형상을 만들 때 → 이전 값으로 복귀하고 안내
5. 잘린 도구 입력 → 실행하지 않고 오류로 돌려줌
