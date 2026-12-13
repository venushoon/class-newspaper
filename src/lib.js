// 공용 도우미: 비밀번호 해시, 방 코드, 사진 압축, Gemini 다듬기, 날짜

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 선생님 비밀번호 해시. 방 코드가 솔트 역할을 한다.
// 이 해시 자체가 쓰기 증명(teacherProof)으로 쓰이므로, 저장 위치는
// 규칙에서 읽기 차단된 rooms/{code}/private/teacher 문서뿐이다.
export function teacherHash(password, code) {
  return sha256Hex(`class-newspaper:${code}:${password}`);
}

export function makeRoomCode() {
  // 헷갈리는 0/1은 빼고 6자리 숫자 코드
  const digits = '23456789';
  let code = '';
  const rand = new Uint32Array(6);
  crypto.getRandomValues(rand);
  for (let i = 0; i < 6; i++) code += digits[rand[i] % digits.length];
  return code;
}

export function todaySeoul() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

// 사진을 긴 변 1200px JPEG로 압축해 dataURL(base64)로 돌려준다.
// Firestore 문서 1MB 제한을 넘지 않게, 크면 품질을 단계적으로 낮춘다.
export async function compressPhoto(file, maxSide = 1200, maxChars = 700000) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  for (const q of [0.82, 0.7, 0.58, 0.45, 0.35]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length <= maxChars) return url;
  }
  // 그래도 크면 한 번 더 줄인다
  canvas.width = Math.round(w / 2);
  canvas.height = Math.round(h / 2);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.6);
}

// Gemini AI 다듬기. 키는 선생님 브라우저 localStorage에만 저장된다.
const GEMINI_KEY_STORAGE = 'class-newspaper-gemini-key';
export const getGeminiKey = () => localStorage.getItem(GEMINI_KEY_STORAGE) || '';
export const setGeminiKey = (k) =>
  k ? localStorage.setItem(GEMINI_KEY_STORAGE, k) : localStorage.removeItem(GEMINI_KEY_STORAGE);

export async function polishWithGemini(apiKey, { title, subtitle, body }) {
  const prompt = `너는 초등학교 학급신문 편집자야. 학생이 쓴 기사를 다듬어 줘.
규칙:
- 맞춤법과 띄어쓰기를 고치고, 어색한 문장만 자연스럽게 다듬어.
- 학생의 말투와 내용은 바꾸지 마. 새로운 사실을 지어내지 마.
- 표제는 짧고 눈에 띄게, 부제는 한 줄로.
- 아래 JSON 형식으로만 답해. 다른 설명은 쓰지 마.
{"title": "다듬은 표제", "subtitle": "다듬은 부제", "body": "다듬은 본문"}

표제: ${title}
부제: ${subtitle || ''}
본문:
${body}`;
  const res = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.4 },
      }),
    }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Gemini 호출 실패 (${res.status}): ${text.slice(0, 200)}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  const parsed = JSON.parse(text);
  if (!parsed.title || !parsed.body) throw new Error('AI 응답 형식이 올바르지 않아요.');
  return { title: parsed.title, subtitle: parsed.subtitle || '', body: parsed.body };
}
