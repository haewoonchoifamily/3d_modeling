const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Claude 로그인을 켜면 로그인 전에 보여 주어야 하는 안내 (Linked Identity Terms 2조) */
export const privacyPage = (contact: string, perPerson: number) => `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>이용 안내와 개인정보 처리방침</title>
<style>
body { font: 16px/1.7 system-ui, "Malgun Gothic", "Apple SD Gothic Neo", sans-serif; color: #1c2a26; background: #fff; max-width: 640px; margin: 0 auto; padding: 32px 20px 64px; word-break: keep-all; overflow-wrap: anywhere; }
h1 { font-size: 24px; line-height: 1.35; } h2 { font-size: 18px; margin: 32px 0 4px; } a { color: #1c6b58; }
</style>
</head>
<body>
<h1>이용 안내와 개인정보 처리방침</h1>
<h2>이용 안내</h2>
<ul>
<li>말로 설명한 물건을 3D 모델로 만들어 주는 무료 프로그램입니다. Claude 로그인은 누구인지 구별하는 데만 쓰며, 로그인한 분의 Claude 사용량이나 요금은 쓰지 않습니다.</li>
<li>한 사람이 하루에 Claude를 ${perPerson}번까지 부를 수 있습니다. 말 한 번에 여러 번 부르기도 합니다. 전체 이용자가 함께 쓰는 하루 한도도 있습니다.</li>
<li>AI가 만든 모델과 설명은 틀릴 수 있습니다. 치수와 강도는 쓰기 전에 직접 확인해 주세요.</li>
</ul>
<h2>받는 정보와 쓰는 곳</h2>
<ul>
<li><b>Claude 계정 식별자:</b> 이 사이트에서만 통하는 값 하나를 받습니다. 이름, 이메일, 비밀번호, Claude의 대화 기록은 받지 않습니다.</li>
<li>식별자는 되돌릴 수 없는 값으로 바꾸어, 로그인을 유지하고 하루 사용 횟수를 세는 데만 씁니다.</li>
<li><b>접속 주소(IP):</b> 로그인을 지나치게 많이 시도하는 것을 막는 데 씁니다.</li>
</ul>
<h2>보관 기간</h2>
<ul>
<li>로그인 쿠키: 30일. 브라우저에서 이 사이트의 쿠키를 지우면 바로 로그아웃됩니다.</li>
<li>하루 사용 횟수: 한국 시각 자정에 지웁니다. 저장소의 복구용 기록에는 최대 30일 남습니다.</li>
<li>대화와 모델: 서버에 저장하지 않고 쓰는 분의 브라우저에만 저장합니다.</li>
</ul>
<h2>다른 회사로 보내는 정보</h2>
<ul>
<li><b>Anthropic(미국):</b> 보낸 말, 붙인 그림, 만들던 모델을 Claude API로 보내 답을 받습니다. <a href="https://www.anthropic.com/legal/commercial-terms">Anthropic의 상업용 약관</a>에 따라 처리됩니다. 개인정보나 비밀은 적지 마세요.</li>
<li><b>Cloudflare(미국):</b> 이 사이트가 돌아가는 곳입니다. 접속 시각과 주소 같은 접속 기록이 남을 수 있습니다.</li>
</ul>
<h2>문의와 삭제 요청</h2>
<p>${escape(contact)}</p>
<p><a href="/">돌아가기</a></p>
</body>
</html>
`;
