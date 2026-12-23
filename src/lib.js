// 공용 도우미: 기자실 코드, 사진 압축, Gemini 다듬기, 날짜

export function makeRoomCode(length = 8) {
  // 기자실 문서 ID용 내부 번호. 헷갈리는 0/1은 빼고 8자리 숫자로 만든다.
// 학생 입장은 참여번호(joinCodes 매핑)로만 하고 이 번호는 쓰지 않는다.
  const digits = '23456789';
  let code = '';
  const rand = new Uint32Array(length);
  crypto.getRandomValues(rand);
  for (let i = 0; i < length; i++) code += digits[rand[i] % digits.length];
  return code;
}

export function todaySeoul() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

// 사진을 긴 변 1200px로 압축해 dataURL(base64)로 돌려준다.
// Firestore 문서 1MB 제한을 넘지 않게, 크면 품질을 단계적으로 낮춘다.
// JPEG는 투명 배경을 검게 만들므로 그리기 전에 흰색을 채운다.
// 로고처럼 투명 배경을 살려야 하면 { png: true }로 PNG를 유지한다.
export async function compressPhoto(file, maxSide = 1200, maxChars = 700000, opts = {}) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  let w = Math.round(bitmap.width * scale);
  let h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  const draw = () => {
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!opts.png) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); }
    ctx.drawImage(bitmap, 0, 0, w, h);
  };
  draw();
  if (opts.png) {
    // PNG는 품질 조절이 없어 크기를 줄여 가며 한도에 맞춘다.
    let url = canvas.toDataURL('image/png');
    while (url.length > maxChars && w > 80) {
      w = Math.round(w * 0.75); h = Math.round(h * 0.75);
      draw();
      url = canvas.toDataURL('image/png');
    }
    return url;
  }
  for (const q of [0.82, 0.7, 0.58, 0.45, 0.35]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length <= maxChars) return url;
  }
  // 그래도 크면 한 번 더 줄인다
  w = Math.round(w / 2); h = Math.round(h / 2);
  draw();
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
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('AI 응답을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.');
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.title || !parsed.body) {
    throw new Error('AI 응답 형식이 올바르지 않아요. 다시 시도해 주세요.');
  }
  return { title: parsed.title, subtitle: parsed.subtitle || '', body: parsed.body };
}

// 발행 뒤 열 다음 호수: 지금 호수보다 크면서 아직 발행하지 않은 가장 작은
// 호수. 이미 발행한 호수를 다시 열면 기사가 섞이고, 다시 발행할 때 옛
// 학부모 링크가 기록에서 빠져 공개를 중단할 수 없게 된다. 없으면 null.
export function nextOpenIssue(currentIssue, publishedIssues) {
  const taken = new Set((publishedIssues || []).map((r) => String(r.issue)));
  for (let n = Number(currentIssue) + 1; n <= 999; n++) {
    if (!taken.has(String(n))) return String(n);
  }
  return null;
}

// ---------- 지면 자동 쪽 나눔 ----------
// 승인 기사가 한 면을 넘으면 2면, 3면으로 자동 분배한다.
// 실제 인쇄 면(A3/A4, 여백 10mm) 높이를 기준으로 기사 높이를 추정한다.
// 머리기사는 전체 너비, 일반 기사는 2단, 짧은 소식은 3단으로 흐르므로
// 일반 기사는 높이의 1/2, 짧은 소식은 1/3만큼 면을 차지하는 것으로 본다.
// 지면 크기별 기준값. 인쇄 여백 10mm를 뺀 실제 면 높이·너비(px)와
// CSS 지면 글자 크기를 맞춘다. A4는 전문 신문 본문 9pt(12px)·행간
// 1.55로 촘촘하게, A3 벽신문은 멀리서 읽도록 15px·행간 1.8을 유지하고,
// A2는 16px·행간 1.75로 비례를 맞춘다. 밀도별 글자·행간·제목 크기는
// index.css의 density 규칙과 같은 값을 쓴다.
const PAGE_SPEC = {
  A2: { pageH: 2138, contentW: 1512, masthead: 235, smallHeader: 88, footer: 60,
        leadPhoto: 460, genPhoto: 370, albumTextH: 100 },
  A3: { pageH: 1512, contentW: 1047, masthead: 175, smallHeader: 66, footer: 46,
        leadPhoto: 330, genPhoto: 270, albumTextH: 92 },
  A4: { pageH: 1047, contentW: 718, masthead: 128, smallHeader: 50, footer: 38,
        leadPhoto: 240, genPhoto: 195, albumTextH: 78 },
};
const DENSITY_SPEC = {
  A2: {
    roomy: { font: 17.5, lh: 33.3, leadTitle: 46, genTitle: 26 },
    normal: { font: 16, lh: 28, leadTitle: 42, genTitle: 24 },
    compact: { font: 14.5, lh: 22.5, leadTitle: 37, genTitle: 21 },
  },
  A3: {
    roomy: { font: 16.5, lh: 32.2, leadTitle: 40, genTitle: 24 },
    normal: { font: 15, lh: 27, leadTitle: 36, genTitle: 22 },
    compact: { font: 13.5, lh: 21.6, leadTitle: 32, genTitle: 19 },
  },
  A4: {
    roomy: { font: 13.5, lh: 23.6, leadTitle: 33, genTitle: 20 },
    normal: { font: 12, lh: 18.6, leadTitle: 30, genTitle: 18 },
    compact: { font: 11.5, lh: 16.7, leadTitle: 27, genTitle: 16.5 },
  },
};
const linesOf = (text, cpl) => String(text || '').split(/\n+/)
  .reduce((n, p) => n + Math.max(1, Math.ceil(p.length / cpl)), 0);

// 사진 크기(%): 교사가 기사 편집에서 수동 조절한 photoSize가 있으면 그 값을
// 우선하고, 없으면 기사 길이와 지면 위치(머리기사/일반)로 자동 결정한다.
// 긴 기사는 사진을 크게 실어도 면이 버티고, 짧은 기사는 사진을 줄여
// 본문보다 사진만 도드라지지 않게 한다.
export const PHOTO_SIZE_MIN = 40;
export const PHOTO_SIZE_MAX = 100;
export function photoSizeOf(a, kind = 'general') {
  const manual = Number(a?.photoSize);
  if (Number.isFinite(manual) && manual >= PHOTO_SIZE_MIN && manual <= PHOTO_SIZE_MAX) {
    return Math.round(manual);
  }
  const chars = String(a?.body || '').replace(/\s/g, '').length;
  if (kind === 'lead') return chars >= 600 ? 100 : chars >= 300 ? 85 : 70;
  return chars >= 400 ? 100 : chars >= 250 ? 85 : 70;
}
export const hasManualPhotoSize = (a) => {
  const manual = Number(a?.photoSize);
  return Number.isFinite(manual) && manual >= PHOTO_SIZE_MIN && manual <= PHOTO_SIZE_MAX;
};

// 사진 위치(photoPos): 'top'(한 줄 차지) / 'left' / 'right'(사진 옆으로 본문 흐름).
// 교사가 기사 편집에서 정한 값이 있으면 그 값을 쓰고, 없으면 기본값으로
// 머리기사는 위 크게, 일반 기사는 오른쪽 옆 배치다.
export const PHOTO_POSITIONS = ['top', 'left', 'right'];
export const hasManualPhotoPos = (a) => PHOTO_POSITIONS.includes(a?.photoPos);

// 기사별 디자인 조절: 제목 크기·단 너비·사진 자르기/모서리/필터.
// 값이 없으면 기존 지면과 같은 기본값으로 정규화한다.
const clampNum = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
export const titleScaleOf = (a) => Math.round(clampNum(a?.titleScale, 70, 170, 100));
export const articleSpanOf = (a) => (a?.articleSpan === 'full' ? 'full' : 'auto');
export const PHOTO_FILTERS = ['none', 'mono', 'sepia', 'vivid'];
export function photoStyleOf(a) {
  return {
    cropX: Math.round(clampNum(a?.photoCropX, 0, 100, 50)),
    cropY: Math.round(clampNum(a?.photoCropY, 0, 100, 50)),
    cropZoom: Math.round(clampNum(a?.photoCropZoom, 100, 250, 100)),
    radius: Math.round(clampNum(a?.photoRadius, 0, 36, 0)),
    filter: PHOTO_FILTERS.includes(a?.photoFilter) ? a.photoFilter : 'none',
  };
}
export const photoFilterCss = (filter) => ({
  none: 'none', mono: 'grayscale(1)', sepia: 'sepia(.75) contrast(1.05)',
  vivid: 'saturate(1.45) contrast(1.08)',
}[filter] || 'none');

// 신문 전체 디자인: 색상 테마·제호·지면 요소. 발행 스냅샷과 학부모
// 공개본에도 같은 값을 저장해 지난호 모습이 그대로 유지된다.
export const THEMES = [
  { id: 'classic-ink', name: '클래식 잉크', bg: '#ffffff', ink: '#141414', accent: '#b3352b', muted: '#555555', rule: '#141414' },
  { id: 'forest', name: '숲속 교실', bg: '#f7fbf3', ink: '#17351f', accent: '#2e7d4f', muted: '#55705d', rule: '#2e7d4f' },
  { id: 'ocean', name: '바다 소식', bg: '#f2f8ff', ink: '#12365e', accent: '#1769aa', muted: '#58748f', rule: '#1769aa' },
  { id: 'sunshine', name: '햇살 어린이', bg: '#fff8df', ink: '#3b2a12', accent: '#e07a2f', muted: '#7a6547', rule: '#e07a2f' },
  { id: 'plum', name: '자두빛 특집', bg: '#fff5fa', ink: '#3d1730', accent: '#a63d7c', muted: '#7d5a70', rule: '#a63d7c' },
  { id: 'mono', name: '흑백 인쇄', bg: '#ffffff', ink: '#111111', accent: '#333333', muted: '#555555', rule: '#111111' },
];
export const themeOf = (id) => THEMES.find((t) => t.id === id) || THEMES[0];
export const MASTHEAD_FONTS = [
  ['serif', '명조'], ['sans', '고딕'], ['hand', '손글씨'], ['times', '블랙레터'],
];
export const ELEMENT_TYPES = [
  ['notice', '알림 박스'], ['schedule', '일정 표'], ['weather', '날씨 칸'],
  ['quote', '한마디'], ['quiz', '퀴즈 박스'], ['divider', '구분선'],
];
// 요소 너비: 단 기준(1단/2단/전폭)이 기본이고, 미리보기 꼭지점을 끌면
// widthPct(20~100%)가 단 너비를 덮는다. 단 경계 근처에서는 단으로 붙는다.
export const ELEMENT_SPANS = [['col1', '1단'], ['col2', '2단'], ['full', '전폭']];
export const elementSpanOf = (e) => (
  ELEMENT_SPANS.some(([k]) => k === e?.span) ? e.span : 'full');
// 요소 색·테두리: 값이 없으면 테마 색·기본 모양을 그대로 쓴다(옛 요소 유지).
// 색 조합 스와치는 배경·테두리·글자색을 한 번에 맞추고, 각각 직접 고를 수도 있다.
export const ELEMENT_COLOR_PRESETS = [
  { id: 'theme', name: '기본', bgColor: '', borderColor: '', textColor: '' },
  { id: 'forest', name: '숲속', bgColor: '#eef6e9', borderColor: '#2e7d4f', textColor: '#17351f' },
  { id: 'ocean', name: '바다', bgColor: '#eaf3fd', borderColor: '#1769aa', textColor: '#12365e' },
  { id: 'sunshine', name: '햇살', bgColor: '#fff3d6', borderColor: '#e07a2f', textColor: '#3b2a12' },
  { id: 'plum', name: '자두', bgColor: '#fdeef6', borderColor: '#a63d7c', textColor: '#3d1730' },
  { id: 'stamp', name: '도장', bgColor: '#fdecea', borderColor: '#b3352b', textColor: '#4a1712' },
  { id: 'paper', name: '종이', bgColor: '#fffdf0', borderColor: '#141414', textColor: '#141414' },
  { id: 'board', name: '칠판', bgColor: '#1e3a2f', borderColor: '#1e3a2f', textColor: '#fffdf0' },
  { id: 'mono', name: '흑백', bgColor: '#f4f4f4', borderColor: '#333333', textColor: '#111111' },
];
export const ELEMENT_BORDER_STYLES = [
  ['', '기본'], ['none', '없음'], ['solid', '실선'],
  ['dashed', '점선'], ['double', '이중선'],
];
const hexColorOf = (v) => (/^#[0-9a-f]{6}$/i.test(String(v || ''))
  ? String(v).toLowerCase() : '');
// 지면 요소에 얹을 CSS 변수. 정하지 않은 값은 변수를 만들지 않아
// CSS 기본값(테마 색·실선 2px·둥근 10px, 구분선 이중선)이 그대로 산다.
export function elementCssVars(e) {
  const vars = {};
  const bg = hexColorOf(e?.bgColor);
  const border = hexColorOf(e?.borderColor);
  const text = hexColorOf(e?.textColor);
  if (bg) vars['--el-bg'] = bg;
  if (border) vars['--el-border'] = border;
  if (text) vars['--el-text'] = text;
  const style = ELEMENT_BORDER_STYLES.some(([k]) => k && k === e?.borderStyle)
    ? e.borderStyle : '';
  if (style) {
    vars['--el-border-style'] = style;
    vars['--el-border-width'] = style === 'none' ? '0px'
      : style === 'double' ? '4px' : '2px';
  }
  if (e?.radius != null && Number.isFinite(Number(e.radius))) {
    vars['--el-radius'] = `${Math.round(clampNum(e.radius, 0, 28, 10))}px`;
  }
  return vars;
}
export function elementWidthPct(e, columns = 2) {
  const manual = Number(e?.widthPct);
  if (Number.isFinite(manual) && manual > 0) {
    return Math.min(100, Math.max(20, Math.round(manual)));
  }
  const cols = Math.max(1, Number(columns) || 2);
  const span = elementSpanOf(e);
  if (span === 'col1') return Math.round(100 / cols);
  if (span === 'col2') return Math.min(100, Math.round(200 / cols));
  return 100;
}
export function elementsOf(src) {
  return (Array.isArray(src?.elements) ? src.elements : []).slice(0, 30)
    .filter((e) => e && typeof e === 'object')
    .map((e, i) => ({
      id: String(e.id || `el-${i}`).slice(0, 40),
      type: ELEMENT_TYPES.some(([k]) => k === e.type) ? e.type : 'notice',
      title: String(e.title || '').slice(0, 80),
      body: String(e.body || '').slice(0, 1000),
      // 퀴즈 박스: 보기(한 줄에 하나)와 정답(거꾸로 작게 표시).
      choices: String(e.choices || '').slice(0, 500),
      answer: String(e.answer || '').slice(0, 200),
      span: elementSpanOf(e),
      widthPct: Number.isFinite(Number(e.widthPct)) && Number(e.widthPct) > 0
        ? Math.min(100, Math.max(20, Math.round(Number(e.widthPct)))) : null,
      // 면 안 위치: top은 기사 위, bottom은 기사 아래. 옛 요소는 top 유지.
      // 빈 구석 채우기로 넣는 요소는 bottom이라 마지막 면 아래 빈 곳에 앉는다.
      place: e.place === 'bottom' ? 'bottom' : 'top',
      // 색·테두리: 비어 있으면 테마 기본값. elements 목록 안 값이라
      // 규칙의 목록 검증 범위 안이다(별도 규칙 변경 불필요).
      bgColor: hexColorOf(e.bgColor),
      borderColor: hexColorOf(e.borderColor),
      textColor: hexColorOf(e.textColor),
      borderStyle: ELEMENT_BORDER_STYLES.some(([k]) => k && k === e.borderStyle)
        ? e.borderStyle : '',
      radius: e.radius != null && Number.isFinite(Number(e.radius))
        ? Math.round(clampNum(e.radius, 0, 28, 10)) : null,
      page: Math.min(39, Math.max(0, Math.round(Number(e.page) || 0))),
      order: Number.isFinite(Number(e.order)) ? Number(e.order) : i * 10,
    })).sort((a, b) => a.page - b.page
      || (a.place === b.place ? 0 : a.place === 'top' ? -1 : 1)
      || a.order - b.order);
}
export function designOf(src) {
  const color = String(src?.mastheadColor || '');
  return {
    theme: themeOf(src?.theme).id,
    mastheadFont: MASTHEAD_FONTS.some(([k]) => k === src?.mastheadFont)
      ? src.mastheadFont : 'serif',
    mastheadScale: Math.round(clampNum(src?.mastheadScale, 65, 150, 100)),
    mastheadColor: /^#[0-9a-f]{6}$/i.test(color) ? color : '',
    mastheadLogo: typeof src?.mastheadLogo === 'string'
      && src.mastheadLogo.startsWith('data:image/')
      ? src.mastheadLogo.slice(0, 300000) : '',
    showHeaderFooter: src?.showHeaderFooter !== false,
    // 면 채우기(단 균형·세로 맞춤·사진 자동 확대). 기본 켜짐.
    pageFill: src?.pageFill !== false,
    elements: elementsOf(src),
  };
}
export function photoPosOf(a, kind = 'general', override = null) {
  if (hasManualPhotoPos(a)) return a.photoPos;
  if (PHOTO_POSITIONS.includes(override)) return override;
  return kind === 'lead' ? 'top' : 'right';
}
// 옆 배치 사진 너비(%): 크기 %를 그대로 쓰면 70~100%에서 본문 칸이 너무
// 좁아지므로 30~60%로 눌러 매핑한다(작게 40%→30%, 보통 70%→45%, 가득 100%→60%).
export function photoSideWidthOf(a, kind = 'general') {
  return Math.round(30 + (photoSizeOf(a, kind) - PHOTO_SIZE_MIN) * 0.5);
}
// 지면에 실릴 사진 너비(%): 위 배치는 크기 그대로, 옆 배치는 눌린 너비.
export function photoWidthOf(a, kind = 'general', override = null) {
  return photoPosOf(a, kind, override) === 'top'
    ? photoSizeOf(a, kind) : photoSideWidthOf(a, kind);
}

// 본문+사진 높이: 위 배치는 사진 높이가 그대로 더해지고, 옆 배치는 본문이
// 사진 옆으로 흐르므로 사진 높이만큼은 본문과 겹친다. 옆 본문 칸이 좁아져
// 줄 수가 늘어나는 몫은 겹치는 구간 비율로 어림한다.
function bodyPhotoHeight(a, kind, spec, posOverride = null) {
  const cpl = kind === 'lead' ? spec.leadCpl : spec.genCpl;
  const photoFull = kind === 'lead' ? spec.leadPhoto : spec.genPhoto;
  const captionH = a.photoCaption ? spec.font * 1.7 : 0;
  const textH = linesOf(a.body, cpl) * spec.lh;
  if (!a.photo) return textH;
  if (photoPosOf(a, kind, posOverride) === 'top') {
    return photoFull * (photoSizeOf(a, kind) / 100) + captionH + textH;
  }
  const sideFrac = photoSideWidthOf(a, kind) / 100;
  const photoH = photoFull * sideFrac + captionH;
  // 사진 옆 구간에서는 본문 너비가 (1-sideFrac)으로 줄어 줄이 늘어난다.
  // 사진 높이를 채우는 데 필요한 본문 분량을 빼고 나머지는 전체 너비로 본다.
  const besideLines = Math.ceil(photoH / spec.lh);
  const besideChars = besideLines * cpl * (1 - sideFrac);
  const totalChars = String(a.body || '').length;
  const restLines = Math.max(0, Math.ceil((totalChars - besideChars) / cpl));
  const flowH = (besideLines + restLines) * spec.lh;
  return Math.max(photoH, flowH);
}

function articleHeight(a, kind, spec, posOverride = null) {
  // 제목·부제·기자줄·인용구·여백 몫은 글자 크기에 비례해 잡는다.
  const u = spec.font / 15;
  if (kind === 'lead') {
    return 26 * u + linesOf(a.title, spec.leadTitleCpl) * spec.leadTitle * 1.25
      + (a.subtitle ? 30 * u : 0) + 28 * u
      + bodyPhotoHeight(a, 'lead', spec, posOverride) + 84 * u; // 인용구 포함
  }
  if (kind === 'general') {
    return 24 * u + linesOf(a.title, spec.genTitleCpl) * spec.genTitle * 1.3
      + (a.subtitle ? 24 * u : 0) + 24 * u
      + bodyPhotoHeight(a, 'general', spec, posOverride) + 68 * u; // 인용구 포함
  }
  return linesOf(a.title, spec.shortTitleCpl) * spec.font * 1.45
    + linesOf(a.body, spec.shortCpl) * spec.lh * 0.94 + 28 * u;
}

// 지면 레이아웃: 밀도(여유/보통/촘촘)와 일반 기사 단 수(2/3)를
// 1면과 2면 이후로 따로 정할 수 있다. 기본값(보통·2단)은 기존 지면과 같다.
export const DENSITIES = ['roomy', 'normal', 'compact'];
export const densityOf = (v) => (DENSITIES.includes(v) ? v : 'normal');
export const columnsOf = (v) => (Number(v) === 3 ? 3 : 2);

// 지면 템플릿 갤러리: 미리보기에서 예시 카드를 눌러 고르는 완성형 배치.
// 템플릿이 밀도·단 수·배치 방식(mode)·사진 기본 위치·제목 크기 등을
// 한 묶음으로 정하고, 세부 조절(밀도·단 수)은 설정에서 따로 바꿀 수 있다.
// mode: standard(머리+일반+짧은 소식) / album(사진 격자) / mix(머리+사진 격자)
//       briefs(짧은 소식 모음) / poster(큰 제목+짧은 소식)
//       leadfull(머리기사 한 면) / interview·magazine·kids·home·mono(표준 변형)
export const TEMPLATES = [
  { id: 'classic', name: '정통 신문', desc: '머리기사 크게, 일반 기사 2단', density: 'normal', columns: 2, mode: 'standard' },
  { id: 'dense-news', name: '촘촘한 소식지', desc: '작은 글자 3단, 기사 많이', density: 'compact', columns: 3, mode: 'standard' },
  { id: 'magazine', name: '잡지형', desc: '사진 크게 위로, 제목 큼직하게', density: 'roomy', columns: 2, mode: 'magazine', photoPos: 'top', heightFactor: 1.12 },
  { id: 'photo-album', name: '활동사진 앨범', desc: '사진만 격자로, 제목·설명만', density: 'normal', columns: 3, mode: 'album', gridCols: 3 },
  { id: 'interview', name: '인터뷰 특집', desc: '인용구 크게, 한 단으로 길게', density: 'roomy', columns: 1, fixedColumns: 1, mode: 'interview', heightFactor: 1.05 },
  { id: 'briefs', name: '짧은 소식 모음', desc: '모든 기사를 짧은 소식 격자로', density: 'compact', columns: 3, mode: 'briefs' },
  { id: 'lead-full', name: '머리기사 풀페이지', desc: '1면은 머리기사 하나만 크게', density: 'roomy', columns: 2, mode: 'leadfull', photoPos: 'top', heightFactor: 1.2 },
  { id: 'classic2', name: '2단 클래식', desc: '여유 있는 글자, 2단 정석 배치', density: 'roomy', columns: 2, mode: 'standard' },
  { id: 'news3', name: '3단 뉴스', desc: '보통 글자 3단, 균형 배치', density: 'normal', columns: 3, mode: 'standard' },
  { id: 'photo-left', name: '사진 왼쪽 흐름', desc: '사진 왼쪽, 본문이 오른쪽으로', density: 'normal', columns: 2, mode: 'standard', photoPos: 'left' },
  { id: 'photo-right', name: '사진 오른쪽 흐름', desc: '사진 오른쪽, 본문이 왼쪽으로', density: 'normal', columns: 2, mode: 'standard', photoPos: 'right' },
  { id: 'poster', name: '큰 제목 포스터형', desc: '제목이 주인공, 나머지는 소식띠', density: 'roomy', columns: 2, mode: 'poster', photoPos: 'top', heightFactor: 1.15 },
  { id: 'album-mix', name: '학급 앨범+기사', desc: '머리기사 아래 활동사진 격자', density: 'normal', columns: 3, mode: 'mix', gridCols: 3 },
  { id: 'mono-print', name: '흑백 인쇄용', desc: '흑백 복사에도 또렷하게', density: 'compact', columns: 2, mode: 'mono', colorMode: 'mono' },
  { id: 'kids', name: '컬러 어린이형', desc: '밝은 색 카드, 큰 글자', density: 'roomy', columns: 2, mode: 'kids', sheetStyle: 'modern', heightFactor: 1.08 },
  { id: 'home-letter', name: 'A4 가정통신문형', desc: '한 단으로 차분하게 읽는 지면', density: 'roomy', columns: 1, fixedColumns: 1, mode: 'home', sheetStyle: 'modern' },
  { id: 'times', name: '고전 타임스', desc: '블랙레터 제호, 명조 본문', density: 'normal', columns: 2, mode: 'standard', sheetStyle: 'times' },
  { id: 'modern', name: '모던 고딕', desc: '고딕 제목, 촘촘한 3단', density: 'compact', columns: 3, mode: 'standard', sheetStyle: 'modern' },
];
export const TEMPLATE_IDS = TEMPLATES.map((t) => t.id);
export const templateOf = (id) => TEMPLATES.find((t) => t.id === id) || TEMPLATES[0];
export const hasTemplate = (id) => TEMPLATE_IDS.includes(id);

// 면별 레이아웃: pageLayouts 배열이 면마다 템플릿·밀도·단 수를 정한다.
// 없는 면(쪽 나눔이 늘어 새로 생긴 면)은 마지막 면 설정을 따르고,
// 남는 면 설정은 쪽 나눔에서 무시된다. 옛 기자실·스냅샷의
// templateFirst/templateRest(+density/columns)는 [1면, 2면부터] 배열로
// 읽어 그대로 이어진다.
export const MAX_PAGE_LAYOUTS = 40;
const sanitizePageLayout = (entry) => {
  const template = templateOf(entry?.template);
  return {
    template: template.id,
    density: DENSITIES.includes(entry?.density) ? entry.density : template.density,
    columns: template.fixedColumns
      || ([2, 3].includes(Number(entry?.columns)) ? Number(entry.columns) : template.columns),
  };
};
// 저장 형태({template: id, density, columns} 배열)로 정규화한다.
// 배열은 최소 2개(1면, 2면부터)를 보장한다. 1개만 저장된 옛 데이터는
// 없는 면이 마지막 면을 따르는 규칙 때문에 1면 템플릿이 모든 면에
// 적용돼 버리므로, 2면부터 항목을 옛 파생 필드(templateRest 등)에서
// 복원하고 없으면 기본값으로 채운다.
export function pageLayoutsOf(src) {
  if (Array.isArray(src?.pageLayouts) && src.pageLayouts.length > 0) {
    const layouts = src.pageLayouts.slice(0, MAX_PAGE_LAYOUTS)
      .map(sanitizePageLayout);
    if (layouts.length === 1) {
      layouts.push(sanitizePageLayout({
        template: src?.templateRest,
        density: src?.densityRest, columns: src?.columnsRest,
      }));
    }
    return layouts;
  }
  // 저장된 레이아웃 설정이 전혀 없는 A4는 기본을 3단 뉴스(news3)로
  // 시작한다. 저장된 템플릿·밀도·단 수가 있으면 그대로 존중한다.
  const hasSavedLayout = ['templateFirst', 'templateRest', 'densityFirst',
    'densityRest', 'columnsFirst', 'columnsRest']
    .some((key) => src?.[key] != null && src?.[key] !== '');
  if (!hasSavedLayout && src?.size === 'A4') {
    return [sanitizePageLayout({ template: 'news3' }),
      sanitizePageLayout({ template: 'news3' })];
  }
  return [
    sanitizePageLayout({
      template: src?.templateFirst, density: src?.densityFirst, columns: src?.columnsFirst,
    }),
    sanitizePageLayout({
      template: src?.templateRest, density: src?.densityRest, columns: src?.columnsRest,
    }),
  ];
}
// 템플릿을 고른 면에만 적용한 새 배열을 만든다. 다른 면 항목은 그대로
// 두고, 배열은 최소 2개(1면, 2면부터)를 보장해 1면 템플릿이 나머지
// 면까지 따라가지 않게 한다. 고른 면이 배열보다 뒤면 중간 면은 마지막
// 면 설정을 이어받는다.
export function applyTemplateToLayouts(layouts, pageIdx, tpl) {
  const current = (Array.isArray(layouts) && layouts.length > 0
    ? layouts : pageLayoutsOf(null)).map(sanitizePageLayout);
  const next = [...current];
  while (next.length < Math.max(2, pageIdx + 1)) {
    next.push({ ...next[next.length - 1] });
  }
  next[pageIdx] = sanitizePageLayout({
    template: tpl?.id, density: tpl?.density, columns: tpl?.columns,
  });
  return next;
}
// 렌더·쪽 나눔용: 면 번호로 그 면 설정을 꺼낸다(없는 면은 마지막 면).
export function layoutOf(src) {
  const pages = pageLayoutsOf(src).map((entry) => ({
    template: templateOf(entry.template),
    density: entry.density,
    columns: entry.columns,
  }));
  const sideFor = (pageIdx) => pages[Math.min(Math.max(0, pageIdx), pages.length - 1)];
  return {
    pages, sideFor, first: pages[0], rest: pages[1] || pages[0],
    elements: elementsOf(src),
    // 편집장의 말은 마지막 면 아래에 실리므로 쪽 나눔 비용에 넣는다.
    editorNote: typeof src?.editorNote === 'string' ? src.editorNote.slice(0, 1000) : '',
    hasEditorSign: Boolean(src?.publisher || src?.editorName),
  };
}
// 크기·밀도·단 수로 그 면의 글자 기준을 만든다. 단이 좁아질수록
// 한 줄 글자 수(cpl)가 줄어 줄 수가 늘어나므로, 일반 기사 높이는
// 실제 단 너비로 계산해야 3단에서 면이 넘치지 않는다.
function specFor(size, density, columns = 2) {
  const key = PAGE_SPEC[size] ? size : 'A3';
  const base = PAGE_SPEC[key];
  const d = DENSITY_SPEC[key][densityOf(density)];
  const cols = [1, 2, 3].includes(Number(columns)) ? Number(columns) : 2;
  const gap = key === 'A4' ? (cols === 3 ? 18 : 20)
    : key === 'A2' ? (cols === 3 ? 28 : 34) : (cols === 3 ? 24 : 30);
  const colW = (base.contentW - (cols - 1) * gap) / cols;
  const shortColW = (base.contentW - 2 * gap) / 3;
  const cplOf = (w, font) => Math.max(6, Math.floor((w / font) * 0.94));
  return {
    ...base, ...d, columns: cols,
    leadCpl: cplOf(base.contentW, d.font),
    genCpl: cplOf(colW, d.font),
    shortCpl: cplOf(shortColW, d.font),
    leadTitleCpl: cplOf(base.contentW, d.leadTitle),
    genTitleCpl: cplOf(colW, d.genTitle),
    shortTitleCpl: cplOf(shortColW, d.font * 1.05),
  };
}

// articles: 승인 기사 배열(순서 유지). 반환: 면 배열 [{lead, general[], shorts[]}]
// layout: layoutOf() 결과. 면마다 템플릿·밀도·단 수가 달라 기사 차지
// 높이가 면마다 다를 수 있어, 넣을 면 기준으로 비용을 계산한다.
export function paginateArticles(articles, size, layout = null) {
  const lay = layout && typeof layout.sideFor === 'function' ? layout : layoutOf(layout);
  const spec = PAGE_SPEC[size] || PAGE_SPEC.A3;
  const specCache = new Map();
  const specForPage = (pageIdx) => {
    const side = lay.sideFor(pageIdx);
    const cacheKey = `${side.density}-${side.columns}`;
    if (!specCache.has(cacheKey)) {
      specCache.set(cacheKey, specFor(size, side.density, side.columns));
    }
    return specCache.get(cacheKey);
  };
  // 본문·표제가 비어 있는 옛/깨진 기사 문서가 섞여도 지면이 통째로
  // 죽지 않게 문자열로 정규화한다.
  const sorted = (Array.isArray(articles) ? articles : [])
    .filter((a) => a && typeof a === 'object')
    .map((a) => ({
      ...a,
      title: String(a.title || '제목 없음'),
      subtitle: String(a.subtitle || ''),
      body: String(a.body || ''),
      author: String(a.author || '이름 없음'),
      type: String(a.type || '학급 소식'),
      photo: typeof a.photo === 'string' ? a.photo : '',
      photoCaption: String(a.photoCaption || ''),
      photoSize: hasManualPhotoSize(a) ? Math.round(Number(a.photoSize)) : null,
      photoPos: hasManualPhotoPos(a) ? a.photoPos : null,
      titleScale: titleScaleOf(a), articleSpan: articleSpanOf(a),
      photoCropX: photoStyleOf(a).cropX, photoCropY: photoStyleOf(a).cropY,
      photoCropZoom: photoStyleOf(a).cropZoom, photoRadius: photoStyleOf(a).radius,
      photoFilter: photoStyleOf(a).filter,
    }));
  // 머리기사는 순서의 첫 기사다. 예전에는 사진 있는 기사/가장 긴 기사를
  // 자동으로 골라서, 선생님이 화살표·드래그로 순서를 바꿔도 머리기사가
  // 그대로라 미리보기가 안 바뀐 것처럼 보였다.
  const lead = sorted[0] || null;
  const rest = sorted.slice(1);
  // 템플릿 mode에 따라 같은 기사가 면마다 다른 모습(앨범 카드·짧은 소식 등)
  // 으로 실릴 수 있어, 넣을 면 기준으로 종류와 비용을 정한다.
  const kindFor = (baseKind, side) => {
    const mode = side.template.mode;
    if (mode === 'album') return 'album';
    if (mode === 'briefs') return 'short';
    if (mode === 'poster') return baseKind === 'lead' ? 'lead' : 'short';
    if (mode === 'mix') return baseKind === 'general' ? 'album' : baseKind;
    return baseKind;
  };
  const costFor = (a, kind, side, spec) => {
    const tpl = side.template;
    if (kind === 'album') {
      const cell = a.photo ? spec.genPhoto * 0.62 + spec.albumTextH : spec.albumTextH * 2.2;
      return cell / (tpl.gridCols || 3);
    }
    if (kind === 'lead' && tpl.mode === 'leadfull') return spec.pageH; // 한 면 통째로
    // 일반 기사는 단 수만큼 나눠 면을 차지한다(2단이면 1/2, 3단이면 1/3).
    const divisor = kind === 'general'
      ? (articleSpanOf(a) === 'full' ? 1 : side.columns)
      : kind === 'short' ? 3 : 1;
    const titleExtra = (titleScaleOf(a) - 100) * (kind === 'lead' ? 0.55 : 0.28);
    return (articleHeight(a, kind, spec, tpl.photoPos || null) + titleExtra)
      / divisor * (tpl.heightFactor || 1);
  };
  const itemOf = (a, baseKind) => {
    // 넣을 면이 정해져야 그 면 템플릿 기준 종류·비용을 알 수 있어
    // 면 번호를 받아 계산한다(면마다 캐시).
    const cache = new Map();
    const at = (pageIdx) => {
      if (!cache.has(pageIdx)) {
        const side = lay.sideFor(pageIdx);
        const kind = kindFor(baseKind, side);
        cache.set(pageIdx, {
          kind,
          cost: costFor(a, kind, side, specForPage(pageIdx)),
          strip: kind === 'short' && side.template.mode !== 'briefs',
        });
      }
      return cache.get(pageIdx);
    };
    return { a, at };
  };
  const isShort = (a) => !a.photo && a.body.replace(/\s/g, '').length < 150;
  // 앨범·짧은 소식 모음은 기사 순서를 그대로 격자에 깔고, 그 외에는
  // 기존처럼 일반 기사 뒤에 짧은 소식 띠를 모은다.
  const preserveOrder = lay.pages
    .some((side) => side.template.mode === 'album' || side.template.mode === 'briefs');
  const items = preserveOrder
    ? sorted.map((a, i) => itemOf(a, i === 0 ? 'lead' : isShort(a) ? 'short' : 'general'))
    : [
        ...(lead ? [itemOf(lead, 'lead')] : []),
        // 사진 있는 기사는 짧아도 짧은 소식 띠(사진 미표시)로 보내지 않는다.
        ...rest.filter((a) => !isShort(a)).map((a) => itemOf(a, 'general')),
        ...rest.filter(isShort).map((a) => itemOf(a, 'short')),
      ];
  // 지면 요소 높이 추정: 일정 표는 줄 수만큼, 알림·날씨·한마디·퀴즈는
  // 제목+본문 줄 수만큼 차지한다. 너비가 좁을수록 한 줄 글자 수가 줄어
  // 높이가 늘어나므로 단 너비(span·widthPct)를 반영한다.
  const elementHeight = (e, columns, spec) => {
    const u = spec.font / 15;
    if (e.type === 'divider') return 30 * u + 6;
    const frac = elementWidthPct(e, columns) / 100;
    const cpl = Math.max(10, Math.round((spec.contentW * frac) / spec.font * 0.88));
    if (e.type === 'schedule') {
      const rows = String(e.body || '').split(/\n+/).filter(Boolean);
      const rowH = rows.reduce((sum, line) => {
        const what = line.split(/[|:]/).slice(1).join(' ');
        return sum + Math.max(1, linesOf(what, Math.max(8, Math.round(cpl * 0.7))))
          * spec.lh * 1.15;
      }, 0);
      return 40 * u + Math.max(spec.lh * 1.15, rowH) + 16 * u;
    }
    if (e.type === 'quiz') {
      const choicesH = String(e.choices || '').split(/\n+/).filter(Boolean)
        .reduce((sum, c) => sum + linesOf(c, cpl) * spec.lh * 0.92, 0);
      return 38 * u + linesOf(e.body, cpl) * spec.lh * 0.96 + choicesH
        + (e.answer ? 22 * u : 0) + 18 * u;
    }
    return 38 * u + linesOf(e.body, cpl) * spec.lh * 0.96 + 18 * u;
  };
  // 요소는 flex 줄바꿈으로 깔린다: 너비 합이 100%를 넘으면 다음 줄로
  // 내려가고, 줄 높이는 그 줄에서 가장 높은 요소 기준이다. 1단 요소
  // 둘은 나란히 앉아 한 줄 높이만 차지한다.
  const elementsHeight = (pageIdx) => {
    const columns = lay.sideFor(pageIdx).columns;
    const spec = specForPage(pageIdx);
    const items = (lay.elements || []).filter((e) => e.page === pageIdx);
    if (items.length === 0) return 0;
    // 기사 위(top)와 아래(bottom)는 따로 flex 줄바꿈되므로 그룹별로 센다.
    let sum = 0;
    for (const place of ['top', 'bottom']) {
      const group = items.filter((e) => (e.place === 'bottom') === (place === 'bottom'));
      if (group.length === 0) continue;
      let total = 0; let rowW = 0; let rowH = 0; let rows = 0;
      group.forEach((e) => {
        const w = elementWidthPct(e, columns);
        // 화면에서는 flex-basis가 간격 몫을 빼고 잡히므로 너비 합만 본다.
        if (rowW > 0 && rowW + w > 100.5) {
          total += rowH; rows += 1; rowW = 0; rowH = 0;
        }
        rowW += w;
        rowH = Math.max(rowH, elementHeight(e, columns, spec));
      });
      sum += total + rowH + rows * 12 + 18;
    }
    return sum;
  };
  const budget = (pageIdx) => Math.max(240, (spec.pageH
    - (pageIdx === 0 ? spec.masthead : spec.smallHeader) - spec.footer) * 0.94
    - elementsHeight(pageIdx));
  const stripHead = (pageIdx) => 44 * (specForPage(pageIdx).font / 15);
  const pages = [];
  let page = { lead: null, general: [], shorts: [], album: [] };
  let used = 0;
  const pushPage = () => {
    // 면 채우기용: 이 면이 예산을 얼마나 썼는지 남긴다.
    page.used = used;
    page.budget = budget(pages.length);
    pages.push(page);
    page = { lead: null, general: [], shorts: [], album: [] };
    used = 0;
  };
  const hasContentOf = (p) => p.lead || p.general.length || p.shorts.length || p.album.length;
  for (const item of items) {
    let pageIdx = pages.length;
    let { kind, cost, strip } = item.at(pageIdx);
    let stripCost = strip && page.shorts.length === 0 ? stripHead(pageIdx) : 0;
    if (hasContentOf(page) && used + stripCost + cost > budget(pageIdx)) {
      pushPage();
      pageIdx = pages.length;
      ({ kind, cost, strip } = item.at(pageIdx));
      stripCost = strip ? stripHead(pageIdx) : 0;
    }
    // 기사 하나가 한 면보다 길어도 그 면에 통째로 넣는다(빈 면·무한 루프 방지).
    // 인쇄 시 그 기사만 면을 넘겨 이어진다.
    if (kind === 'lead') page.lead = item.a;
    else if (kind === 'general') page.general.push(item.a);
    else if (kind === 'album') page.album.push(item.a);
    else { if (page.shorts.length === 0) used += stripCost; page.shorts.push(item.a); }
    used += cost;
  }
  // 편집장의 말은 마지막 면 아래에 실린다. 지금 면에 안 들어가면
  // 새 면으로 넘겨, 인쇄 때 마지막 면이 넘쳐 한 장이 더 나오지 않게 한다.
  if (lay.editorNote) {
    const noteSpec = specForPage(pages.length);
    const noteH = 44 * (noteSpec.font / 15)
      + linesOf(lay.editorNote, Math.max(16, Math.round(noteSpec.leadCpl * 0.82)))
        * noteSpec.lh
      + (lay.hasEditorSign ? 28 * (noteSpec.font / 15) : 0)
      + 22 * (noteSpec.font / 15);
    if (hasContentOf(page) && used + noteH > budget(pages.length)) {
      pushPage();
      page.editorNoteOnly = true; // 기사 없이 편집장의 말만 있는 마지막 면
    }
    used += noteH;
  }
  if (hasContentOf(page) || page.editorNoteOnly || pages.length === 0) {
    page.used = used;
    page.budget = budget(pages.length);
    pages.push(page);
  }
  return pages;
}

// 면 채우기(세로 맞춤): 면 아래 빈 비율(slack 0~1)을 기사 간 간격·
// 줄 간격·사진 크기에 조금씩 나눠 채운다. 과하지 않게 상한을 둔다.
// slack 0.1 이하면 거의 안 건드리고, 0.5 이상이어도 상한에서 멈춘다.
export function pageFillOf(page) {
  const budget = Number(page?.budget) || 0;
  const used = Number(page?.used) || 0;
  const slack = budget > 0 ? Math.min(1, Math.max(0, 1 - used / budget)) : 0;
  const t = Math.min(1, Math.max(0, (slack - 0.08) / 0.42)); // 0~1 강도
  return {
    slack,
    gap: Math.round(t * 34), // 기사·섹션 간격 추가 px (최대 34)
    lineHeight: Math.round(t * 18) / 100, // 본문 줄 간격 추가 (최대 0.18)
    photoScale: 1 + t * 0.18, // 수동 크기 없는 사진 확대 (최대 18%)
  };
}
