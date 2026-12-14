// App.jsx와 paper-list.jsx가 함께 쓰는 작은 공통 유틸.

// Firestore 문서 형태가 예상과 달라도 화면이 죽지 않게 문자열로 정규화한다.
export const textOf = (v, fallback = '') => (v == null ? fallback : String(v));

// 기사 정렬: order(제출 시각 ms) 오름차순. 값이 없으면 0으로 본다.
export const byOrder = (a, b) => (Number(a?.order) || 0) - (Number(b?.order) || 0);

// 참여 링크(?code=참여번호)를 만든다. 한글·특수기호 참여번호가 깨지지
// 않게 값을 인코딩한다.
export const roomLink = (kind, code, issue) =>
  `${window.location.origin}${window.location.pathname}?${kind}=${encodeURIComponent(code)}`
  + (issue != null && issue !== '' ? `&issue=${encodeURIComponent(issue)}` : '');

// 학부모 공개본 ID(Firestore 자동 ID 20자) 형식 확인 및 링크(?view=pubId) 생성.
export const isPubId = (v) => /^[A-Za-z0-9]{20}$/.test(String(v || ''));
export const publicLink = (pubId) => (isPubId(pubId)
  ? `${window.location.origin}${window.location.pathname}?view=${pubId}`
  : '');

// 클립보드 복사 + 토스트 안내. 실패하면 직접 복사할 수 있게 원문을 보여 준다.
export async function copyText(text, label, showToast) {
  try {
    await navigator.clipboard.writeText(text);
    showToast?.(`${label}을(를) 복사했어요.`);
  } catch {
    showToast?.(`복사에 실패했어요. 직접 복사해 주세요: ${text}`);
  }
}
