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

// ---------- 지면 자동 쪽 나눔 ----------
// 승인 기사가 한 면을 넘으면 2면, 3면으로 자동 분배한다.
// 실제 인쇄 면(A3/A4, 여백 10mm) 높이를 기준으로 기사 높이를 추정한다.
// 머리기사는 전체 너비, 일반 기사는 2단, 짧은 소식은 3단으로 흐르므로
// 일반 기사는 높이의 1/2, 짧은 소식은 1/3만큼 면을 차지하는 것으로 본다.
const PAGE_SPEC = {
  // A2는 대판 비율로 짜서 한 면에 기사가 더 많이 들어간다.
  A2: { pageH: 2138, masthead: 235, smallHeader: 88, footer: 60, lh: 29,
        leadCpl: 92, genCpl: 45, shortCpl: 29, leadTitleCpl: 36, genTitleCpl: 22, shortTitleCpl: 19,
        leadPhoto: 460, genPhoto: 370 },
  A3: { pageH: 1512, masthead: 175, smallHeader: 66, footer: 46, lh: 27,
        leadCpl: 66, genCpl: 32, shortCpl: 21, leadTitleCpl: 26, genTitleCpl: 16, shortTitleCpl: 14,
        leadPhoto: 330, genPhoto: 270 },
  A4: { pageH: 1047, masthead: 145, smallHeader: 60, footer: 42, lh: 24.5,
        leadCpl: 50, genCpl: 24, shortCpl: 16, leadTitleCpl: 20, genTitleCpl: 13, shortTitleCpl: 11,
        leadPhoto: 260, genPhoto: 210 },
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
export function photoPosOf(a, kind = 'general') {
  if (hasManualPhotoPos(a)) return a.photoPos;
  return kind === 'lead' ? 'top' : 'right';
}
// 옆 배치 사진 너비(%): 크기 %를 그대로 쓰면 70~100%에서 본문 칸이 너무
// 좁아지므로 30~60%로 눌러 매핑한다(작게 40%→30%, 보통 70%→45%, 가득 100%→60%).
export function photoSideWidthOf(a, kind = 'general') {
  return Math.round(30 + (photoSizeOf(a, kind) - PHOTO_SIZE_MIN) * 0.5);
}
// 지면에 실릴 사진 너비(%): 위 배치는 크기 그대로, 옆 배치는 눌린 너비.
export function photoWidthOf(a, kind = 'general') {
  return photoPosOf(a, kind) === 'top'
    ? photoSizeOf(a, kind) : photoSideWidthOf(a, kind);
}

// 본문+사진 높이: 위 배치는 사진 높이가 그대로 더해지고, 옆 배치는 본문이
// 사진 옆으로 흐르므로 사진 높이만큼은 본문과 겹친다. 옆 본문 칸이 좁아져
// 줄 수가 늘어나는 몫은 겹치는 구간 비율로 어림한다.
function bodyPhotoHeight(a, kind, spec) {
  const cpl = kind === 'lead' ? spec.leadCpl : spec.genCpl;
  const photoFull = kind === 'lead' ? spec.leadPhoto : spec.genPhoto;
  const captionH = a.photoCaption ? (kind === 'lead' ? 26 : 24) : 0;
  const textH = linesOf(a.body, cpl) * spec.lh;
  if (!a.photo) return textH;
  if (photoPosOf(a, kind) === 'top') {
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

function articleHeight(a, kind, spec) {
  if (kind === 'lead') {
    return 26 + linesOf(a.title, spec.leadTitleCpl) * 45
      + (a.subtitle ? 30 : 0) + 28
      + bodyPhotoHeight(a, 'lead', spec) + 96; // 인용구 포함
  }
  if (kind === 'general') {
    return 26 + linesOf(a.title, spec.genTitleCpl) * 29
      + (a.subtitle ? 26 : 0) + 26
      + bodyPhotoHeight(a, 'general', spec) + 78; // 인용구 포함
  }
  return linesOf(a.title, spec.shortTitleCpl) * 22
    + linesOf(a.body, spec.shortCpl) * spec.lh + 30;
}

// 지면 레이아웃: 밀도(여유/보통/촘촘)와 일반 기사 단 수(2/3)를
// 1면과 2면 이후로 따로 정할 수 있다. 기본값(보통·2단)은 기존 지면과 같다.
export const DENSITIES = ['roomy', 'normal', 'compact'];
export const densityOf = (v) => (DENSITIES.includes(v) ? v : 'normal');
export const columnsOf = (v) => (Number(v) === 3 ? 3 : 2);
export function layoutOf(src) {
  return {
    first: { density: densityOf(src?.densityFirst), columns: columnsOf(src?.columnsFirst) },
    rest: { density: densityOf(src?.densityRest), columns: columnsOf(src?.columnsRest) },
  };
}
const DENSITY_FACTOR = { roomy: 1.15, normal: 1, compact: 0.87 };
// 밀도만큼 글자·줄 간격·여백이 커지거나 작아지는 것으로 높이 추정을 바꾼다.
// 사진 높이는 너비 % 기준이라 그대로 둔다.
function specFor(size, density) {
  const base = PAGE_SPEC[size] || PAGE_SPEC.A3;
  const f = DENSITY_FACTOR[densityOf(density)];
  if (f === 1) return base;
  return {
    ...base, lh: base.lh * f,
    leadCpl: Math.max(10, Math.round(base.leadCpl / f)),
    genCpl: Math.max(8, Math.round(base.genCpl / f)),
    shortCpl: Math.max(8, Math.round(base.shortCpl / f)),
    leadTitleCpl: Math.max(8, Math.round(base.leadTitleCpl / f)),
    genTitleCpl: Math.max(6, Math.round(base.genTitleCpl / f)),
    shortTitleCpl: Math.max(6, Math.round(base.shortTitleCpl / f)),
  };
}

// articles: 승인 기사 배열(순서 유지). 반환: 면 배열 [{lead, general[], shorts[]}]
// layout: layoutOf() 결과. 면마다 밀도·단 수가 달라 기사 차지 높이가
// 1면과 2면 이후에서 다를 수 있어, 넣을 면 기준으로 비용을 계산한다.
export function paginateArticles(articles, size, layout = null) {
  const lay = layout && layout.first && layout.rest ? layout : layoutOf(null);
  const specFirst = specFor(size, lay.first.density);
  const specRest = specFor(size, lay.rest.density);
  const spec = specFirst;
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
    }));
  // 머리기사는 순서의 첫 기사다. 예전에는 사진 있는 기사/가장 긴 기사를
  // 자동으로 골라서, 선생님이 화살표·드래그로 순서를 바꿔도 머리기사가
  // 그대로라 미리보기가 안 바뀐 것처럼 보였다.
  const lead = sorted[0] || null;
  const rest = sorted.slice(1);
  // 일반 기사는 단 수만큼 나눠 면을 차지한다(2단이면 1/2, 3단이면 1/3).
  const costsOf = (a, kind) => ({
    first: articleHeight(a, kind, specFirst)
      / (kind === 'general' ? lay.first.columns : kind === 'short' ? 3 : 1),
    rest: articleHeight(a, kind, specRest)
      / (kind === 'general' ? lay.rest.columns : kind === 'short' ? 3 : 1),
  });
  const items = [
    ...(lead ? [{ a: lead, kind: 'lead', costs: costsOf(lead, 'lead') }] : []),
    // 사진 있는 기사는 짧아도 짧은 소식 띠(사진 미표시)로 보내지 않는다.
    ...rest.filter((a) => a.photo || a.body.replace(/\s/g, '').length >= 150)
      .map((a) => ({ a, kind: 'general', costs: costsOf(a, 'general') })),
    ...rest.filter((a) => !a.photo && a.body.replace(/\s/g, '').length < 150)
      .map((a) => ({ a, kind: 'short', costs: costsOf(a, 'short'), strip: true })),
  ];
  const budget = (pageIdx) => (spec.pageH
    - (pageIdx === 0 ? spec.masthead : spec.smallHeader) - spec.footer) * 0.94;
  const stripHead = (pageIdx) => 44
    * DENSITY_FACTOR[pageIdx === 0 ? lay.first.density : lay.rest.density];
  const pages = [];
  let page = { lead: null, general: [], shorts: [] };
  let used = 0;
  const pushPage = () => { pages.push(page); page = { lead: null, general: [], shorts: [] }; used = 0; };
  for (const item of items) {
    let pageIdx = pages.length;
    let cost = pageIdx === 0 ? item.costs.first : item.costs.rest;
    let stripCost = item.strip && page.shorts.length === 0 ? stripHead(pageIdx) : 0;
    const hasContent = page.lead || page.general.length || page.shorts.length;
    if (hasContent && used + stripCost + cost > budget(pageIdx)) {
      pushPage();
      pageIdx = pages.length;
      cost = pageIdx === 0 ? item.costs.first : item.costs.rest;
      stripCost = item.strip ? stripHead(pageIdx) : 0;
    }
    // 기사 하나가 한 면보다 길어도 그 면에 통째로 넣는다(빈 면·무한 루프 방지).
    // 인쇄 시 그 기사만 면을 넘겨 이어진다.
    if (item.kind === 'lead') page.lead = item.a;
    else if (item.kind === 'general') page.general.push(item.a);
    else { if (page.shorts.length === 0) used += stripCost; page.shorts.push(item.a); }
    used += cost;
  }
  if (page.lead || page.general.length || page.shorts.length || pages.length === 0) pages.push(page);
  return pages;
}
