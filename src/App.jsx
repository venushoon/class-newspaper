import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, increment,
  onSnapshot, query, where, writeBatch, getCountFromServer, limit,
  serverTimestamp, deleteField, runTransaction,
} from 'firebase/firestore';
import {
  db, initError, ensureAnonymousAuth, watchAuth, signInWithGoogle, signOutTeacher,
} from './firebase.js';
import PaperList, {
  parentLink, parentNoticeText, PublishedLinkBox, thumbOfArticles, QrModal, displayLink,
} from './paper-list.jsx';
import { textOf, byOrder, roomLink, isPubId, copyText as copyTextUtil } from './util.js';
import {
  makeRoomCode, todaySeoul, compressPhoto,
  getGeminiKey, setGeminiKey, polishWithGemini, paginateArticles,
  photoSizeOf, hasManualPhotoSize, PHOTO_SIZE_MIN, PHOTO_SIZE_MAX,
  photoPosOf, hasManualPhotoPos, photoWidthOf, photoSideWidthOf,
  densityOf, columnsOf, layoutOf, pageLayoutsOf, applyTemplateToLayouts,
  TEMPLATES, templateOf, hasTemplate,
  titleScaleOf, articleSpanOf, photoStyleOf, photoFilterCss, PHOTO_FILTERS,
  THEMES, themeOf, MASTHEAD_FONTS, ELEMENT_TYPES, ELEMENT_SPANS, elementWidthPct,
  ELEMENT_COLOR_PRESETS, ELEMENT_BORDER_STYLES, elementCssVars,
  elementsOf, designOf, pageFillOf, nextOpenIssue,
} from './lib.js';

const ARTICLE_TYPES = ['학급 소식', '인터뷰', '자유 기사'];
const SENTENCE_STARTERS = [
  '오늘 우리 반에서는 ', '가장 기억에 남는 것은 ', '친구들은 ',
  '선생님께서는 ', '나는 이 일을 통해 ', '다음에는 ',
];
const SIX_W = [
  ['who', '누가?', '예: 우리 반 친구들이'],
  ['when', '언제?', '예: 지난 금요일 점심시간에'],
  ['where', '어디서?', '예: 학교 운동장에서'],
  ['what', '무엇을?', '예: 줄넘기 대회를 열었다'],
  ['how', '어떻게?', '예: 모둠별로 기록을 재며'],
  ['why', '왜?', '예: 체육대회 연습을 위해서'],
];

// 기사의 호수. issue 필드가 없는 옛 기사는 현재 호수로 본다.
const issueOf = (a, room) => String(a?.issue ?? room?.issue ?? '1');
// 호별 쿼리는 복합 인덱스를 피하려고 orderBy 없이 읽고 여기서 정렬한다.

// Firestore 문서 형태가 예상과 달라도(옛 기자실, 수동 수정 등) 화면이
// 통째로 죽지 않게 배열·문자열로 정규화해서 쓴다.
const asArray = (v) => (Array.isArray(v) ? v : []);
// 명단 정규화 공통: trim·20자 자르기·중복 제거·200명 상한.
// 저장 경로와 화면 표시가 같은 규칙을 써야 학생 제출(author in students)이
// 잘린 이름 때문에 거부되지 않는다.
const normalizeRoster = (list) => [...new Set(
  asArray(list)
    .filter((n) => typeof n === 'string')
    // 이름 속 공백도 하나로 맞춘다. 학생 입장 이름과 규칙이 글자 그대로 비교한다.
    .map((n) => n.trim().replace(/\s+/g, ' ').slice(0, 20).trim())
    .filter(Boolean),
)].slice(0, 200);
const studentsOf = (room) => normalizeRoster(room?.students);
// 발행 스냅샷: 발행할 때 그 호의 설정(신문 이름·발행처·발행인·편집장의 말·
// 스타일·컬러/흑백·언어·크기)을 publishedIssues 기록에 함께 저장한다.
// 지난호 지면·학부모 링크는 현재 기자실 설정이 아니라 이 스냅샷으로 그린다.
// 스냅샷이 없는 옛 호 기록은 {issue, date}만 남아 현재 설정으로 폴백한다.
const snapshotOf = (r) => {
  const snap = {};
  if (typeof r?.name === 'string' && r.name.trim()) snap.name = r.name.trim().slice(0, 40);
  if (['A2', 'A3', 'A4'].includes(r?.size)) snap.size = r.size;
  if (['classic', 'modern', 'times'].includes(r?.sheetStyle)) snap.sheetStyle = r.sheetStyle;
  if (['color', 'mono'].includes(r?.colorMode)) snap.colorMode = r.colorMode;
  if (['ko', 'en'].includes(r?.language)) snap.language = r.language;
  if (['roomy', 'normal', 'compact'].includes(r?.densityFirst)) snap.densityFirst = r.densityFirst;
  if ([2, 3].includes(Number(r?.columnsFirst))) snap.columnsFirst = Number(r.columnsFirst);
  if (['roomy', 'normal', 'compact'].includes(r?.densityRest)) snap.densityRest = r.densityRest;
  if ([2, 3].includes(Number(r?.columnsRest))) snap.columnsRest = Number(r.columnsRest);
  if (hasTemplate(r?.templateFirst)) snap.templateFirst = r.templateFirst;
  if (hasTemplate(r?.templateRest)) snap.templateRest = r.templateRest;
  if (Array.isArray(r?.pageLayouts) && r.pageLayouts.length > 0) {
    snap.pageLayouts = pageLayoutsOf(r);
  }
  if (typeof r?.publisher === 'string') snap.publisher = r.publisher.slice(0, 60);
  if (typeof r?.editorName === 'string') snap.editorName = r.editorName.slice(0, 40);
  if (typeof r?.editorNote === 'string') snap.editorNote = r.editorNote.slice(0, 1000);
  Object.assign(snap, designOf(r));
  return snap;
};
const publishedOf = (room) => asArray(room?.publishedIssues)
  .filter((r) => r && typeof r === 'object' && r.issue != null)
  .map((r) => ({
    issue: String(r.issue),
    date: String(r.date || ''),
    ...snapshotOf(r),
    ...(isPubId(r.pubId) ? { pubId: r.pubId } : {}),
    ...(r.hasSnapshot === true ? { hasSnapshot: true } : {}),
    ...(r.publicHidden === true ? { publicHidden: true } : {}),
    ...(Number.isFinite(Number(r.views)) ? { views: Math.max(0, Number(r.views)) } : {}),
  }))
  .sort((x, y) => Number(x.issue) - Number(y.issue));

// 발행 스냅샷 분리: 로고(최대 180,000자)와 지면 요소는 호마다
// publishedIssues에 복사하면 기자실 문서가 1MiB 한도에 닿아 발행·설정
// 저장이 막힌다. 큰 값은 rooms/{code}/issueSnapshots/{호수} 문서에 따로
// 저장하고, publishedIssues 기록에는 가벼운 값만 남긴다(hasSnapshot 표시).
// 스냅샷 문서 쓰기가 거부되면(규칙 게시 전) 예전처럼 기록에 전부 남긴다.
const slimPublishedRecord = (rec) => {
  const { mastheadLogo, elements, views, ...rest } = rec;
  return { ...rest, hasSnapshot: true };
};
const issueSnapshotRef = (code, issue) =>
  doc(db, 'rooms', code, 'issueSnapshots', String(issue));
async function writeIssueSnapshot(code, record) {
  await setDoc(issueSnapshotRef(code, record.issue), {
    ...snapshotOf(record),
    issue: String(record.issue), date: String(record.date || ''),
    ...(isPubId(record.pubId) ? { pubId: record.pubId } : {}),
  });
}
// 발행 스냅샷 문서를 읽는다. 문서가 없으면 null.
// 로고·요소를 분리 저장한 호(hasSnapshot)인데 읽기에 실패하면 오류를 던진다.
// 실패를 '없음'으로 넘기면 빈 로고·요소가 스냅샷과 학부모 공개본을 덮어쓴다.
async function readIssueSnapshot(code, issue, hasSnapshot) {
  try {
    const snap = await getDoc(issueSnapshotRef(code, issue));
    return snap.exists() ? snapshotOf(snap.data()) : null;
  } catch {
    if (!hasSnapshot) return null; // 분리 저장 전 기록: 기록에 값이 다 있다
    throw new Error(`제${issue}호의 로고·지면 요소를 읽지 못했어요. 인터넷 연결을 확인하고 다시 해 주세요.`);
  }
}
// 기록에 로고·요소가 빠져 있으면 스냅샷 문서에서 읽어 합친다.
async function withIssueSnapshot(code, rec) {
  if (!rec || (rec.mastheadLogo && rec.elements?.length)) return rec;
  const snap = await readIssueSnapshot(code, rec.issue, rec.hasSnapshot);
  return snap ? { ...rec, ...snap } : rec;
}
// 기사 삭제 때 교사 메모(comments)도 함께 지운다. 남기면 규칙상
// 나중에 지울 수도 없는 고아 문서가 된다.
async function deleteArticleComments(code, articleId) {
  const snap = await getDocs(
    collection(db, 'rooms', code, 'articles', articleId, 'comments'));
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = writeBatch(db);
    snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

// 신문 설정(지면 스타일·컬러·언어·발행 정보·기사 접수). 옛 기자실에는 필드가
// 없으므로 기본값으로 정규화한다. 기사 마감은 삭제 때 쓰는 status:'closed'와
// 섞이지 않게 acceptingArticles 필드로 따로 둔다.
const SHEET_STYLES = [
  ['classic', '클래식', '명조 제목'],
  ['modern', '모던', '고딕 제목'],
  ['times', 'Times', '블랙레터 제호'],
];
const sizeOf = (v) => (['A2', 'A3', 'A4'].includes(v) ? v : 'A3');
const settingsOf = (room) => {
  const pageLayouts = pageLayoutsOf(room);
  const first = pageLayouts[0];
  const rest = pageLayouts[1] || first;
  return {
    sheetStyle: ['classic', 'modern', 'times'].includes(room?.sheetStyle)
      ? room.sheetStyle : 'classic',
    colorMode: room?.colorMode === 'mono' ? 'mono' : 'color',
    language: room?.language === 'en' ? 'en' : 'ko',
    publisher: textOf(room?.publisher).slice(0, 60),
    editorName: textOf(room?.editorName).slice(0, 40),
    editorNote: textOf(room?.editorNote).slice(0, 1000),
    acceptingArticles: room?.acceptingArticles !== false,
    pageLayouts,
    // 옛 필드는 면별 배열에서 파생해 함께 저장한다(규칙 게시 전 폴백·구형 호환).
    densityFirst: first.density, columnsFirst: columnsOf(first.columns),
    densityRest: rest.density, columnsRest: columnsOf(rest.columns),
    templateFirst: first.template, templateRest: rest.template,
    ...designOf(room),
  };
};
// 참여번호: 선생님이 직접 정한다(영어·한글·숫자·특수기호 혼합, 공백 없이 4~20자).
// 기자실 문서 ID(내부 번호)와 분리해 joinCodes 매핑으로 조회하므로, 참여번호를
// 바꿔도 기자실 문서·기사는 그대로고 매핑 교체만으로 옛 번호가 즉시 무효가 된다.
const normalizeJoinCode = (v) => String(v ?? '').trim();
const validJoinCode = (v) => {
  const code = normalizeJoinCode(v);
  const len = [...code].length;
  return len >= 4 && len <= 20 && !/\s/.test(code);
};
const joinCodeOf = (room) => (validJoinCode(room?.joinCode)
  ? normalizeJoinCode(room.joinCode) : '');
// 매핑 문서 ID: 한글·특수기호(/ 등)가 문서 ID에 직접 들어가지 않게 인코딩하고,
// Firestore 예약 패턴(__이름__)과 겹치지 않게 접두사를 붙인다.
const joinCodeDocId = (code) => `jc-${encodeURIComponent(normalizeJoinCode(code))}`;
// 참여 링크(?code=)에서 참여번호를 읽는다. 옛 숫자 코드 링크도 그대로 받는다.
const paramCode = (v) => (validJoinCode(v) ? normalizeJoinCode(v) : '');

// 참여번호 설정/변경: 중복 검사와 매핑 교체, 기자실 문서 joinCode 기록을
// 한 트랜잭션으로 처리한다. 다른 기자실이 쓰는 번호면 'join-code-duplicate' 오류.
async function setRoomJoinCode({ roomId, ownerUid, nextCode, prevCode }) {
  const next = normalizeJoinCode(nextCode);
  const prev = normalizeJoinCode(prevCode);
  const nextRef = doc(db, 'joinCodes', joinCodeDocId(next));
  const prevRef = prev && prev !== next ? doc(db, 'joinCodes', joinCodeDocId(prev)) : null;
  await runTransaction(db, async (tx) => {
    const nextSnap = await tx.get(nextRef);
    if (nextSnap.exists() && nextSnap.data().roomId !== roomId) {
      const err = new Error('join-code-duplicate');
      err.code = 'join-code-duplicate';
      throw err;
    }
    const prevSnap = prevRef ? await tx.get(prevRef) : null;
    if (prevSnap?.exists() && prevSnap.data().roomId === roomId) tx.delete(prevRef);
    tx.set(nextRef, {
      roomId, ownerUid, joinCode: next, updatedAt: serverTimestamp(),
    });
    tx.update(doc(db, 'rooms', roomId), { joinCode: next, teacherProof: deleteField() });
  });
  return next;
}

// 학생 입장: 참여번호 매핑으로 기자실을 찾고, 입장 기록(members/{내 uid})을
// 남긴 뒤 기자실을 읽는다. 번호와 이름(명단)은 규칙이 확인하고, 기자실 읽기와
// 기사 제출은 기록의 번호가 지금 참여번호와 같을 때만 허용된다. 그래서
// 참여번호를 바꾸면 옛 번호로 들어온 사람의 접근이 모두 끊긴다.
// 옛 숫자 기자실 번호로는 들어가지 않는다(옛 코드 방식 폐기).
async function joinRoomAsStudent(input, name) {
  const code = normalizeJoinCode(input);
  const uid = await ensureAnonymousAuth();
  if (!uid) {
    const err = new Error('join-no-auth');
    err.code = 'join-no-auth';
    throw err;
  }
  let mapping = null;
  try {
    const snap = await getDoc(doc(db, 'joinCodes', joinCodeDocId(code)));
    if (snap.exists()) mapping = snap.data();
  } catch (e) {
    if (e?.code !== 'permission-denied') throw e;
    // 새 규칙 게시 전에는 매핑 조회가 막힌다. 참여번호를 설정할 수도
    // 없으므로, 규칙 게시 후 다시 시도하게 안내한다.
    const err = new Error('join-code-rules');
    err.code = 'join-code-rules';
    throw err;
  }
  if (!mapping?.roomId) return null;
  try {
    await setDoc(doc(db, 'rooms', mapping.roomId, 'members', uid),
      { joinCode: code, name, joinedAt: serverTimestamp() });
  } catch (e) {
    if (e?.code !== 'permission-denied') throw e;
    const err = new Error('join-denied');
    err.code = 'join-denied';
    throw err;
  }
  const snap = await getDoc(doc(db, 'rooms', mapping.roomId));
  if (!snap.exists()) return null;
  const data = snap.data();
  // 참여번호가 바뀐 뒤 남은 매핑이면 옛 번호로 들어가지 못하게 한다.
  if (joinCodeOf(data) !== code) return null;
  return { code: mapping.roomId, ...data };
}
function urlParam(name) {
  try { return new URLSearchParams(window.location.search).get(name) || ''; }
  catch { return ''; }
}
// 인쇄 용지 크기: A2는 크롬이 이름으로 못 알아들어 mm로 직접 지정한다.
const pageSizeCss = (size) => (size === 'A2' ? '420mm 594mm' : `${size} portrait`);
// 지금 호수가 이미 발행한 호와 겹친 기자실(예전 버전에서 생길 수 있었다)은
// 호수를 바꿀 때 발행했던 기사까지 딸려 가면 안 된다. 옮겨도 되는 기사만
// 고르는 함수를 돌려주고, 겹치지 않은 보통 기자실이면 null이다.
async function unpublishedArticleFilter(room, issue) {
  const rec = publishedOf(room).find((r) => r.issue === String(issue));
  if (!rec) return null;
  const notApproved = (d) => d.data().status !== 'approved';
  if (!isPubId(rec.pubId)) return notApproved;
  let snap;
  try {
    snap = await getDocs(collection(db, 'publicIssues', rec.pubId, 'articles'));
  } catch (e) {
    // 옛 방식으로 공개 중단해 공개본이 지워진 호는 규칙이 읽기를 거부한다.
    if (e?.code === 'permission-denied') return notApproved;
    throw e;
  }
  const ids = new Set(snap.docs.map((d) => d.id));
  return (d) => !ids.has(d.id);
}
// 호수를 바꿀 때 아직 발행 안 한 기사의 issue를 함께 옮겨 고아 기사를 막는다.
async function moveIssueArticles(code, fromIssue, toIssue, noPublished, filter = null) {
  const col = collection(db, 'rooms', code, 'articles');
  const snap = await getDocs(noPublished ? query(col) : query(col, where('issue', '==', fromIssue)));
  const docs = snap.docs.filter((d) => String(d.data().issue ?? fromIssue) === fromIssue
    && (!filter || filter(d)));
  for (let i = 0; i < docs.length; i += 400) {
    const batch = writeBatch(db);
    docs.slice(i, i + 400).forEach((d) => batch.update(d.ref, { issue: toIssue, teacherProof: deleteField() }));
    await batch.commit();
  }
  return docs.length;
}
async function countIssueArticles(code, issue, noPublished, filter = null) {
  const col = collection(db, 'rooms', code, 'articles');
  if (filter) {
    const all = await getDocs(query(col, where('issue', '==', issue)));
    return all.docs.filter(filter).length;
  }
  const snap = await getCountFromServer(noPublished ? query(col) : query(col, where('issue', '==', issue)));
  return snap.data().count;
}
// 공개 중단(ready:false) 문서와 없는 문서는 규칙상 둘 다 읽기 거부로 와서
// 학부모 화면에서 구분할 수 없다. 두 경우를 함께 안내한다.
const PUBLIC_LINK_NOTICE = '지금은 공개가 중단됐거나 주소가 바뀐 신문이에요. 담임 선생님이 새로 보내 주신 링크로 들어와 주세요.';

// 공개 기사 사본 생성: 학생 uid·status·rejectReason·원 order는 제외하고
// 정렬용 순번(0, 1, 2...)만 다시 매긴다.
function buildPublicArticleData(a, orderIdx) {
  const data = {
    type: textOf(a?.type, '학급 소식').slice(0, 20),
    title: textOf(a?.title, '제목 없음').slice(0, 200),
    subtitle: textOf(a?.subtitle).slice(0, 200),
    body: textOf(a?.body).slice(0, 10000),
    useQuote: a?.useQuote === true,
    quote: textOf(a?.quote).slice(0, 120),
    photo: typeof a?.photo === 'string' && a.photo.startsWith('data:image/') ? a.photo : '',
    photoCaption: textOf(a?.photoCaption).slice(0, 200),
    author: textOf(a?.author, '이름 없음').slice(0, 50),
    order: orderIdx,
  };
  if (hasManualPhotoSize(a)) data.photoSize = Math.round(Number(a.photoSize));
  if (hasManualPhotoPos(a)) data.photoPos = a.photoPos;
  data.titleScale = titleScaleOf(a);
  data.articleSpan = articleSpanOf(a);
  const ps = photoStyleOf(a);
  data.photoCropX = ps.cropX; data.photoCropY = ps.cropY;
  data.photoCropZoom = ps.cropZoom; data.photoRadius = ps.radius;
  data.photoFilter = ps.filter;
  return data;
}

// Firestore 배치 요청 크기 한도(10MiB)를 넘지 않게 기사 목록을 청크로 나눈다.
// 사진(최대 750KB/건)이 20건 이상이어도 안전하게 분할 쓰기한다.
function chunkPublicArticles(items, maxBytes = 3500000, maxCount = 20) {
  const chunks = [];
  let cur = [];
  let bytes = 0;
  for (const item of items) {
    const size = JSON.stringify(item.data).length + 512;
    if (cur.length > 0 && (cur.length >= maxCount || bytes + size > maxBytes)) {
      chunks.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(item);
    bytes += size;
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

// 학부모 공개본(publicIssues/{pubId} + 하위 articles) 분할 발행·교정 재발행.
// 1) ready:false로 문서 생성/전환(분할 쓰기 중간 상태 노출 차단)
// 2) 기존 공개본 교정 재발행이면 빠진 하위 기사 먼저 삭제
// 3) 승인 기사 청크 분할 쓰기
// 4) ready:true 전환
async function writePublicIssueSnapshot({
  ownerUid, record, approvedArticles, existingPubId = '', keepHidden = false,
}) {
  const pubRef = isPubId(existingPubId)
    ? doc(db, 'publicIssues', existingPubId)
    : doc(collection(db, 'publicIssues'));
  const pubId = pubRef.id;
  let preservedViews = 0;
  if (isPubId(existingPubId)) {
    try {
      const old = await getDoc(pubRef);
      if (old.exists()) preservedViews = Math.max(0, Number(old.data().views) || 0);
    } catch { /* 조회수 보존 실패해도 재발행은 계속 */ }
  }
  const pubMeta = {
    ownerUid,
    issue: String(record.issue),
    date: textOf(record.date || todaySeoul()),
    name: textOf(record.name, '우리반 신문').trim().slice(0, 40) || '우리반 신문',
    size: sizeOf(record.size),
    sheetStyle: ['classic', 'modern', 'times'].includes(record.sheetStyle)
      ? record.sheetStyle : 'classic',
    colorMode: record.colorMode === 'mono' ? 'mono' : 'color',
    language: record.language === 'en' ? 'en' : 'ko',
    publisher: textOf(record.publisher).slice(0, 60),
    editorName: textOf(record.editorName).slice(0, 40),
    editorNote: textOf(record.editorNote).slice(0, 1000),
    densityFirst: densityOf(record.densityFirst),
    columnsFirst: columnsOf(record.columnsFirst),
    densityRest: densityOf(record.densityRest),
    columnsRest: columnsOf(record.columnsRest),
    templateFirst: hasTemplate(record.templateFirst) ? record.templateFirst : 'classic',
    templateRest: hasTemplate(record.templateRest) ? record.templateRest : 'classic',
    pageLayouts: pageLayoutsOf(record),
    ...designOf(record),
    views: preservedViews,
    ready: false,
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(pubRef, pubMeta);
  } catch (e) {
    // 레이아웃 필드 규칙 게시 전이면 공개본 쓰기가 거부된다.
    // 레이아웃만 빼고 다시 써서 발행 자체는 막히지 않게 한다(기본 배치).
    if (e?.code !== 'permission-denied') throw e;
    // 면 채우기 필드만 새 규칙이 필요한 경우: 그것만 빼고 다시 쓴다.
    try {
      const { pageFill, ...noFillMeta } = pubMeta;
      await setDoc(pubRef, noFillMeta);
    } catch {
      const {
        densityFirst, columnsFirst, densityRest, columnsRest,
        templateFirst, templateRest, pageLayouts, theme, mastheadFont,
        mastheadScale, mastheadColor, mastheadLogo, showHeaderFooter,
        elements, pageFill, views, ...restMeta
      } = pubMeta;
      await setDoc(pubRef, restMeta);
    }
  }

  const sorted = [...(Array.isArray(approvedArticles) ? approvedArticles : [])].sort(byOrder);
  const nextIds = new Set(sorted.map((a) => a.id));

  if (isPubId(existingPubId)) {
    const existingSnap = await getDocs(collection(db, 'publicIssues', pubId, 'articles'));
    const stale = existingSnap.docs.filter((d) => !nextIds.has(d.id));
    for (let i = 0; i < stale.length; i += 400) {
      const batch = writeBatch(db);
      stale.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  }

  const prepared = sorted.map((a, idx) => ({ id: a.id, data: buildPublicArticleData(a, idx) }));
  const writeChunks = async (items) => {
    for (const chunk of chunkPublicArticles(items)) {
      const batch = writeBatch(db);
      chunk.forEach(({ id, data }) => {
        batch.set(doc(db, 'publicIssues', pubId, 'articles', id), data);
      });
      await batch.commit();
    }
  };
  try {
    await writeChunks(prepared);
  } catch (e) {
    // 사진 위치(photoPos) 규칙 게시 전이면 공개본 쓰기가 거부된다.
    // 위치만 빼고 다시 써서 발행 자체는 막히지 않게 한다(기본 배치로 나간다).
    if (e?.code !== 'permission-denied') throw e;
    await writeChunks(prepared.map(({ id, data }) => {
      const {
        photoPos, titleScale, articleSpan, photoCropX, photoCropY,
        photoCropZoom, photoRadius, photoFilter, ...rest
      } = data;
      return { id, data: rest };
    }));
  }

  // 공개 중단 상태의 호를 고쳐 다시 쓸 때는 ready:false를 유지해
  // 학부모 링크가 저절로 다시 열리지 않게 한다(조회수는 위에서 보존).
  await updateDoc(pubRef, { ready: !keepHidden, updatedAt: serverTimestamp() });
  return pubId;
}

// 공개 중단: 문서를 지우지 않고 ready:false로 링크만 막는다.
// 조회수(views)가 보존돼 다시 공개해도 0부터 시작하지 않고,
// 나중에 호·기자실을 지울 때도 하위 기사 조회가 정상 동작한다.
// 이미 지워진 옛 공개본(not-found)은 중단된 것으로 본다.
// ready 전환이 거부되면(규칙 게시 전 등) 예전처럼 삭제해 링크를 막는다.
async function hidePublicIssueDocs(pubId) {
  if (!isPubId(pubId)) return;
  try {
    await updateDoc(doc(db, 'publicIssues', pubId),
      { ready: false, updatedAt: serverTimestamp() });
  } catch (e) {
    if (e?.code === 'not-found') return; // 이미 없음 = 링크도 없음
    await deletePublicIssueDocs(pubId);
  }
}

// 공개본 문서와 하위 기사를 모두 삭제한다(발행호 삭제·기자실 삭제 공용).
// 먼저 ready:false로 링크를 막고 지운다. 실패를 삼키지 않고 위로 던져,
// 학부모 링크가 계속 열리는데 화면만 "공개 중단"으로 보이는 일이 없게 한다.
// 부모 문서가 이미 없으면(옛 방식 공개 중단) 하위 목록 조회가 규칙에서
// 거부되므로, 없음으로 확인되면 정리된 것으로 본다.
async function deletePublicIssueDocs(pubId) {
  if (!isPubId(pubId)) return;
  const pubRef = doc(db, 'publicIssues', pubId);
  try {
    const snap = await getDoc(pubRef);
    if (!snap.exists()) return; // 이미 없음
  } catch (e) {
    // 없는 문서는 규칙상 permission-denied로 올 수 있다(resource가 null).
    // ready:false인 남의 문서도 같은 오류지만 링크는 이미 막힌 상태다.
    if (e?.code === 'permission-denied') return;
    throw e;
  }
  let readyError = null;
  try {
    await updateDoc(pubRef, { ready: false, updatedAt: serverTimestamp() });
  } catch (e) {
    if (e?.code === 'not-found') return; // 이미 없음
    // 규칙 게시 전 등으로 ready 전환이 거부돼도 삭제 자체는 시도한다.
    readyError = e;
  }
  const snap = await getDocs(collection(db, 'publicIssues', pubId, 'articles'));
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = writeBatch(db);
    snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  try {
    await deleteDoc(pubRef);
  } catch (e) {
    if (e?.code !== 'not-found') throw readyError || e;
  }
}

async function fetchIssueApprovedArticles(code, issue, noPublished = false) {
  const col = collection(db, 'rooms', code, 'articles');
  const q = noPublished
    ? query(col, where('status', '==', 'approved'))
    : query(col, where('issue', '==', String(issue)), where('status', '==', 'approved'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((a) => String(a.issue ?? issue) === String(issue))
    .sort(byOrder);
}

// 현재 호 발행 공통 흐름: 미리보기에서만 실행한다.
// 검토 중 기사 경고와 확인 창을 거치고, publicIssues 공개본을 분할 생성한 뒤
// 기자실 문서에 pubId를 포함한 발행 기록을 남기고 다음 호를 연다.
// 취소·호수 오류면 null, 성공하면 { record, data }를 돌려준다.
async function publishIssue(room, articles, ownerUid, showToast) {
  const currentIssue = String(room.issue);
  if (!validIssueInput(currentIssue) || Number(currentIssue) >= 999) {
    showToast('현재 호수가 올바르지 않아요. 기자실 목록에서 기자실 정보의 호수를 1~998 숫자로 고쳐 주세요.');
    return null;
  }
  const nextIssue = nextOpenIssue(currentIssue, publishedOf(room));
  if (!nextIssue) {
    showToast('다음에 쓸 수 있는 호수가 없어요. 신문 설정에서 호수를 바꿔 주세요.');
    return null;
  }
  // 같은 호수를 두 번 발행하면 옛 학부모 링크가 기록에서 빠져 공개를 중단할 수 없다.
  if (publishedOf(room).some((r) => r.issue === currentIssue)) {
    showToast(`제${currentIssue}호는 이미 발행한 호예요. 신문 설정에서 호수를 제${nextIssue}호로 바꾼 뒤 발행해 주세요.`);
    return null;
  }
  const approvedArticles = (articles || []).filter(
    (a) => issueOf(a, room) === currentIssue && a.status === 'approved').sort(byOrder);
  const pendingCount = (articles || []).filter(
    (a) => issueOf(a, room) === currentIssue && a.status === 'pending').length;
  const warn = pendingCount > 0
    ? `\n검토 중 기사 ${pendingCount}건은 제${currentIssue}호에 남고 다음 호 지면에는 나오지 않아요.`
    : '';
  if (!confirm(`승인 기사 ${approvedArticles.length}건으로 제${currentIssue}호를 발행하고 제${nextIssue}호를 시작할까요?${warn}`)) return null;
  const snapSettings = settingsOf(room);
  const baseRecord = {
    issue: currentIssue, date: room.date,
    name: textOf(room.name).trim().slice(0, 40), size: sizeOf(room.size),
    sheetStyle: snapSettings.sheetStyle, colorMode: snapSettings.colorMode,
    language: snapSettings.language, publisher: snapSettings.publisher,
    editorName: snapSettings.editorName, editorNote: snapSettings.editorNote,
    densityFirst: snapSettings.densityFirst, columnsFirst: snapSettings.columnsFirst,
    densityRest: snapSettings.densityRest, columnsRest: snapSettings.columnsRest,
    templateFirst: snapSettings.templateFirst, templateRest: snapSettings.templateRest,
    pageLayouts: snapSettings.pageLayouts,
    theme: snapSettings.theme, mastheadFont: snapSettings.mastheadFont,
    mastheadScale: snapSettings.mastheadScale, mastheadColor: snapSettings.mastheadColor,
    mastheadLogo: snapSettings.mastheadLogo,
    showHeaderFooter: snapSettings.showHeaderFooter, elements: snapSettings.elements,
    pageFill: snapSettings.pageFill,
  };
  const pubId = await writePublicIssueSnapshot({
    ownerUid,
    record: baseRecord,
    approvedArticles,
  });
  const fullRecord = { ...baseRecord, pubId };
  // 큰 스냅샷(로고·요소)은 하위 문서에 저장하고 기록은 가볍게 남긴다.
  // 스냅샷 쓰기가 거부되면(규칙 게시 전) 예전처럼 기록에 전부 남긴다.
  let record = fullRecord;
  let snapshotStored = false;
  try {
    await writeIssueSnapshot(room.code, fullRecord);
    record = slimPublishedRecord(fullRecord);
    snapshotStored = true;
  } catch { /* 규칙 게시 전 폴백: 기록에 스냅샷 포함 */ }
  const data = {
    publishedIssues: [
      ...publishedOf(room).filter((r) => String(r.issue) !== currentIssue)
        .map((r) => (r.hasSnapshot ? slimPublishedRecord(r) : r)),
      record,
    ],
    issue: nextIssue, date: todaySeoul(),
  };
  try {
    // issue 필드 없는 옛 기사 귀속과 기자실 문서 발행을 한 배치로 원자적으로 쓴다.
    const legacy = (articles || []).filter((x) => x.issue == null);
    for (let i = 0; i < legacy.length; i += 400) {
      const batch = writeBatch(db);
      legacy.slice(i, i + 400).forEach((a) => batch.update(
        doc(db, 'rooms', room.code, 'articles', a.id),
        { issue: currentIssue, teacherProof: deleteField() }));
      if (i + 400 >= legacy.length) {
        batch.update(doc(db, 'rooms', room.code), { ...data, teacherProof: deleteField() });
      }
      await batch.commit();
    }
    if (legacy.length === 0) {
      const batch = writeBatch(db);
      batch.update(doc(db, 'rooms', room.code), { ...data, teacherProof: deleteField() });
      await batch.commit();
    }
  } catch (e) {
    // 기자실 기록이 실패하면 먼저 만든 공개본·스냅샷이 고아로 남지 않게 치운다.
    try { await deletePublicIssueDocs(pubId); } catch { /* 정리 실패해도 원래 오류를 알린다 */ }
    if (snapshotStored) {
      try { await deleteDoc(issueSnapshotRef(room.code, currentIssue)); } catch { /* 무시 */ }
    }
    throw e;
  }
  return { record: fullRecord, data };
}
// 인용구는 선택 옵션이다. "인용구 넣기"를 체크(useQuote=true)했을 때만
// 입력란·미리보기·지면에 나오고, 자동 발췌도 그때만 한다.
// 옛 기사(useQuote 없음)는 직접 입력한 인용구만 보여 주고 자동 발췌는 하지 않는다.
const quoteOf = (a) => {
  const q = textOf(a?.quote).trim();
  if (a?.useQuote === false) return '';
  if (q) return q.slice(0, 120);
  if (a?.useQuote !== true) return '';
  const body = textOf(a?.body).trim();
  if (!body) return '';
  const first = body.split(/(?<=[.!?。])\s+/)[0].trim();
  return first.length > 60 ? `${first.slice(0, 60).trim()}…` : first;
};
const quoteEnabledOf = (a) => a?.useQuote === true
  || (a?.useQuote === undefined && textOf(a?.quote).trim() !== '');
// 호수 입력 검증: 1~999 숫자만 허용한다(NaN호 방지).
const validIssueInput = (v) => /^[1-9]\d{0,2}$/.test(String(v ?? '').trim());
// 학생 화면 오류는 원시 메시지 대신 조치 문구로 보여 준다.
function studentError(e, sentence) {
  if (e?.code === 'permission-denied') {
    return `${sentence} 참여번호와 이름을 확인하고, 그래도 안 되면 선생님께 알려 주세요.`;
  }
  if (e?.code === 'unavailable' || /network|offline/i.test(e?.message || '')) {
    return '인터넷 연결이 불안정해요. 와이파이를 확인하고 다시 눌러 주세요.';
  }
  return `${sentence} 잠시 뒤 다시 해 보고, 계속 안 되면 선생님께 알려 주세요.`;
}

// 렌더 중 예외가 나도 칠판 배경만 남는 빈 화면이 되지 않게 안내를 띄운다.
export class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.error('화면 오류:', error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="card narrow">
        <h2>화면을 여는 중 문제가 생겼어요</h2>
        <p>새로고침하면 대부분 해결돼요. 계속 이 화면이 나오면 아래 오류 내용을 선생님께 알려 주세요.</p>
        <button className="primary" onClick={() => window.location.reload()}>새로고침하기</button>
        <details>
          <summary>오류 내용 보기 (선생님께 보여 주세요)</summary>
          <p className="hint">{String(this.state.error?.message || this.state.error)}</p>
        </details>
      </main>
    );
  }
}

const session = {
  get(k) { try { return sessionStorage.getItem(`cn-${k}`) || ''; } catch { return ''; } },
  set(k, v) { try { v ? sessionStorage.setItem(`cn-${k}`, v) : sessionStorage.removeItem(`cn-${k}`); } catch {} },
};

// 구글 로그인 오류를 선생님이 바로 조치할 수 있는 문구로 바꾼다.
function googleLoginError(e) {
  switch (e?.code) {
    case 'auth/operation-not-allowed':
      return '아직 구글 로그인이 켜져 있지 않아요. Firebase 콘솔 → Authentication → 로그인 방법에서 Google을 활성화해 주세요.';
    case 'auth/unauthorized-domain':
      return '이 주소가 승인된 도메인에 없어요. Firebase 콘솔 → Authentication → 설정 → 승인된 도메인에 venushoon.github.io를 추가해 주세요.';
    case 'auth/popup-blocked':
      return '로그인 창이 막혔어요. 브라우저에서 팝업을 허용하고 다시 눌러 주세요. 모바일에서는 Chrome으로 열어 보세요.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return '로그인 창이 닫혔어요. 다시 눌러 구글 계정을 골라 주세요.';
    case 'auth/network-request-failed':
      return '연결이 불안정해요. 인터넷 연결을 확인하고 다시 시도해 주세요.';
    default:
      return `구글 로그인 실패: ${e?.message || e}`;
  }
}

function GoogleButton({ busy, onClick }) {
  return (
    <button type="button" className="google-btn" disabled={busy} onClick={onClick}>
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/>
        <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>
        <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/>
        <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/>
      </svg>
      Google 계정으로 로그인
    </button>
  );
}

// 내 기자실 목록: 구글 uid(ownerUid)로만 조회한다. 옛 기자실 번호 입장이나
// 기억한 기자실 폴백은 없다. 선생님은 구글 로그인 내 기자실 목록으로만 들어간다.
// 기자실 카드에서 발행 목록(현재 호 + 발행 완료 호)을 보고, 기자실 정보 수정과
// 잘못 만든 기자실 삭제까지 할 수 있다. 참여번호는 편집실 참여 안내에서 바꾼다.
function MyRooms({ authUser, showToast, onEnter, onDeleted, currentCode = '', onRoomsLoaded, onCreate, autoEnterSingle = false }) {
  const [rooms, setRooms] = useState(null); // null=불러오는 중
  const [listError, setListError] = useState('');
  const [busyCode, setBusyCode] = useState('');
  const [editingCode, setEditingCode] = useState('');
  const [editForm, setEditForm] = useState(null);
  const [deletingCode, setDeletingCode] = useState('');
  const [confirmName, setConfirmName] = useState('');
  const uid = authUser?.uid;

  useEffect(() => {
    if (!uid) return;
    let alive = true;
    getDocs(query(collection(db, 'rooms'), where('ownerUid', '==', uid)))
      .then((snap) => {
        if (!alive) return;
        const list = snap.docs.map((d) => ({ code: d.id, ...d.data() }))
          .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
        setRooms(list);
        onRoomsLoaded?.(list.length);
        setListError('');
        // 기자실이 하나뿐이면 선택 화면 없이 바로 그 기자실 신문 목록으로 들어간다.
        if (autoEnterSingle && list.length === 1) onEnter(list[0].code, list[0]);
      })
      .catch((e) => {
        if (!alive) return;
        setRooms([]);
        onRoomsLoaded?.(0);
        setListError(e?.code === 'permission-denied'
          ? '내 기자실 목록을 불러올 수 없어요. 구글 로그인 계정을 확인하고 새로고침해 주세요.'
          : `내 기자실 목록 불러오기 실패: ${e.message}`);
      });
    return () => { alive = false; };
  }, [uid, onRoomsLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const startEdit = (r) => {
    setDeletingCode(''); setConfirmName('');
    setEditingCode(r.code);
    setEditForm({
      name: r.name || '', size: r.size || 'A3',
      issue: String(r.issue || '1'), date: r.date || todaySeoul(),
    });
  };

  const saveEdit = async (r) => {
    const name = editForm.name.trim();
    const issue = editForm.issue.trim();
    const currentIssue = String(r.issue ?? '1');
    if (!name || name.length > 40) { showToast('신문 이름은 1~40자로 입력해 주세요.'); return; }
    if (!validIssueInput(issue)) { showToast('호수는 1~999 숫자로 입력해 주세요.'); return; }
    if (!editForm.date) { showToast('날짜를 골라 주세요.'); return; }
    // 이미 발행한 호수로 바꾸면 그 호 기사와 섞이므로 막는다.
    if (issue !== currentIssue
      && publishedOf(r).some((rec) => rec.issue === issue)) {
      showToast(`제${issue}호는 이미 발행한 호예요. 발행한 호수와 겹치지 않게 해 주세요.`);
      return;
    }
    const data = { name, size: editForm.size, issue, date: editForm.date };
    setBusyCode(r.code);
    try {
      // 호수를 바꾸면 지금 호 기사를 새 호수로 함께 옮긴다(고아 기사 방지).
      if (issue !== currentIssue) {
        const noPublished = publishedOf(r).length === 0;
        const filter = await unpublishedArticleFilter(r, currentIssue);
        const n = await countIssueArticles(r.code, currentIssue, noPublished, filter);
        if (n > 0 && !confirm(
          `제${currentIssue}호 기사 ${n}건을 제${issue}호로 함께 옮겨요. `
          + '발행으로 호수를 올리는 게 안전해요. 그래도 바꿀까요?')) {
          return;
        }
        await moveIssueArticles(r.code, currentIssue, issue, noPublished, filter);
      }
      // 옛 teacherProof 필드가 남아 있으면 규칙이 거부하므로 함께 지운다.
      await updateDoc(doc(db, 'rooms', r.code), { ...data, teacherProof: deleteField() });
      setRooms((list) => list.map((x) => (x.code === r.code ? { ...x, ...data } : x)));
      setEditingCode(''); setEditForm(null);
      showToast(`'${name}' 기자실 정보를 수정했어요.`);
    } catch (e) {
      showToast(e?.code === 'permission-denied'
        ? '수정이 거부됐어요. 이 기자실의 주인 계정인지 확인해 주세요.'
        : `기자실 정보 수정 실패: ${e.message}`);
    } finally { setBusyCode(''); }
  };

  // 기자실 삭제: 먼저 기자실을 닫아 새 제출을 막고, 기사(배치) → private 문서 →
  // 기자실 문서 순서로 지운다. 지우는 도중 들어온 기사가 남지 않게 기사
  // 서브컬렉션을 비어 있을 때까지 다시 확인하며 지운다.
  // private 삭제가 거부돼도 기자실 삭제는 계속한다
  // (읽기 차단된 고아 문서만 남고 기자실·기사는 지워진다).
  const deleteRoom = async (r) => {
    if (confirmName.trim() !== r.name) return;
    setBusyCode(r.code);
    try {
      try {
        await updateDoc(doc(db, 'rooms', r.code),
          { status: 'closed', teacherProof: deleteField() });
      } catch { /* 닫기 실패해도 삭제는 계속한다 */ }
      // 공개본·스냅샷 정리를 기사보다 먼저 한다. 여기서 실패하면 기사는
      // 그대로 남아 있어, 기사만 지워진 채 기자실이 남는 일이 없다.
      // 공개 중단 호도 시도한다(ready:false 문서 삭제, 옛 삭제본은 통과).
      for (const rec of publishedOf(r)) {
        if (isPubId(rec.pubId)) await deletePublicIssueDocs(rec.pubId);
        try { await deleteDoc(issueSnapshotRef(r.code, rec.issue)); }
        catch (e) { if (e?.code !== 'not-found') throw e; }
      }
      let deletedArticles = 0;
      for (let round = 0; round < 10; round++) {
        const snap = await getDocs(collection(db, 'rooms', r.code, 'articles'));
        if (snap.empty) break;
        deletedArticles += snap.size;
        // 교사 메모(comments)도 기사와 함께 지운다(고아 문서 방지).
        for (const d of snap.docs) await deleteArticleComments(r.code, d.id);
        for (let i = 0; i < snap.docs.length; i += 400) {
          const batch = writeBatch(db);
          snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
      }
      // 입장 기록에는 학생 이름이 있으므로 함께 지운다.
      const members = await getDocs(collection(db, 'rooms', r.code, 'members'));
      for (let i = 0; i < members.docs.length; i += 400) {
        const batch = writeBatch(db);
        members.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      for (const id of ['teacher', 'claim']) {
        try { await deleteDoc(doc(db, 'rooms', r.code, 'private', id)); }
        catch { /* 읽기 차단된 잔재 문서는 남아도 기자실·기사는 지워진다 */ }
      }
      // 참여번호 매핑도 함께 지워 삭제한 기자실 번호를 다른 기자실이 쓸 수 있게 한다.
      if (joinCodeOf(r)) {
        try { await deleteDoc(doc(db, 'joinCodes', joinCodeDocId(joinCodeOf(r)))); }
        catch { /* 규칙 게시 전이면 매핑이 없으므로 무시 */ }
      }
      await deleteDoc(doc(db, 'rooms', r.code));
      setRooms((list) => list.filter((x) => x.code !== r.code));
      onRoomsLoaded?.(Math.max(0, (rooms?.length || 1) - 1));
      setDeletingCode(''); setConfirmName('');
      onDeleted?.(r.code);
      showToast(`'${r.name}' 기자실과 기사 ${deletedArticles}건을 지웠어요.`);
    } catch (e) {
      showToast(e?.code === 'permission-denied'
        ? `삭제가 거부됐어요. 주인 계정인지, 규칙이 게시됐는지 확인해 주세요. (${e.message})`
        : `기자실 삭제 실패: ${e.message}`);
    } finally { setBusyCode(''); }
  };

  // 기자실 하나뿐이라 바로 들어가는 중에는 선택 목록을 잠깐 보여 주지 않는다.
  const autoEntering = autoEnterSingle && rooms !== null && rooms.length === 1 && !listError;
  return (
    <div className="my-rooms">
      <div className="my-rooms-head">
        <h3>내 기자실</h3>
        {onCreate && !autoEntering && (
          <button type="button" className="my-rooms-create" onClick={onCreate}>
            새 기자실 만들기
          </button>
        )}
      </div>
      {rooms === null && <p className="hint">내 기자실을 불러오는 중이에요…</p>}
      {autoEntering && <p className="hint">기자실을 여는 중이에요…</p>}
      {listError && <p className="hint">{listError}</p>}
      {rooms !== null && !listError && rooms.length === 0 && (
        <p className="hint">아직 만든 기자실이 없어요. 아래에서 새 기자실을 만들어 주세요.</p>
      )}
      {!autoEntering && (rooms || []).map((r) => {
        const published = publishedOf(r);
        const busy = busyCode === r.code;
        return (
          <div key={r.code} className={`my-room-card${r.code === currentCode ? ' current' : ''}`}>
            <div className="my-room-line">
              <strong className="my-room-name" title={r.name}>{r.name}</strong>
              {r.code === currentCode && <span className="badge approved">지금 편집 중</span>}
              <span className="my-room-meta">
                {r.size || 'A3'} · 학생 {studentsOf(r).length}명 · 제{r.issue}호
                {r.date ? ` (${r.date})` : ''}
              </span>
              <div className="my-room-actions">
                <button type="button" className="primary" disabled={busy}
                  title={r.code === currentCode ? '지금 이 기자실 신문 목록으로' : '이 기자실 신문 목록으로'}
                  onClick={() => onEnter(r.code, r)}>신문 목록</button>
                <button type="button" disabled={busy}
                  onClick={() => (editingCode === r.code
                    ? (setEditingCode(''), setEditForm(null)) : startEdit(r))}>
                  {editingCode === r.code ? '수정 닫기' : '정보 수정'}
                </button>
                <button type="button" className="danger" disabled={busy}
                  onClick={() => {
                    setEditingCode(''); setEditForm(null); setConfirmName('');
                    setDeletingCode(deletingCode === r.code ? '' : r.code);
                  }}>
                  {deletingCode === r.code ? '삭제 닫기' : '삭제'}
                </button>
              </div>
            </div>
            {published.length > 0 && (
              <div className="issue-list">
                <span className="issue-list-label">발행한 신문</span>
                {published.map((rec) => (
                  <button key={rec.issue} type="button" className="issue-chip"
                    disabled={busy}
                    onClick={() => onEnter(r.code, r, { archiveIssue: String(rec.issue) })}>
                    제{rec.issue}호{rec.date ? ` · ${rec.date}` : ''}
                  </button>
                ))}
              </div>
            )}
            {editingCode === r.code && editForm && (
              <div className="room-edit-form">
                <label>신문 이름
                  <input value={editForm.name} maxLength={40}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
                </label>
                <div className="row room-edit-row">
                  <label>현재 호수
                    <input value={editForm.issue} inputMode="numeric"
                      onChange={(e) => setEditForm({
                        ...editForm, issue: e.target.value.replace(/\D/g, '').slice(0, 3),
                      })} />
                  </label>
                  <label>날짜
                    <input type="date" value={editForm.date}
                      onChange={(e) => setEditForm({ ...editForm, date: e.target.value })} />
                  </label>
                  <label>지면 크기
                    <select value={editForm.size}
                      onChange={(e) => setEditForm({ ...editForm, size: e.target.value })}>
                      <option value="A2">A2 대판</option>
                      <option value="A3">A3 벽신문</option>
                      <option value="A4">A4</option>
                    </select>
                  </label>
                </div>
                <p className="hint">
                  학생 참여번호는 편집실 참여 안내 메뉴에서 확인하고 바꿀 수 있어요.
                  호수는 발행 버튼으로 올리는 게 안전해요. 여기서 바꾸면 지금 호 기사도
                  새 호수로 함께 옮겨지고, 이미 발행한 호수로는 바꿀 수 없어요.
                </p>
                <div className="my-room-actions">
                  <button type="button" className="primary" disabled={busy}
                    onClick={() => saveEdit(r)}>수정 저장</button>
                  <button type="button" disabled={busy}
                    onClick={() => { setEditingCode(''); setEditForm(null); }}>취소</button>
                </div>
              </div>
            )}
            {deletingCode === r.code && (
              <div className="room-delete-form">
                <p>
                  <strong>'{r.name}'</strong> 기자실을 지우면 발행한 신문 {published.length}호와
                  모든 기사가 함께 사라지고 되돌릴 수 없어요.
                </p>
                <label>확인하려면 신문 이름을 그대로 입력해 주세요
                  <input value={confirmName} placeholder={r.name}
                    onChange={(e) => setConfirmName(e.target.value)} />
                </label>
                <div className="my-room-actions">
                  <button type="button" className="danger" disabled={busy || confirmName.trim() !== r.name}
                    onClick={() => deleteRoom(r)}>
                    {busy ? '지우는 중…' : '기자실과 기사 모두 삭제'}
                  </button>
                  <button type="button" disabled={busy}
                    onClick={() => { setDeletingCode(''); setConfirmName(''); }}>취소</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function App() {
  // 학부모용 발행신문 링크(?view=pubId): 무작위 공개 ID로 publicIssues만 조회한다.
  // 구형 ?view=코드 링크도 rooms를 조회하지 않고 안내 화면으로 끊는다.
  const rawViewParam = urlParam('view').trim();
  const hasViewParam = rawViewParam !== '';
  const publicId = isPubId(rawViewParam) ? rawViewParam : '';
  const joinParamCode = paramCode(urlParam('code'));
  const [view, setView] = useState(hasViewParam ? 'public' : 'home');
  const [room, setRoom] = useState(null); // {code, name, issue, date, size, students, status}
  // 학생 이름·기자실 정보는 저장소에서 복원하지 않는다. 방문할 때마다
  // 참여번호와 이름을 입력해 명단과 일치해야 기사 쓰기로 들어간다.
  const [studentName, setStudentName] = useState('');
  const [authUser, setAuthUser] = useState(null);
  const [toast, setToast] = useState('');
  // 기자실 목록에서 발행한 호를 눌러 들어오면 그 호 지면을 바로 연다.
  const [teacherIntent, setTeacherIntent] = useState(null); // {code, archiveIssue, nonce}
  const [previewNonce, setPreviewNonce] = useState(0);
  // 미리보기를 연 곳(신문 목록/기사 검토)을 기억해 닫으면 그 화면으로 돌아간다.
  const [previewFrom, setPreviewFrom] = useState('papers');
  const [teacherMount, setTeacherMount] = useState(0);
  // 미리보기에서 발행하면 신문 목록으로 돌아가 학부모 링크 패널을 띄운다.
  const [lastPublished, setLastPublished] = useState(null);
  const isTeacherAccount = Boolean(authUser && !authUser.isAnonymous);

  // 로그인 상태를 구독한다. 학부모 공개 화면에서는 로그인 없이 열람한다.
  // 선생님이 로그아웃하면 기자실·기자 이름을 비운다(같은 탭에서 코드 없이 들어가지 않게).
  const wasTeacherRef = useRef(false);
  useEffect(() => watchAuth((user) => {
    const teacher = Boolean(user && !user.isAnonymous);
    if (wasTeacherRef.current && !teacher) {
      setRoom(null); setStudentName(''); setView('home');
      session.set('code', ''); session.set('student', '');
    }
    wasTeacherRef.current = teacher;
    setAuthUser(user);
  }), []);
  useEffect(() => {
    if (!hasViewParam) ensureAnonymousAuth();
  }, [hasViewParam]);

  const toastTimerRef = useRef(null);
  const showToast = (msg) => {
    setToast(msg);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 3500);
  };

  // 옛 버전이 저장한 기자실 코드·학생 이름은 지운다. 새로고침/재방문 시
  // 참여번호 입력 없이 기사 쓰기·미리보기로 들어가지 않게 하기 위해서다.
  // 초안(cn-draft-*)은 그대로 두어 참여번호·이름을 다시 넣으면 이어 쓸 수 있다.
  useEffect(() => {
    session.set('code', '');
    session.set('student', '');
  }, []);

  // 기자실 문서를 구독해 발행(호수 변경)·명단 변경이 열려 있는 화면에도 반영되게 한다.
  // rules에서 rooms get이 signedIn()이므로 인증 완료 후 구독을 시작한다.
  const roomCode = room?.code;
  const studentNameRef = useRef('');
  useEffect(() => { studentNameRef.current = studentName; }, [studentName]);
  useEffect(() => {
    if (hasViewParam || !db || !roomCode) return;
    let alive = true;
    let unsub = () => {};
    ensureAnonymousAuth().then(() => {
      if (!alive) return;
      unsub = onSnapshot(doc(db, 'rooms', roomCode), (snap) => {
        if (snap.exists()) {
          setRoom((r) => (r && r.code === roomCode ? { code: roomCode, ...snap.data() } : r));
        }
      }, (e) => {
        // 선생님이 참여번호를 바꾸면 옛 번호로 들어온 학생의 읽기가 끊긴다.
        // 쓰던 글은 초안으로 남으므로 시작 화면에서 새 번호로 다시 들어온다.
        if (e?.code !== 'permission-denied' || !studentNameRef.current) return;
        setRoom(null); setStudentName(''); setView('home');
        showToast('참여번호가 바뀌었어요. 선생님께 새 번호를 받아 다시 들어와 주세요. 쓰던 글은 그대로 있어요.');
      });
    });
    return () => { alive = false; unsub(); };
  }, [hasViewParam, roomCode]);

  const enterRoom = (code, data, intent) => {
    // 기자실 코드·학생 이름은 메모리에만 둔다(저장하면 다음 방문 때
    // 코드 없이 들어간다). 같은 탭에서 메뉴를 옮기는 동안만 유지된다.
    setStudentName('');
    setRoom({ code, ...data });
    setTeacherIntent(intent?.archiveIssue
      ? { code, archiveIssue: intent.archiveIssue, nonce: Date.now() }
      : null);
  };

  // 목록에서 기자실을 지우면 열려 있던 기자실 상태도 비운다.
  const handleRoomDeleted = (code) => {
    if (room?.code === code) { setRoom(null); setStudentName(''); }
    setTeacherIntent((t) => (t?.code === code ? null : t));
  };

  if (!db) {
    return (
      <div className="page">
        <header className="topbar"><h1>우리반 신문 만들기</h1></header>
        <div className="card setup-card">
          <h2>Firebase 설정이 아직 없어요</h2>
          <p>{initError}</p>
          <ol>
            <li>프로젝트 폴더에 <code>.env.example</code>을 복사해 <code>.env</code>를 만드세요.</li>
            <li>Firebase 콘솔 → 프로젝트 설정 → 내 앱(웹)에서 설정값을 복사해 채우세요.</li>
            <li>Firestore 규칙(<code>firestore.rules</code>)을 콘솔에 게시하세요. 방법은 README에 있어요.</li>
            <li>개발 서버를 다시 시작하세요.</li>
          </ol>
        </div>
      </div>
    );
  }

  return (
    <div className={`page view-${view}${view === 'my' || view === 'guide' ? ' view-write' : ''}`}>
      <header className="topbar no-print">
        <h1>우리반 신문 만들기</h1>
        {view !== 'public' && (
        <nav className={['write', 'my', 'guide'].includes(view) ? 'student-main-nav' : ''}
          aria-label="메인 메뉴">
          <button className={view === 'home' ? 'on' : ''} onClick={() => setView('home')}>시작</button>
          {/* 학생 메인 메뉴: 코드+이름으로 들어온 학생 화면에서는 상단
              메뉴 하나만 둔다(화면 안 중복 탭 없음). 선생님 편집은
              학생에게 보이지 않고, 선생님 편집 진입은 시작 화면에서만. */}
          {['write', 'my', 'guide'].includes(view) ? (
            <>
              <button className={view === 'write' ? 'on' : ''}
                aria-current={view === 'write' ? 'page' : undefined}
                onClick={() => setView('write')}>기사 쓰기</button>
              <button className={view === 'my' ? 'on' : ''}
                aria-current={view === 'my' ? 'page' : undefined}
                onClick={() => setView('my')}>내가 쓴 기사</button>
              <button className={view === 'guide' ? 'on' : ''}
                aria-current={view === 'guide' ? 'page' : undefined}
                onClick={() => setView('guide')}>기사 작성 요령</button>
              {/* 구글 로그인한 선생님이 학생 화면을 확인할 때는 편집실로
                  돌아갈 길을 남긴다. 학생(익명 로그인)에게는 보이지 않는다. */}
              {isTeacherAccount && (
                <button onClick={() => setView('teacher')}>선생님 편집</button>
              )}
            </>
          ) : (
            <>
              <button className={view === 'teacher' ? 'on' : ''} onClick={() => setView('teacher')}>선생님 편집</button>
              {/* 미리보기는 편집실(신문 목록·기사 검토)에서만 연다.
                  상단 메뉴에 '지면 보기'를 따로 두지 않는다. */}
            </>
          )}
        </nav>
        )}
        {room && <span className="room-chip">{room.name} 제{room.issue}호</span>}
        {['write', 'my', 'guide'].includes(view) && studentName && (
          <span className="room-chip student-chip">{studentName} 기자</span>
        )}
        {isTeacherAccount && (
          <span className="room-chip teacher-chip">
            {authUser.displayName || authUser.email} 선생님
          </span>
        )}
      </header>

      {/* 학생 메뉴(기사 쓰기·내가 쓴 기사·요령) 전환 때 작성 상태가 초기화되지 않게 같은 키 */}
      <ErrorBoundary key={`${['my', 'guide'].includes(view) ? 'write' : view}-${room?.code || 'noroom'}`}>
      {view === 'public' && <PublicView pubId={publicId} />}
      {view === 'home' && (
        <Home
          authUser={authUser}
          initialCode={joinParamCode}
          onRoomReady={(code, data, intent) => {
            enterRoom(code, data, intent);
            setView('teacher');
          }}
          onStudentReady={(code, data, name) => {
            enterRoom(code, data);
            setStudentName(name);
            setView('write');
          }}
          showToast={showToast}
          onOpenTeacher={() => setView('teacher')}
        />
      )}
      {['write', 'my', 'guide'].includes(view) && room && studentName && (
        <WriteArticle room={room} studentName={studentName} authUser={authUser}
          tab={view} onTabChange={setView}
          showToast={showToast}
          onRoomChange={(data) => setRoom((r) => ({ ...r, ...data }))}
          onSubmitted={(msg) => showToast(
            msg || '기사를 제출했어요. "내가 쓴 기사" 메뉴에서 확인할 수 있어요.')} />
      )}
      {view === 'teacher' && (
        <Teacher
          key={`${teacherIntent ? `${teacherIntent.code}-${teacherIntent.nonce}` : 'teacher'}-${teacherMount}`}
          room={room} authUser={authUser}
          initialArchive={teacherIntent && room && teacherIntent.code === room.code
            ? teacherIntent.archiveIssue : null}
          onLogin={(code, data, intent) => {
            enterRoom(code, data, intent);
          }}
          onRoomDeleted={handleRoomDeleted}
          onRoomChange={(data) => setRoom((r) => ({ ...r, ...data }))}
          showToast={showToast}
          initialTab={previewFrom} initialLastPublished={lastPublished}
          goPreview={(from) => {
            setPreviewFrom(from === 'articles' ? 'articles' : 'papers');
            setPreviewNonce(Date.now()); setView('preview');
          }}
        />
      )}
      {view === 'preview' && room && (
        <Preview key={previewNonce || 'preview'} room={room} authUser={authUser}
          showToast={showToast}
          onRoomChange={(data) => setRoom((r) => ({ ...r, ...data }))}
          onPublished={(record) => {
            setLastPublished(record); setPreviewFrom('papers');
            setTeacherMount((n) => n + 1); setView('teacher');
          }}
          onClose={() => { setTeacherMount((n) => n + 1); setView('teacher'); }} />
      )}
      </ErrorBoundary>

      {toast && <div className="toast no-print" role="status" aria-live="polite">{toast}</div>}
    </div>
  );
}

/* ---------------- 새 기자실 만들기 (선생님) ---------------- */
// 시작 화면과 기자실 열기 화면(기자실이 없을 때·기자실 삭제 후)에서 함께 쓴다.
function CreateRoomForm({ authUser, showToast, onRoomReady }) {
  const [form, setForm] = useState({
    name: '우리반 신문', issue: '1', date: todaySeoul(), size: 'A3', joinCode: '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const isTeacherAccount = Boolean(authUser && !authUser.isAnonymous);

  const createRoom = async () => {
    if (!isTeacherAccount) {
      showToast('기자실 만들기는 선생님 구글 로그인 후에만 할 수 있어요.');
      return;
    }
    if (!form.name.trim()) {
      showToast('신문 이름을 입력해 주세요.');
      return;
    }
    if (!validIssueInput(form.issue)) {
      showToast('호수는 1~999 숫자로 입력해 주세요.');
      return;
    }
    if (!form.date) {
      showToast('날짜를 골라 주세요.');
      return;
    }
    if (!validJoinCode(form.joinCode)) {
      showToast('학생 참여번호를 공백 없이 4~20자로 입력해 주세요. 영어·한글·숫자·특수기호를 섞을 수 있어요.');
      return;
    }
    setBusy(true);
    try {
      // 참여번호 중복이면 기자실을 만들기 전에 알려 준다. 규칙 게시 전에는
      // 매핑 조회가 막혀 있어 확인을 건너뛰고, 기자실을 만든 뒤 설정 단계에서
      // 다시 안내한다.
      try {
        const dup = await getDoc(doc(db, 'joinCodes', joinCodeDocId(form.joinCode)));
        if (dup.exists()) {
          showToast('그 참여번호는 이미 다른 기자실이 쓰고 있어요. 다른 번호로 정해 주세요.');
          return;
        }
      } catch (e) {
        if (e?.code !== 'permission-denied') throw e;
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeRoomCode(8);
        const roomRef = doc(db, 'rooms', code);
        if ((await getDoc(roomRef)).exists()) continue;
        const data = {
          name: form.name.trim(), issue: form.issue.trim(), date: form.date,
          size: form.size, students: [], status: 'open', createdAt: serverTimestamp(),
          ownerUid: authUser.uid,
        };
        await setDoc(roomRef, data);
        // 참여번호 매핑 등록. 실패해도 기자실은 만들어진 상태로 편집실에 들어가고,
        // 참여 안내 메뉴에서 다시 설정할 수 있게 안내한다.
        try {
          await setRoomJoinCode({
            roomId: code, ownerUid: authUser.uid, nextCode: form.joinCode, prevCode: '',
          });
          showToast('기자실을 만들었어요. 학생들에게 참여번호를 알려 주세요.');
          onRoomReady(code, { ...data, joinCode: normalizeJoinCode(form.joinCode) });
        } catch (e) {
          showToast(e?.code === 'join-code-duplicate'
            ? '기자실은 만들었지만 그 참여번호는 이미 쓰이고 있어요. 참여 안내 메뉴에서 다른 번호로 설정해 주세요.'
            : '기자실은 만들었어요. 참여번호 설정은 새 규칙을 게시한 뒤 참여 안내 메뉴에서 해 주세요.');
          onRoomReady(code, data);
        }
        return;
      }
      showToast('기자실 만들기에 실패했어요. 다시 시도해 주세요.');
    } catch (e) {
      showToast(e?.code === 'permission-denied'
        ? '기자실 만들기가 거부됐어요. 구글 로그인 상태를 확인해 주세요.'
        : `기자실 만들기 실패: ${e.message}`);
    } finally { setBusy(false); }
  };

  return (
    <div className="create-room-form">
      <h3>새 기자실 만들기</h3>
      <label>신문 이름<input value={form.name} maxLength={40} onChange={set('name')} /></label>
      <div className="row">
        <label>호수<input value={form.issue} inputMode="numeric"
          onChange={(e) => setForm({ ...form, issue: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></label>
        <label>날짜<input type="date" value={form.date} onChange={set('date')} /></label>
        <label>지면 크기
          <select value={form.size} onChange={set('size')}>
            <option value="A2">A2 대판</option>
                <option value="A3">A3 벽신문</option>
            <option value="A4">A4</option>
          </select>
        </label>
      </div>
      <label>학생 참여번호
        <input value={form.joinCode} maxLength={20} autoComplete="off"
          placeholder="예: 우리반-신문!2026"
          onChange={(e) => setForm({ ...form, joinCode: e.target.value.replace(/\s/g, '').slice(0, 20) })} />
      </label>
      <button className="primary" disabled={busy} onClick={createRoom}>기자실 만들기</button>
      <p className="hint">
        학생은 이 참여번호와 자기 이름을 입력해 명단과 일치하면 입장해요.
        영어·한글·숫자·특수기호를 섞어 공백 없이 4~20자로 정하고,
        쉽게 맞힐 수 없는 번호로 해 주세요. 나중에 참여 안내 메뉴에서 바꿀 수 있어요.
      </p>
    </div>
  );
}

/* ---------------- 시작 화면 ---------------- */
function Home({ authUser, initialCode, onRoomReady, onStudentReady, showToast, onOpenTeacher }) {
  // 참여번호는 항상 빈칸으로 시작한다. 단, 참여 링크(?code=)로 열었을 때만
  // 입력칸에 채워 두고, 이름까지 입력해야 입장한다. 새로고침해도 기자실·이름은
  // 복원되지 않으므로 다시 입력해야 한다(초안은 입장 후 복원).
  const [joinCode, setJoinCode] = useState(initialCode || '');
  const [joinName, setJoinName] = useState('');
  const [busy, setBusy] = useState(false);
  const isTeacherAccount = Boolean(authUser && !authUser.isAnonymous);

  const googleLogin = async () => {
    setBusy(true);
    try {
      await signInWithGoogle();
      showToast('구글 계정으로 로그인했어요.');
    } catch (e) { showToast(googleLoginError(e)); }
    finally { setBusy(false); }
  };

  const googleLogout = async () => {
    setBusy(true);
    try { await signOutTeacher(); showToast('로그아웃했어요.'); }
    catch (e) { showToast(`로그아웃 실패: ${e.message}`); }
    finally { setBusy(false); }
  };

  // 학생 입장: 참여번호로 기자실을 찾고, 입력한 이름이 선생님 명단과
  // 일치할 때만 입장한다. 명단 목록이나 기자실 목록은 학생에게 보여 주지 않는다.
  const enterStudent = async () => {
    const code = normalizeJoinCode(joinCode);
    const name = joinName.trim().replace(/\s+/g, ' ');
    if (!validJoinCode(code)) {
      showToast('참여번호를 입력해 주세요. 선생님이 알려 준 번호를 그대로 넣어 주세요.');
      return;
    }
    if (!name) { showToast('내 이름을 입력해 주세요.'); return; }
    setBusy(true);
    try {
      const found = await joinRoomAsStudent(code, name);
      if (!found) {
        showToast('그 참여번호의 기자실이 없어요. 참여번호를 다시 확인해 주세요.');
        return;
      }
      onStudentReady(found.code, found, name);
    } catch (e) {
      showToast(e?.code === 'join-code-rules'
        ? '아직 참여번호 입장이 열리지 않았어요. 선생님께 알려 주세요.'
        : e?.code === 'join-denied'
          ? '들어갈 수 없었어요. 선생님 명단에 있는 이름 그대로 넣었는지 확인해 주세요. 그래도 안 되면 선생님께 알려 주세요.'
        : e?.code === 'join-no-auth'
          ? '인터넷 연결이 불안정해요. 와이파이를 확인하고 다시 눌러 주세요.'
        : studentError(e, '입장할 수 없었어요.'));
    }
    finally { setBusy(false); }
  };

  return (
    <>
      <div className="home-hero">
        <p className="hero-title">오늘 우리 반 소식을 신문으로 만들어요</p>
        <p className="hero-sub">학생 기자가 기사를 쓰고, 선생님이 <strong>승인 도장</strong>을 찍으면 벽신문 지면이 완성돼요.</p>
      </div>
      <main className="grid2 home-roles">
      <section className="card role-teacher">
        <p className="role-tag">선생님용</p>
        <h2>기자실 열기</h2>
        {!isTeacherAccount ? (
          <>
            <p className="hint">선생님은 구글 계정으로 로그인해요. 어느 기기에서든 로그인하면 내 기자실이 바로 열리고, 비밀번호는 필요 없어요.</p>
            <GoogleButton busy={busy} onClick={googleLogin} />
          </>
        ) : (
          <>
            <div className="account-row">
              <span>{authUser.displayName || '선생님'} · {authUser.email}</span>
              <button type="button" disabled={busy} onClick={googleLogout}>로그아웃</button>
            </div>
            <button className="primary big" disabled={busy} onClick={onOpenTeacher}>
              기자실 열기
            </button>
            <p className="hint">만든 기자실 목록·전환·수정·삭제는 편집실 왼쪽 "내 기자실" 메뉴에 있어요.</p>
            <CreateRoomForm authUser={authUser} showToast={showToast} onRoomReady={onRoomReady} />
          </>
        )}
      </section>

      <section className="card role-student">
        <p className="role-tag">학생 기자용</p>
        <h2>기자로 참여하기</h2>
        <label htmlFor="student-join-code">참여번호</label>
        <input id="student-join-code" value={joinCode}
          onChange={(e) => setJoinCode(e.target.value.replace(/\s/g, '').slice(0, 20))}
          onKeyDown={(e) => e.key === 'Enter' && enterStudent()}
          placeholder="선생님이 알려 준 참여번호" aria-label="참여번호"
          autoComplete="off" className="code-input join-code-input" />
        {initialCode && (
          <p className="hint">참여번호가 채워졌어요. 이름만 입력하면 돼요.</p>
        )}
        <label htmlFor="student-join-name">내 이름</label>
        <input id="student-join-name" value={joinName} maxLength={20}
          onChange={(e) => setJoinName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && enterStudent()}
          placeholder="명단에 있는 내 이름" aria-label="내 이름"
          autoComplete="off" />
        <button className="primary big" disabled={busy} onClick={enterStudent}>
          {busy ? '확인 중…' : '기자로 입장하기'}
        </button>
        <p className="hint">참여번호와 이름이 선생님 명단과 맞으면 기사 쓰기로 들어가요.</p>
      </section>
    </main>
    </>
  );
}

/* ---------------- 학생 기사 작성 ---------------- */
function WriteArticle({ room, studentName, authUser, tab, onTabChange, showToast, onSubmitted, onRoomChange }) {
  // 초안 자동 저장: 메뉴를 옮기거나 새로고침해도 쓴 글이 남는다.
  const draftKey = `cn-draft-${room.code}-${studentName || '이름 없음'}`;
  const [draft] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(draftKey) || 'null') || {}; }
    catch { return {}; }
  });
  const [type, setType] = useState(draft.type || ARTICLE_TYPES[0]);
  const [six, setSix] = useState(draft.six || {});
  const [title, setTitle] = useState(draft.title || '');
  const [subtitle, setSubtitle] = useState(draft.subtitle || '');
  const [body, setBody] = useState(draft.body || '');
  const [photo, setPhoto] = useState(draft.photo || '');
  const [photoCaption, setPhotoCaption] = useState(draft.photoCaption || '');
  const [quote, setQuote] = useState(draft.quote || '');
  const [useQuote, setUseQuote] = useState(draft.useQuote === true); // 기본 해제
  const [busy, setBusy] = useState(false);
  const [resubmitId, setResubmitId] = useState(draft.resubmitId || null); // 반려 기사 수정 중이면 그 기사 id
  // 단계 진행: 한 단계씩만 보여 준다. 반려 기사 수정은 본문이 채워진
  // 3단계(제목과 본문)부터 열고, 초안 복원 때는 쓰던 단계를 잇는다.
  const [step, setStep] = useState(() => {
    const saved = Number(draft.step);
    if (saved >= 1 && saved <= 5) return saved;
    return draft.resubmitId ? 3 : 1;
  });
  const formTopRef = useRef(null);
  const goStep = (n) => {
    setStep(Math.min(5, Math.max(1, n)));
    formTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const [issueNotice, setIssueNotice] = useState('');
  // 내가 쓴 기사: 제출할 때 익명 uid를 기사에 저장하고, 같은 uid 기사만
  // 조회한다(규칙이 본인 기사 읽기를 허용). 다른 기기·브라우저에서는
  // 익명 uid가 달라 보이지 않는다.
  const [myUid, setMyUid] = useState(authUser?.uid || '');
  const [myArticles, setMyArticles] = useState(null); // null=불러오는 중
  const [myArticlesBlocked, setMyArticlesBlocked] = useState(false);
  const [expandedId, setExpandedId] = useState(null); // 내가 쓴 기사: 펼친 기사 하나만
  useEffect(() => {
    if (authUser?.uid) setMyUid(authUser.uid);
    else ensureAnonymousAuth().then((uid) => { if (uid) setMyUid(uid); });
  }, [authUser?.uid]);
  useEffect(() => {
    if (!myUid) return;
    const q = query(collection(db, 'rooms', room.code, 'articles'),
      where('uid', '==', myUid));
    return onSnapshot(q, (snap) => {
      setMyArticlesBlocked(false);
      // 태블릿을 함께 쓰면 익명 uid가 같으므로 내 이름의 기사만 보여 준다.
      const me = (studentName || '이름 없음').trim().slice(0, 20);
      const mine = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((a) => textOf(a.author) === me)
        .sort((a, b) => byOrder(b, a));
      setMyArticles(mine);
      // 수정 중인 기사가 그새 삭제·승인됐으면 수정 상태를 푼다. 서버에서
      // 확정되기 전의 화면 값(제출 시도 중)으로는 판단하지 않는다.
      if (!snap.metadata.hasPendingWrites && !snap.metadata.fromCache) {
        setResubmitId((cur) => (
          cur && !mine.some((a) => a.id === cur && a.status === 'rejected') ? null : cur));
      }
    }, (e) => {
      // 규칙 재게시 전이면 본인 기사 읽기가 막혀 조회 전체가 거부된다.
      console.warn('내가 쓴 기사 조회 실패:', e?.code || e?.message || e);
      setMyArticlesBlocked(true);
      setMyArticles([]);
    });
  }, [room.code, myUid, studentName]);
  const seenIssueRef = useRef(String(room.issue));
  const bodyRef = useRef(null);

  // 쓰는 도중 선생님이 발행해 호수가 바뀌면 알려 준다.
  useEffect(() => {
    const cur = String(room.issue);
    if (cur !== seenIssueRef.current) {
      setIssueNotice(`선생님이 제${seenIssueRef.current}호를 발행했어요. 이제 제${cur}호 기사를 써요.`);
      seenIssueRef.current = cur;
    }
  }, [room.issue]);
  const saveDraftRef = useRef(null);
  // 화면이 닫힐 때(시작 화면으로 이동·참여번호 변경) 저장을 기다리던 글을 바로 남긴다.
  useEffect(() => () => { saveDraftRef.current?.(); }, []);
  useEffect(() => {
    const save = () => {
      saveDraftRef.current = null;
      const data = { type, six, title, subtitle, body, photo, photoCaption, quote, useQuote, resubmitId, step };
      try { sessionStorage.setItem(draftKey, JSON.stringify(data)); }
      catch {
        try { sessionStorage.setItem(draftKey, JSON.stringify({ ...data, photo: '' })); } catch {}
      }
    };
    saveDraftRef.current = save;
    const t = setTimeout(save, 500);
    return () => clearTimeout(t);
  }, [draftKey, type, six, title, subtitle, body, photo, photoCaption, quote, useQuote, resubmitId, step]);
  const chars = body.replace(/\s/g, '').length;
  const gauge = Math.min(100, (chars / 400) * 100);

  const cancelResubmit = () => {
    if (!confirm('수정을 그만둘까요? 지금 고치던 글은 지워지고, 반려된 기사는 그대로 남아요.')) return;
    setResubmitId(null);
    setTitle(''); setSubtitle(''); setBody(''); setPhoto(''); setPhotoCaption('');
    setQuote(''); setUseQuote(false); setSix({}); setStep(1);
  };

  // 반려 기사 수정: 내용을 작성 화면에 채우고 기사 쓰기 탭으로 옮긴다.
  // 제출하면 새 기사가 아니라 같은 기사가 검토 중으로 바뀐다.
  const startResubmit = (a) => {
    if (resubmitId !== a.id && (title.trim() || body.trim() || photo)
      && !confirm('지금 쓰던 글이 지워지고 반려된 기사를 불러와요. 계속할까요?')) return;
    setResubmitId(a.id);
    setSix({});
    setType(ARTICLE_TYPES.includes(a.type) ? a.type : ARTICLE_TYPES[0]);
    setTitle(textOf(a.title).slice(0, 60));
    setSubtitle(textOf(a.subtitle).slice(0, 80));
    setBody(textOf(a.body).slice(0, 5000));
    setPhoto(typeof a.photo === 'string' && a.photo.startsWith('data:image/') ? a.photo : '');
    setPhotoCaption(textOf(a.photoCaption).slice(0, 60));
    setQuote(textOf(a.quote));
    setUseQuote(a.useQuote === true);
    setStep(3);
    onTabChange('write');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    showToast('반려된 기사를 불러왔어요. 고쳐서 다시 제출해 주세요.');
  };

  const assembleDraft = () => {
    const parts = [six.when, six.where, six.who, six.what, six.how, six.why]
      .map((s) => (s || '').trim()).filter(Boolean);
    if (parts.length === 0) { showToast('육하원칙 카드를 먼저 채워 주세요.'); return; }
    let draft = parts.join(' ');
    if (!/[.!?]$/.test(draft)) draft += '.';
    setBody((b) => (b.trim() ? `${b.trim()}\n\n${draft}` : draft));
    goStep(3);
    showToast('본문 초안을 만들었어요. 이제 내 말로 다듬어 보세요.');
  };

  const insertStarter = (s) => {
    setBody((b) => (b && !b.endsWith('\n') ? `${b} ${s}` : `${b}${s}`));
    bodyRef.current?.focus();
  };

  const onPhoto = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      setPhoto(await compressPhoto(file));
      showToast('사진을 넣었어요.');
    } catch { showToast('사진을 읽지 못했어요. 다른 사진으로 해 보세요.'); }
    finally { setBusy(false); }
  };

  const submit = async () => {
    if (!title.trim() || chars < 50) {
      goStep(3);
      showToast(!title.trim() ? '표제를 먼저 써 주세요.' : '본문을 50자 이상 써 주세요.');
      return;
    }
    setBusy(true);
    try {
      const submitUid = await ensureAnonymousAuth();
      // 제출 직전에 기자실을 다시 읽어, 발행으로 호수가 바뀌었으면 새 호수로 제출한다.
      const snap = await getDoc(doc(db, 'rooms', room.code));
      if (!snap.exists()) throw new Error('기자실을 찾을 수 없어요. 선생님께 참여번호를 다시 확인해 주세요.');
      const fresh = snap.data();
      if (fresh.status === 'closed') {
        throw new Error('이 기자실은 닫혔어요. 선생님께 새 참여번호를 받아 주세요.');
      }
      if (fresh.acceptingArticles === false) {
        onRoomChange?.(fresh);
        throw new Error('지금은 기사 접수가 마감됐어요. 선생님이 다시 열어 주실 때까지 기다려 주세요.');
      }
      const freshIssue = String(fresh.issue ?? room.issue);
      if (!validIssueInput(freshIssue)) {
        throw new Error('기자실 호수가 올바르지 않아요. 선생님께 알려 주세요.');
      }
      if (freshIssue !== String(room.issue)) {
        onRoomChange?.(fresh);
        seenIssueRef.current = freshIssue;
        setIssueNotice(`선생님이 새 호를 시작했어요. 이 기사는 제${freshIssue}호로 제출돼요.`);
      }
      const payload = {
        type, title: title.trim(), subtitle: subtitle.trim(), body: body.trim(),
        useQuote, quote: useQuote ? quote.trim().slice(0, 120) : '',
        photo, photoCaption: photoCaption.trim(),
        author: (studentName || '이름 없음').trim().slice(0, 20),
        status: 'pending', issue: freshIssue, order: Date.now(), createdAt: serverTimestamp(),
        // 내가 쓴 기사 조회용 본인 uid. 규칙 재게시 전에는 허용 필드가
        // 아니라 거부될 수 있어, 그때는 uid를 빼고 다시 낸다(아래 폴백).
        ...(submitUid ? { uid: submitUid } : {}),
      };
      if (resubmitId) {
        // 반려 기사 수정: 새 기사를 만들지 않고 같은 기사를 검토 중으로
        // 되돌린다. 선생님 목록에도 그 기사 하나로 다시 보인다.
        try {
          await updateDoc(doc(db, 'rooms', room.code, 'articles', resubmitId), {
            ...payload, rejectReason: deleteField(), photoSize: deleteField(),
            photoPos: deleteField(),
            // 선생님이 편집·속성·실행취소로 남긴 디자인 필드도 함께 지운다.
            // 남겨 두면 재제출 규칙(허용 필드 검사)에 걸려 다시 제출이 막힌다.
            titleScale: deleteField(), articleSpan: deleteField(),
            photoCropX: deleteField(), photoCropY: deleteField(),
            photoCropZoom: deleteField(), photoRadius: deleteField(),
            photoFilter: deleteField(),
          });
        } catch (e) {
          if (e?.code === 'permission-denied' || e?.code === 'not-found') {
            throw new Error('다시 제출이 막혔어요. 선생님께 알려 주세요. 쓴 글은 그대로 있어요.');
          }
          throw e;
        }
        try { sessionStorage.removeItem(draftKey); } catch {}
        setResubmitId(null);
        setTitle(''); setSubtitle(''); setBody(''); setPhoto(''); setPhotoCaption('');
        setQuote(''); setUseQuote(false); setSix({}); setStep(1);
        onSubmitted('고친 기사를 다시 제출했어요. 선생님이 다시 검토해요.');
        return;
      }
      let submittedWithoutUid = false;
      const trySubmit = async (data) => {
        try {
          await addDoc(collection(db, 'rooms', room.code, 'articles'), data);
          return true;
        } catch (e) {
          if (e?.code !== 'permission-denied') throw e;
          return false;
        }
      };
      if (!await trySubmit(payload)) {
        // 발행 직후 호수가 바뀌어 거부됐으면 새 호수로 한 번 다시 낸다.
        const snap2 = await getDoc(doc(db, 'rooms', room.code));
        const issue2 = String(snap2.data()?.issue ?? '');
        let done = false;
        if (snap2.exists() && issue2 !== payload.issue && validIssueInput(issue2)) {
          done = await trySubmit({ ...payload, issue: issue2 });
          if (done) {
            onRoomChange?.(snap2.data());
            setIssueNotice(`선생님이 새 호를 시작했어요. 이 기사는 제${issue2}호로 제출됐어요.`);
          }
        }
        if (!done && payload.uid) {
          // 규칙 재게시 전(uid 필드 미허용)이면 uid를 빼고 제출한다.
          // 기사는 제출되지만 이 기사는 "내가 쓴 기사"에 보이지 않는다.
          const { uid: _uid, ...withoutUid } = payload;
          const retryIssue = snap2.exists() && validIssueInput(issue2)
            ? issue2 : payload.issue;
          done = await trySubmit({ ...withoutUid, issue: retryIssue });
          if (done) submittedWithoutUid = true;
        }
        if (!done) {
          const err = new Error('permission-denied');
          err.code = 'permission-denied';
          throw err;
        }
      }
      try { sessionStorage.removeItem(draftKey); } catch {}
      setTitle(''); setSubtitle(''); setBody(''); setPhoto(''); setPhotoCaption('');
      setQuote(''); setUseQuote(false); setSix({}); setStep(1);
      onSubmitted(submittedWithoutUid
        ? '기사를 제출했어요. 다만 선생님이 규칙을 게시하기 전이라 이 기사는 "내가 쓴 기사"에 보이지 않아요.'
        : '');
    } catch (e) {
      // 위에서 만든 안내 문구는 그대로, 그 외 오류는 친절한 문구로 바꾼다.
      showToast(e?.code ? studentError(e, '기사를 제출할 수 없었어요.') : e.message);
    }
    finally { setBusy(false); }
  };

  return (
    <main className="write-layout">
      <div className="write-head">
        {tab !== 'write' && (
          <h2>{tab === 'my' ? `${studentName} 기자가 쓴 기사` : '기사 작성 요령'}</h2>
        )}
        {tab === 'guide' && (
          <p className="guide-lead">
            좋은 기사는 어렵지 않아요. 아래 요령을 보고, 예시 기사를 읽은 뒤
            상단 <strong>기사 쓰기</strong> 메뉴에서 써 보세요.
          </p>
        )}
        {tab === 'write' && room.acceptingArticles === false && (
          <p className="closed-notice" role="status">
            <strong>지금은 기사 접수가 마감됐어요.</strong>
            선생님이 다시 열어 주시면 제출할 수 있어요. 쓴 글은 지워지지 않으니 화면을 닫지 마세요.
          </p>
        )}
        {tab === 'write' && issueNotice && <p className="hint"><strong>{issueNotice}</strong></p>}
        {tab === 'write' && resubmitId && (
          <p className="hint" role="status">
            <strong>반려된 기사를 고치는 중이에요.</strong>{' '}
            <button type="button" onClick={cancelResubmit}>수정 취소</button>
          </p>
        )}
        {tab === 'write' && (
        <ol className="steps">
          {['종류 고르기', '육하원칙', '제목과 본문', '사진', '제출'].map((label, i) => (
            <li key={label}>
              <button type="button"
                className={`step-btn${step === i + 1 ? ' on' : ''}${step > i + 1 ? ' done' : ''}`}
                aria-current={step === i + 1 ? 'step' : undefined}
                onClick={() => goStep(i + 1)}>
                <span className="step-btn-num">{i + 1}</span>{label}
              </button>
            </li>
          ))}
        </ol>
        )}
      </div>
      {tab === 'write' && (
      <div className="write-columns">
      <div className="write-form" ref={formTopRef}>
      {step === 1 && (
      <section className="card step-card">
        <h3><span className="step-num">1</span> 기사 종류 고르기</h3>
        <div className="row wrap type-row">
          {ARTICLE_TYPES.map((t) => (
            <button key={t} className={type === t ? 'chip on' : 'chip'} onClick={() => setType(t)}>{t}</button>
          ))}
        </div>
        <p className="hint">어떤 기사를 쓸지 골라 보세요. 다음 단계에서 육하원칙 카드를 채워요.</p>
      </section>
      )}
      {step === 2 && (
      <section className="card step-card">
        <h3><span className="step-num">2</span> 육하원칙 카드 채우기</h3>
        <div className="six-grid">
          {SIX_W.map(([key, label, ph]) => (
            <label key={key}>{label}
              <input value={six[key] || ''} placeholder={ph}
                onChange={(e) => setSix({ ...six, [key]: e.target.value })} />
            </label>
          ))}
        </div>
        <button onClick={assembleDraft}>카드로 본문 초안 만들기</button>
        <p className="hint">초안을 만들면 제목과 본문 단계로 넘어가요. 카드를 건너뛰고 바로 써도 돼요.</p>
      </section>
      )}
      {step === 3 && (
      <section className="card step-card">
        <h3><span className="step-num">3</span> 제목과 본문 쓰기</h3>
        <label>표제 (제목)<input value={title} onChange={(e) => setTitle(e.target.value)}
          placeholder="눈에 띄는 제목을 써 보세요" maxLength={60} /></label>
        <label>부제<input value={subtitle} onChange={(e) => setSubtitle(e.target.value)}
          placeholder="제목을 설명하는 한 줄" maxLength={80} /></label>
        <label className="check-row quote-check">
          <input type="checkbox" checked={useQuote}
            onChange={(e) => setUseQuote(e.target.checked)} />
          인용구 넣기 <span className="step-optional">신문에 크게 실릴 한마디를 넣고 싶을 때만 켜요</span>
        </label>
        {useQuote && (
          <label>인용구 <span className="step-optional">비워 두면 본문 첫 문장에서 자동으로 뽑아요</span>
            <input value={quote} onChange={(e) => setQuote(e.target.value)}
              placeholder="신문에 크게 실릴 한마디" maxLength={120} /></label>
        )}
        <div className="row wrap">
          <span className="hint">문장 시작 도우미:</span>
          {SENTENCE_STARTERS.map((s) => (
            <button key={s} className="chip small" onClick={() => insertStarter(s)}>{s.trim()}…</button>
          ))}
        </div>
        <label>본문
          <textarea ref={bodyRef} rows={10} className="body-input" value={body} maxLength={5000} onChange={(e) => setBody(e.target.value)}
            placeholder="기사 본문을 써 보세요. 목표는 200~400자예요." />
        </label>
        <div className="gauge" role="progressbar" aria-label="본문 글자수" aria-valuemin={0} aria-valuemax={400} aria-valuenow={Math.min(chars, 400)}><div style={{ width: `${gauge}%` }} /></div>
        <p className="hint">{chars}자 {chars < 200 ? '· 조금 더 써 보세요' : chars <= 400 ? '· 딱 좋아요!' : '· 길어요. 줄여도 좋아요'}{body.length > 4500 ? ` · 본문은 5000자까지 쓸 수 있어요 (${body.length}/5000)` : ''}</p>
      </section>
      )}
      {step === 4 && (
      <section className="card step-card">
        <h3><span className="step-num">4</span> 사진 넣기 <span className="step-optional">안 넣어도 돼요</span></h3>
        <label>사진 올리기
          <input type="file" accept="image/*" onChange={onPhoto} />
        </label>
        {photo && (
          <>
            <img className="photo-preview" src={photo} alt="기사 사진 미리보기" />
            <label>첨부 사진 설명<input value={photoCaption} onChange={(e) => setPhotoCaption(e.target.value)}
              placeholder="사진 아래에 실릴 설명을 한 줄로" maxLength={60} /></label>
            <button onClick={() => { setPhoto(''); setPhotoCaption(''); }}>사진 빼기</button>
          </>
        )}
        {!photo && <p className="hint">사진 없이 제출해도 돼요. 다음 단계에서 확인하고 제출해요.</p>}
      </section>
      )}
      {step === 5 && (
      <section className="card step-card">
        <h3><span className="step-num">5</span> 제출 전 확인</h3>
        <ul className="submit-check">
          <li className={title.trim() ? 'ok' : 'missing'}>
            표제 {title.trim() ? `— ${title.trim()}` : '아직 없어요'}
            {!title.trim() && <button type="button" onClick={() => goStep(3)}>3단계로 가기</button>}
          </li>
          <li className={chars >= 50 ? 'ok' : 'missing'}>
            본문 {chars}자{chars < 50 ? ' · 50자 이상 써야 해요' : ''}
            {chars < 50 && <button type="button" onClick={() => goStep(3)}>3단계로 가기</button>}
          </li>
          <li className="ok">종류 — {type}</li>
          <li className="ok">사진 {photo ? '넣었어요' : '없이 제출해요'}</li>
        </ul>
        <p className="hint">미리보기에서 신문에 실릴 모습을 확인해 보세요.</p>
        <button className="primary big submit-btn" disabled={busy || room.acceptingArticles === false} onClick={submit}>
          {room.acceptingArticles === false ? '기사 접수 마감'
            : resubmitId ? '고쳐서 다시 제출하기' : '기사 제출하기'}
        </button>
      </section>
      )}
      <div className="step-nav">
        <button type="button" disabled={step === 1} onClick={() => goStep(step - 1)}>이전</button>
        {step < 5 && (
          <button type="button" className="primary" onClick={() => goStep(step + 1)}>다음</button>
        )}
      </div>
      </div>
      <aside className="write-preview" aria-label="기사 미리보기">
        <details className="preview-details" open={typeof window === 'undefined' || window.innerWidth > 760}>
          <summary>미리보기</summary>
          <div className={`sheet a4 style-${settingsOf(room).sheetStyle} ${settingsOf(room).colorMode} preview-sheet`}>
            <article className="lead-article preview-article">
              <span className="kicker">{type}</span>
              <h2>{title.trim() || '표제를 쓰면 여기에 보여요'}</h2>
              {subtitle.trim() && <p className="lead-subtitle">{subtitle}</p>}
              <p className="byline">{studentName || '이름 없음'} 기자</p>
              {photo && (
                <figure className={`article-photo pos-${photoPosOf({}, 'general')}`}
                  style={{ width: `${photoWidthOf({ body }, 'general')}%` }}>
                  <img src={photo} alt={photoCaption || '기사 사진'} />
                  {photoCaption.trim() && <figcaption>{photoCaption}</figcaption>}
                </figure>
              )}
              {quoteOf({ quote, body, useQuote }) && (
                <blockquote className="pull-quote">{quoteOf({ quote, body, useQuote })}</blockquote>
              )}
              {(body.trim() ? body.split(/\n+/) : ['본문을 쓰면 신문 기사 모양으로 여기에 나타나요.'])
                .map((para, i) => <p key={i} className="body-text">{para}</p>)}
            </article>
          </div>
        </details>
      </aside>
      </div>
      )}
      {tab === 'my' && (
      <section className="card my-articles" aria-label="내가 쓴 기사">
        <div className="my-articles-head">
          <h3>내가 쓴 기사</h3>
          {myArticles !== null && !myArticlesBlocked && (
            <span className="my-articles-count">{myArticles.length}개</span>
          )}
        </div>
        {myArticles === null && <p className="hint">내 기사를 불러오는 중이에요…</p>}
        {myArticlesBlocked && (
          <p className="hint">
            아직 내가 쓴 기사를 볼 수 없어요. 선생님이 새 규칙을 게시하면
            제출한 기사의 검토 중·승인·반려 상태가 여기에 보여요.
          </p>
        )}
        {myArticles !== null && !myArticlesBlocked && myArticles.length === 0 && (
          <p className="hint">
            이 기기에서 제출한 기사가 아직 없어요. 기사를 제출하면
            검토 중·승인·반려 상태가 여기에 보여요.
          </p>
        )}
        {(myArticles || []).length > 0 && (
          <p className="hint my-articles-guide">기사 제목을 누르면 내용이 열려요.</p>
        )}
        <ul className="my-article-list">
        {(myArticles || []).map((a) => {
          const open = expandedId === a.id;
          return (
          <li key={a.id} className={`my-article-row ${a.status || ''}`}>
            <button type="button" className="my-article-toggle"
              aria-expanded={open}
              onClick={() => setExpandedId(open ? null : a.id)}>
              <span className={`badge ${a.status || ''}`}>
                {a.status === 'pending' ? '검토 중'
                  : a.status === 'approved' ? '승인'
                    : a.status === 'rejected' ? '반려' : a.status || '상태 없음'}
              </span>
              <strong className="my-article-title">{textOf(a.title, '제목 없음')}</strong>
              <span className="my-article-meta">
                제{issueOf(a, room)}호 · {textOf(a.type, '학급 소식')}
              </span>
              <span className="my-article-open" aria-hidden="true">{open ? '접기 ▴' : '보기 ▾'}</span>
            </button>
            {open && (
            <div className="my-article-detail">
              {a.status === 'approved' && (
                <p className="my-article-status">승인 도장을 받았어요. 신문에 실려요.</p>
              )}
              {a.status === 'pending' && (
                <p className="my-article-status">선생님이 보고 있어요.</p>
              )}
              {a.status === 'rejected' && textOf(a.rejectReason).trim() && (
                <p className="reject-reason">
                  <strong>선생님 말씀:</strong> {textOf(a.rejectReason).trim()}
                </p>
              )}
              {a.status === 'rejected' && !textOf(a.rejectReason).trim() && (
                <p className="my-article-status">반려됐어요. 고쳐서 다시 제출해 보세요.</p>
              )}
              {textOf(a.subtitle).trim() && (
                <p className="my-article-subtitle">{textOf(a.subtitle)}</p>
              )}
              {textOf(a.body).split(/\n+/).filter((para) => para.trim()).map((para, i) => (
                <p key={i} className="my-article-para">{para}</p>
              ))}
              {a.useQuote === true && textOf(a.quote).trim() && (
                <blockquote>{textOf(a.quote)}</blockquote>
              )}
              {typeof a.photo === 'string' && a.photo.startsWith('data:image/') && (
                <figure>
                  <img src={a.photo} alt="내가 첨부한 사진" />
                  {textOf(a.photoCaption).trim() && (
                    <figcaption>{textOf(a.photoCaption)}</figcaption>
                  )}
                </figure>
              )}
              {a.status === 'rejected' && (
                <button type="button" className="primary my-article-resubmit"
                  onClick={() => startResubmit(a)}>
                  수정해서 다시 제출하기
                </button>
              )}
            </div>
            )}
          </li>
          );
        })}
        </ul>
        <p className="hint">
          이 기기(브라우저)에서 제출한 기사만 보여요.
        </p>
      </section>
      )}
      {tab === 'guide' && <ArticleGuide onWrite={() => onTabChange('write')} />}
    </main>
  );
}

/* ---------------- 기사 작성 요령 (학생 참고 페이지) ---------------- */
const GUIDE_TIPS = [
  {
    title: '육하원칙으로 재료 모으기',
    body: '기사를 쓰기 전에 여섯 가지를 먼저 적어 보세요. 누가, 언제, 어디서, 무엇을, 어떻게, 왜. 여섯 칸이 채워지면 기사 재료가 다 모인 거예요. 기사 쓰기 화면의 육하원칙 카드를 채우면 본문 초안이 자동으로 만들어져요.',
    example: '누가: 우리 반 친구들 / 언제: 지난 금요일 / 어디서: 학교 운동장 / 무엇을: 줄넘기 대회 / 어떻게: 모둠별로 돌아가며 / 왜: 체력 키우기 주간이라서',
  },
  {
    title: '표제와 부제 짓기',
    body: '표제(제목)는 기사의 얼굴이에요. 가장 중요한 내용을 짧고 힘 있게 써요. 부제는 표제를 설명하는 한 줄이에요. 표제에 다 못 쓴 내용을 부제에 넣으면 돼요.',
    example: '표제: “우리 반 줄넘기 왕은 누구?” / 부제: 금요일 운동장 대회에서 2모둠이 우승했어요',
  },
  {
    title: '첫 문장은 중요한 것부터',
    body: '신문 기사는 결론부터 써요. 첫 문장에 “무슨 일이 있었는지”를 한 번에 알려 주세요. 자세한 이야기는 그다음 문장부터 풀어 가면 돼요. 바쁜 독자도 첫 문장만 읽고 소식을 알 수 있어요.',
    example: '“지난 금요일, 우리 반 줄넘기 대회에서 2모둠이 우승했다.”처럼 결과를 먼저 써요.',
  },
  {
    title: '사실과 생각 구분하기',
    body: '사실은 눈으로 보고 귀로 들은 그대로예요. 생각은 내 느낌이나 바람이에요. 기사에는 사실을 주로 쓰고, 생각은 “~라고 생각한다”, “~하면 좋겠다”처럼 내 생각임을 밝혀서 써요. 확실하지 않은 것은 쓰지 않거나, 확인한 뒤에 써요.',
    example: '사실: “대회에 12명이 참가했다.” / 생각: “다음에도 또 하면 좋겠다.”',
  },
  {
    title: '인용구 넣기',
    body: '인용구는 신문에 크게 실리는 한마디예요. 인터뷰한 사람의 말이나, 기사에서 가장 인상 깊은 문장을 골라요. 다른 사람 말을 쓸 때는 따옴표로 묶고 누가 한 말인지 밝혀요. 기사 쓰기 화면에서 “인용구 넣기”를 켜면 넣을 수 있어요.',
    example: '“줄이 발에 걸릴 때마다 친구들이 응원해 줘서 힘이 났어요.” — 우승한 민준 학생',
  },
  {
    title: '사진 설명 쓰기',
    body: '사진 아래 설명은 사진만 봐도 알 수 없는 것을 알려 줘요. 누가, 어디서, 무엇을 하는 모습인지 한 줄로 써요. “사진입니다” 같은 말은 필요 없어요.',
    example: '“운동장에서 줄넘기를 뛰는 2모둠 친구들. 이날 최고 기록은 87개였다.”',
  },
  {
    title: '제출 전 확인하기',
    body: '제출 버튼을 누르기 전에 소리 내어 한 번 읽어 보세요. 이름과 날짜가 맞는지, 육하원칙이 빠지지 않았는지, 표제가 내용과 어울리는지 확인해요. 본문은 200~400자쯤이 딱 좋아요.',
    example: '확인 목록: 표제 ✓ 부제 ✓ 육하원칙 ✓ 사진 설명 ✓ 맞춤법 ✓',
  },
];

const GUIDE_EXAMPLES = [
  {
    kind: '학급 소식',
    title: '우리 반 줄넘기 왕은 누구?',
    subtitle: '금요일 운동장 대회에서 2모둠이 우승했어요',
    paragraphs: [
      '지난 금요일 점심시간, 학교 운동장에서 우리 반 줄넘기 대회가 열렸다. 체력 키우기 주간을 맞아 모둠별로 돌아가며 줄넘기를 뛰었고, 반 친구 12명이 모두 참가했다.',
      '가장 많이 뛴 모둠은 2모둠이었다. 민준 학생은 한 번도 걸리지 않고 87개를 뛰어 이날 최고 기록을 세웠다. “줄이 발에 걸릴 때마다 친구들이 응원해 줘서 힘이 났어요.”라고 민준 학생은 말했다.',
      '대회가 끝난 뒤 친구들은 “다음 달에도 또 하자”며 아쉬워했다. 선생님은 다음 대회 날짜를 곧 알려 주겠다고 했다.',
    ],
    point: '첫 문장에 결과를 먼저 썼고, 육하원칙(누가·언제·어디서·무엇을·어떻게·왜)이 모두 들어 있어요.',
  },
  {
    kind: '인터뷰',
    title: '“맛있는 급식, 비결은 정성이에요”',
    subtitle: '급식실 영양 선생님을 만나 이야기를 들었어요',
    paragraphs: [
      '우리 학교 급식 메뉴는 누가 정할까? 궁금해서 급식실 영양 선생님을 찾아가 인터뷰했다.',
      '선생님은 “학생들이 잘 먹는 메뉴와 영양을 골고루 챙기는 메뉴를 함께 넣으려고 해요. 제철 채소는 꼭 넣습니다.”라고 말했다. 가장 인기 있는 메뉴는 카레라이스와 치킨너겟이라고 했다.',
      '마지막으로 선생님은 “남기지 않고 골고루 먹는 것이 건강해지는 비결이에요.”라며 웃었다. 인터뷰를 하고 나니 급식이 더 고맙게 느껴졌다.',
    ],
    point: '궁금한 점을 질문으로 시작하고, 선생님 말을 따옴표로 정확히 옮겼어요. 마지막은 내 느낌으로 마무리했어요.',
  },
  {
    kind: '자유 기사',
    title: '학교 앞 은행나무, 노랗게 물들다',
    subtitle: '등굣길에서 만난 가을 풍경을 소개해요',
    paragraphs: [
      '요즘 등굣길에 있는 은행나무 잎이 노랗게 물들었다. 바람이 불면 노란 잎이 눈처럼 떨어져서 길바닥이 노란 카펫 같아진다.',
      '은행나무는 가을이 되면 잎이 노랗게 변하는데, 떨어진 은행 열매에서는 고약한 냄새가 난다. 그래서 친구들은 열매를 밟지 않으려고 조심조심 걷는다.',
      '노란 잎을 책갈피로 만들면 가을을 오래 간직할 수 있다. 이번 주말에 가족과 함께 은행잎 책갈피를 만들어 보는 것은 어떨까?',
    ],
    point: '내가 본 풍경(사실)과 알게 된 정보, 마지막에 독자에게 권하는 말까지 이어져요.',
  },
];

function ArticleGuide({ onWrite }) {
  return (
    <div className="guide">
      <section className="card step-card guide-tips" aria-label="기사문 작성 방법">
        <h3>기사문, 이렇게 써요</h3>
        <ol className="guide-tip-list">
          {GUIDE_TIPS.map((tip, i) => (
            <li key={tip.title} className="guide-tip">
              <span className="step-num" aria-hidden="true">{i + 1}</span>
              <div>
                <h4>{tip.title}</h4>
                <p>{tip.body}</p>
                <p className="guide-example-line">{tip.example}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="guide-examples" aria-label="예시 기사">
        <h3 className="guide-examples-title">예시 기사를 읽어 보세요</h3>
        {GUIDE_EXAMPLES.map((ex) => (
          <article key={ex.title} className="card guide-example">
            <span className="kicker">{ex.kind} 예시</span>
            <h4 className="guide-example-title">{ex.title}</h4>
            <p className="guide-example-subtitle">{ex.subtitle}</p>
            {ex.paragraphs.map((para, i) => (
              <p key={i} className="guide-example-para">{para}</p>
            ))}
            <p className="guide-point"><strong>읽을 때 볼 점:</strong> {ex.point}</p>
          </article>
        ))}
      </section>

      <div className="guide-cta">
        <p>요령을 봤으면 이제 내 기사를 써 볼 차례예요.</p>
        <button type="button" className="primary big" onClick={onWrite}>
          기사 쓰러 가기
        </button>
      </div>
    </div>
  );
}

/* ---------------- 선생님 편집 ---------------- */
// 기사 초고 워크북 다운로드: 파일은 별도 청크로 늦게 불러온다.
async function downloadWorkbook(kind) {
  const mod = await import('./workbook-files.js');
  const b64 = kind === 'hwpx' ? mod.WORKBOOK_HWPX_B64 : mod.WORKBOOK_PDF_B64;
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const type = kind === 'hwpx'
    ? 'application/vnd.hancom.hwpx' : 'application/pdf';
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `학급신문-기사-초고-워크북.${kind}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/* 사진 크기 숫자 입력: 가로 %를 넣으면 세로는 사진 비율대로 자동 계산해
   보여 준다(세로 칸은 읽기 전용). 슬라이더·작게/보통/크게/가득 버튼과
   같은 photoSize 값을 공유해 서로 동기화된다. */
function PhotoSizeNumberInputs({ editing, setEditing }) {
  const size = photoSizeOf(editing, 'general');
  const [text, setText] = useState(String(size));
  const [ratio, setRatio] = useState(null); // 세로/가로 비율
  const focusedRef = useRef(false);
  useEffect(() => { if (!focusedRef.current) setText(String(size)); }, [size]);
  useEffect(() => {
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (alive && img.naturalWidth) setRatio(img.naturalHeight / img.naturalWidth);
    };
    img.src = editing.photo;
    return () => { alive = false; };
  }, [editing.photo]);
  const apply = (raw, clamp) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    if (!clamp && (n < PHOTO_SIZE_MIN || n > PHOTO_SIZE_MAX)) return;
    const v = Math.min(PHOTO_SIZE_MAX, Math.max(PHOTO_SIZE_MIN, Math.round(n)));
    setEditing({ ...editing, photoSize: v });
    if (clamp) setText(String(v));
  };
  const heightPct = ratio ? Math.round(size * ratio) : null;
  return (
    <div className="row wrap photo-size-numbers"
      title={`가로를 넣으면 세로는 사진 비율대로 자동 계산돼요 (${PHOTO_SIZE_MIN}~${PHOTO_SIZE_MAX}%)`}>
      <label>가로
        <input type="number" min={PHOTO_SIZE_MIN} max={PHOTO_SIZE_MAX} step={1}
          aria-label="사진 가로 크기 퍼센트" value={text}
          onFocus={() => { focusedRef.current = true; }}
          onChange={(e) => { setText(e.target.value); apply(e.target.value, false); }}
          onBlur={(e) => { focusedRef.current = false; apply(e.target.value, true); }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        %
      </label>
      <span aria-hidden="true">×</span>
      <label>세로
        <input type="number" readOnly tabIndex={-1}
          aria-label="사진 세로 크기 퍼센트 (비율대로 자동)"
          title="세로는 사진 비율대로 자동 계산돼요"
          value={heightPct ?? ''} placeholder="자동" />
        %
      </label>
    </div>
  );
}
/* 기사별 디자인 조절(제목 크기·단 너비·사진 자르기/모서리/필터).
   기사 검토 편집 박스와 미리보기 속성 패널이 함께 쓴다. */
function ArticleDesignControls({ value, onChange, compact = false }) {
  const ps = photoStyleOf(value);
  const set = (patch) => onChange({ ...value, ...patch });
  return (
    <div className={`article-design-controls${compact ? ' compact' : ''}`}>
      <label>제목 크기 {titleScaleOf(value)}%
        <input type="range" min="70" max="170" step="5" value={titleScaleOf(value)}
          onChange={(e) => set({ titleScale: Number(e.target.value) })} />
      </label>
      <div className="row wrap design-row">
        <strong>단 너비</strong>
        {[['auto', '자동(단 안)'], ['full', '전폭']].map(([v, label]) => (
          <button key={v} type="button" className={articleSpanOf(value) === v ? 'primary' : ''}
            aria-pressed={articleSpanOf(value) === v}
            onClick={() => set({ articleSpan: v })}>{label}</button>
        ))}
      </div>
      {value.photo && (
        <>
          <div className="design-grid">
            <label>사진 가로 위치 {ps.cropX}%
              <input type="range" min="0" max="100" step="5" value={ps.cropX}
                onChange={(e) => set({ photoCropX: Number(e.target.value) })} /></label>
            <label>사진 세로 위치 {ps.cropY}%
              <input type="range" min="0" max="100" step="5" value={ps.cropY}
                onChange={(e) => set({ photoCropY: Number(e.target.value) })} /></label>
            <label>사진 확대(자르기) {ps.cropZoom}%
              <input type="range" min="100" max="250" step="10" value={ps.cropZoom}
                onChange={(e) => set({ photoCropZoom: Number(e.target.value) })} /></label>
            <label>둥근 모서리 {ps.radius}px
              <input type="range" min="0" max="36" step="2" value={ps.radius}
                onChange={(e) => set({ photoRadius: Number(e.target.value) })} /></label>
          </div>
          <div className="row wrap design-row">
            <strong>사진 필터</strong>
            {PHOTO_FILTERS.map((v) => (
              <button key={v} type="button" className={ps.filter === v ? 'primary' : ''}
                aria-pressed={ps.filter === v}
                onClick={() => set({ photoFilter: v })}>
                {{ none: '원본', mono: '흑백', sepia: '세피아', vivid: '선명하게' }[v]}
              </button>
            ))}
          </div>
          <figure className="design-photo-preview">
            <span className="photo-crop-frame" style={{ borderRadius: ps.radius }}>
              <img src={value.photo} alt="사진 자르기 미리보기" style={{
                objectPosition: `${ps.cropX}% ${ps.cropY}%`,
                transform: `scale(${ps.cropZoom / 100})`,
                filter: photoFilterCss(ps.filter), borderRadius: ps.radius,
              }} />
            </span>
          </figure>
        </>
      )}
    </div>
  );
}

/* 기사별 댓글·교사 메모: 주인만 읽는 하위 컬렉션이라 학생·학부모에게
   보이지 않는다. 규칙 게시 전에는 안내만 표시한다. */
function ArticleComments({ roomCode, articleId, authUser, showToast }) {
  const [items, setItems] = useState(null);
  const [draft, setDraft] = useState('');
  const [kind, setKind] = useState('memo');
  useEffect(() => {
    const col = collection(db, 'rooms', roomCode, 'articles', articleId, 'comments');
    return onSnapshot(col, (snap) => setItems(
      snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0))),
    () => setItems([]));
  }, [roomCode, articleId]);
  const add = async () => {
    const body = draft.trim().slice(0, 1000);
    if (!body) return;
    try {
      await addDoc(collection(db, 'rooms', roomCode, 'articles', articleId, 'comments'), {
        body, kind, authorUid: authUser.uid,
        authorName: authUser.displayName || '선생님', createdAt: serverTimestamp(),
      });
      setDraft('');
    } catch (e) {
      showToast(e?.code === 'permission-denied'
        ? '메모 저장이 거부됐어요. 새 Firestore 규칙을 게시한 뒤 쓸 수 있어요.'
        : `메모 저장 실패: ${e.message}`);
    }
  };
  const remove = async (id) => {
    try {
      await deleteDoc(doc(db, 'rooms', roomCode, 'articles', articleId, 'comments', id));
    } catch (e) { showToast(`메모 삭제 실패: ${e.message}`); }
  };
  return (
    <div className="article-comments">
      <strong>교사 메모 · 댓글</strong>
      <span className="hint">선생님에게만 보여요. 학생·학부모 지면에는 나오지 않아요.</span>
      {items === null ? <p className="hint">불러오는 중이에요…</p>
        : items.length === 0 ? <p className="hint">아직 메모가 없어요.</p>
          : (
            <ul>
              {items.map((c) => (
                <li key={c.id}>
                  <span className="badge">{c.kind === 'comment' ? '댓글' : '메모'}</span>
                  <span>{c.body}</span>
                  <button type="button" onClick={() => remove(c.id)}>삭제</button>
                </li>
              ))}
            </ul>
          )}
      <div className="row wrap">
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="메모 종류">
          <option value="memo">교사 메모</option>
          <option value="comment">댓글</option>
        </select>
        <input value={draft} maxLength={1000} placeholder="이 기사에 남길 메모"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button type="button" className="primary" onClick={add}>남기기</button>
      </div>
    </div>
  );
}

/* 요소 한 개를 저장 모양(elementsOf 정규화)으로 맞춘다. 새 요소·초안·저장본을
   같은 모양으로 비교해야 색·테두리 키 유무만으로 '저장 안 함'으로 오판하지 않는다. */
const normalizedElement = (el) => (el ? elementsOf({ elements: [el] })[0] || null : null);
const sameElement = (a, b) =>
  JSON.stringify(normalizedElement(a)) === JSON.stringify(normalizedElement(b));
/* 저장 안 한 요소 초안을 버리기 전 확인. 변경이 없으면 그냥 통과한다. */
const confirmDiscardElementDraft = (draft, saved) => !draft || sameElement(draft, saved)
  || confirm('저장하지 않은 요소 내용이 있어요. 닫으면 사라져요. 그래도 닫을까요?');

/* 지면 요소 한 개 만들기: 미리보기 '요소 추가'와 빈 구석 제안이 함께 쓴다.
   기본은 빈 구석에 넣기 좋은 1단(일정 표는 2단, 구분선은 전폭), 기사 아래. */
function newSheetElement(type, page, order) {
  const label = ELEMENT_TYPES.find(([k]) => k === type)?.[1] || '알림';
  return normalizedElement({
    id: `el-${Date.now().toString(36)}-${order}`,
    type, title: type === 'divider' ? '' : label,
    body: type === 'schedule' ? '월 | 행사\n화 | 행사'
      : type === 'weather' ? '맑음 · 최고 24도'
        : type === 'quiz' ? '문제를 입력하세요.' : '내용을 입력하세요.',
    choices: type === 'quiz' ? '보기 1\n보기 2\n보기 3' : '',
    answer: type === 'quiz' ? '정답' : '',
    span: type === 'divider' ? 'full' : type === 'schedule' ? 'col2' : 'col1',
    widthPct: null, place: 'bottom', page, order,
  });
}
/* 면·위치(기사 위 먼저)·순서대로 정렬하고 순서를 다시 매긴다. */
function sortedSheetElements(elements) {
  return [...elements]
    .sort((a, b) => a.page - b.page
      || (a.place === b.place ? 0 : a.place === 'top' ? -1 : 1)
      || a.order - b.order)
    .map((e, i) => ({ ...e, order: i * 10 }));
}

/* 요소 속성 패널 입력: 미리보기에서 요소를 클릭하면 오른쪽 패널에 뜬다.
   값을 바꾸면 지면에 바로 반영되고, 저장은 버튼으로 한다.
   신문 설정 패널에는 요소 입력을 두지 않는다(중복 제거). */
function ElementPropertyFields({ draft, onChange, onSave, onDelete, busy = false }) {
  const set = (patch) => onChange({ ...draft, ...patch });
  const label = ELEMENT_TYPES.find(([k]) => k === draft.type)?.[1] || '요소';
  const isDivider = draft.type === 'divider';
  // 직접 고른 색이 있으면 접이식을 열어 둔 채로 시작한다.
  const [customOpen, setCustomOpen] = useState(
    () => Boolean(draft.bgColor || draft.borderColor || draft.textColor));
  const hasCustom = Boolean(draft.bgColor || draft.borderColor || draft.textColor);
  // 지금 색 조합과 같은 스와치만 선택 표시. 직접 고르면 표시가 풀린다.
  const presetOn = (p) => (isDivider
    ? (draft.borderColor || '') === p.borderColor
    : (draft.bgColor || '') === p.bgColor
      && (draft.borderColor || '') === p.borderColor
      && (draft.textColor || '') === p.textColor);
  const applyPreset = (p) => set(isDivider
    ? { borderColor: p.borderColor }
    : { bgColor: p.bgColor, borderColor: p.borderColor, textColor: p.textColor });
  const colorRow = (key, text, fallback) => (
    <div className="ep-row ep-color-row" key={key}>
      <span className="ep-label">{text}</span>
      <input type="color" aria-label={`${text} 직접 고르기`}
        value={draft[key] || fallback}
        onChange={(e) => set({ [key]: e.target.value })} />
      <span className="ep-value">
        {draft[key] ? draft[key].toUpperCase() : '기본'}
      </span>
      {draft[key] ? (
        <button type="button" className="ep-reset"
          title={`${text}을(를) 테마 기본색으로 되돌려요`}
          onClick={() => set({ [key]: '' })}>기본으로</button>
      ) : null}
    </div>
  );
  const segRow = (rowLabel, ariaLabel, options, isOn, onPick) => (
    <div className="ep-row" role="group" aria-label={ariaLabel}>
      <span className="ep-label">{rowLabel}</span>
      <span className="ep-seg">
        {options.map(([key, text, title]) => (
          <button key={key || 'default'} type="button"
            className={isOn(key) ? 'on' : ''} aria-pressed={isOn(key)}
            title={title} onClick={() => onPick(key)}>{text}</button>
        ))}
      </span>
    </div>
  );
  return (
    <div className="element-property">
      <p className="ep-meta">
        {label} · {draft.page + 1}면 {draft.place === 'bottom' ? '기사 아래' : '기사 위'}
      </p>
      {draft.type !== 'divider' && (
        <div className="ep-content">
          <label>제목
            <input value={draft.title} maxLength={80} placeholder="요소 제목"
              onChange={(e) => set({ title: e.target.value })} />
          </label>
          <label>{draft.type === 'schedule' ? '일정 (한 줄에 하나씩)'
            : draft.type === 'quiz' ? '문제' : '내용'}
            <textarea rows={draft.type === 'schedule' ? 4 : 3}
              value={draft.body} maxLength={1000}
              placeholder={draft.type === 'schedule' ? '예: 월 | 체육대회'
                : draft.type === 'quiz' ? '퀴즈 문제' : '내용'}
              onChange={(e) => set({ body: e.target.value })} />
          </label>
          {draft.type === 'quiz' && (
            <>
              <label>보기 (한 줄에 하나씩)
                <textarea rows={3} value={draft.choices || ''} maxLength={500}
                  placeholder={'예: 사과\n바나나'}
                  onChange={(e) => set({ choices: e.target.value })} />
              </label>
              <label>정답
                <input value={draft.answer || ''} maxLength={200}
                  placeholder="지면에는 거꾸로 작게 실려요"
                  onChange={(e) => set({ answer: e.target.value })} />
              </label>
            </>
          )}
        </div>
      )}
      <div className="ep-group">
        <div className="ep-row" role="group" aria-label="색 조합">
          <span className="ep-label">색</span>
          <span className="ep-swatches">
            {ELEMENT_COLOR_PRESETS.map((p) => (
              <button key={p.id} type="button"
                className={`element-swatch${presetOn(p) ? ' on' : ''}`}
                aria-pressed={presetOn(p)} aria-label={`${p.name} 색 조합`}
                title={p.id === 'theme' ? '테마 기본색' : `${p.name} 색 조합`}
                style={p.id === 'theme' ? undefined : {
                  background: p.bgColor, borderColor: p.borderColor,
                }}
                onClick={() => applyPreset(p)}>
                {p.id === 'theme'
                  ? <span className="element-swatch-theme">기본</span>
                  : <span style={{ background: p.textColor }} />}
              </button>
            ))}
          </span>
        </div>
        <details className="ep-custom" open={customOpen}
          onToggle={(e) => setCustomOpen(e.currentTarget.open)}>
          <summary>
            직접 고르기{hasCustom && !customOpen ? ' · 적용 중' : ''}
          </summary>
          <div className="ep-custom-body">
            {!isDivider && colorRow('bgColor', '배경', '#ffffff')}
            {colorRow('borderColor', isDivider ? '선 색' : '테두리', '#141414')}
            {!isDivider && colorRow('textColor', '글자', '#141414')}
          </div>
        </details>
        {segRow(isDivider ? '선 모양' : '테두리', '테두리 모양',
          ELEMENT_BORDER_STYLES.map(([key, text]) => [key, text,
            key === '' ? '기본 모양으로 둬요' : `테두리를 ${text}으로 해요`]),
          (key) => (draft.borderStyle || '') === key,
          (key) => set({ borderStyle: key }))}
        {!isDivider && (
          <div className="ep-row">
            <span className="ep-label">모서리</span>
            <input type="range" min="0" max="28" step="1"
              aria-label="모서리 둥근 정도"
              value={draft.radius ?? 10}
              onChange={(e) => set({ radius: Number(e.target.value) })} />
            <span className="ep-value">
              {draft.radius == null ? '기본' : `${draft.radius}px`}
            </span>
            {draft.radius != null ? (
              <button type="button" className="ep-reset"
                title="모서리 둥근 정도를 기본으로 되돌려요"
                onClick={() => set({ radius: null })}>기본으로</button>
            ) : null}
          </div>
        )}
      </div>
      <div className="ep-group">
        {segRow('너비', '요소 너비',
          ELEMENT_SPANS.map(([key, text]) => [key, text, `${text} 너비로 맞춰요`]),
          (key) => !draft.widthPct && draft.span === key,
          (key) => set({ span: key, widthPct: null }))}
        {draft.widthPct ? (
          <p className="ep-note">꼭지점으로 직접 조절한 너비 {draft.widthPct}%예요.
            단 버튼을 누르면 단 너비로 돌아가요.</p>
        ) : null}
        <div className="ep-row" role="group" aria-label="요소 위치">
          <span className="ep-label">위치</span>
          <span className="ep-seg">
            {[['top', '기사 위'], ['bottom', '기사 아래']].map(([key, text]) => (
              <button key={key} type="button"
                className={(draft.place || 'top') === key ? 'on' : ''}
                aria-pressed={(draft.place || 'top') === key}
                title={`요소를 ${text}에 놓아요`}
                onClick={() => set({ place: key })}>{text}</button>
            ))}
          </span>
          <label className="ep-page">
            <input type="number" min="1" max="40" value={draft.page + 1}
              aria-label="요소가 실릴 면"
              onChange={(e) => set({
                page: Math.min(39, Math.max(0, Number(e.target.value || 1) - 1)),
              })} />
            <span>면</span>
          </label>
        </div>
      </div>
      <div className="element-property-actions">
        <button type="button" className="primary big" disabled={busy} onClick={onSave}>
          요소 저장
        </button>
        <button type="button" className="element-delete" disabled={busy} onClick={onDelete}>
          삭제
        </button>
      </div>
    </div>
  );
}

/* 신문 전체 디자인 설정: 색상 테마·제호·머리글/바닥글.
   지면 요소 내용 입력은 미리보기 요소 속성 패널에만 둔다. */

function DesignSettings({ form, setForm, showToast }) {
  const design = designOf(form);
  const set = (patch) => setForm({ ...form, ...patch });
  const onLogo = async (file) => {
    if (!file) return;
    try {
      const logo = await compressPhoto(file, 420, 180000, { png: true });
      set({ mastheadLogo: logo });
      showToast('로고 이미지를 넣었어요. 설정 저장을 눌러 적용하세요.');
    } catch { showToast('로고 이미지를 읽지 못했어요. 다른 이미지로 해 주세요.'); }
  };
  return (
    <>
      <h3>색상 테마</h3>
      <div className="theme-grid" role="group" aria-label="색상 테마">
        {THEMES.map((t) => (
          <button key={t.id} type="button"
            className={`theme-card${design.theme === t.id ? ' on' : ''}`}
            aria-pressed={design.theme === t.id}
            style={{ background: t.bg, color: t.ink, borderColor: t.accent }}
            onClick={() => set({ theme: t.id })}>
            <span className="theme-swatch" style={{ background: t.accent }} />
            <strong>{t.name}</strong>
            <span style={{ color: t.muted }}>제호 · 제목 · 구분선</span>
          </button>
        ))}
      </div>

      <h3>제호 꾸미기</h3>
      <div className="segmented" role="group" aria-label="제호 글꼴">
        {MASTHEAD_FONTS.map(([key, label]) => (
          <button key={key} type="button" className={design.mastheadFont === key ? 'on' : ''}
            aria-pressed={design.mastheadFont === key}
            onClick={() => set({ mastheadFont: key })}>{label}</button>
        ))}
      </div>
      <div className="settings-grid">
        <label>제호 크기 {design.mastheadScale}%
          <input type="range" min="65" max="150" step="5" value={design.mastheadScale}
            onChange={(e) => set({ mastheadScale: Number(e.target.value) })} />
        </label>
        <label>제호 색
          <span className="row">
            <input type="color" value={design.mastheadColor || themeOf(design.theme).ink}
              onChange={(e) => set({ mastheadColor: e.target.value })} />
            <button type="button" onClick={() => set({ mastheadColor: '' })}>테마 색</button>
          </span>
        </label>
        <label>로고 이미지
          <input type="file" accept="image/*" onChange={(e) => onLogo(e.target.files?.[0])} />
        </label>
      </div>
      {design.mastheadLogo && (
        <div className="row wrap">
          <img className="masthead-logo-preview" src={design.mastheadLogo} alt="제호 로고 미리보기" />
          <button type="button" onClick={() => set({ mastheadLogo: '' })}>로고 빼기</button>
        </div>
      )}
      <label className="check-row">
        <input type="checkbox" checked={design.showHeaderFooter}
          onChange={(e) => set({ showHeaderFooter: e.target.checked })} />
        머리글·바닥글 보이기 <span className="step-optional">면마다 쪽번호·날짜·신문 이름</span>
      </label>
      <label className="check-row">
        <input type="checkbox" checked={design.pageFill}
          onChange={(e) => set({ pageFill: e.target.checked })} />
        면 채우기 <span className="step-optional">단 균형·세로 맞춤으로 빈 구석 줄이기</span>
      </label>

    </>
  );
}

/* 신문 설정 폼: 미리보기 옆 패널(현재 호)과 지난호 미리보기 패널이 함께 쓴다.
   값을 바꾸면 패널을 연 화면의 지면에 바로 반영되고, 저장은 버튼으로 한다. */
function NewspaperSettingsFields({
  form, setForm, showToast, isPastEdit, visibleIssue, currentIssue, onSave, busy,
}) {
  return (
    <>
{isPastEdit ? (
  <div className="past-edit-banner" role="status">
    <strong>제{visibleIssue}호(지난호) 설정 편집 중</strong>
    <span>
      여기서 바꾸면 제{visibleIssue}호 발행 스냅샷에만 반영돼요.
      지금 만드는 제{currentIssue}호 설정은 바뀌지 않아요.
    </span>
  </div>
) : (
  <p className="hint">
    지금 만드는 제{currentIssue}호 설정이에요. 발행할 때 이 설정이
    그 호 스냅샷으로 저장되고, 이미 발행한 호는 각자 스냅샷을 유지해요.
  </p>
)}
<div className="settings-grid">
  <label>신문 이름 <span className="label-note">{isPastEdit ? '이 호 제호' : '제호'}</span>
    <input value={form.name || ''} maxLength={40}
      onChange={(e) => setForm({ ...form, name: e.target.value })} />
  </label>
  <label>발행일
    <input type="date" value={form.date}
      onChange={(e) => setForm({ ...form, date: e.target.value })} />
  </label>
  <label>호수
    <input value={form.issue} inputMode="numeric" disabled={isPastEdit}
      onChange={(e) => setForm({
        ...form, issue: e.target.value.replace(/\D/g, '').slice(0, 3),
      })} />
  </label>
  <label>발행처 <span className="label-note">학교·학급</span>
    <input value={form.publisher} maxLength={60}
      placeholder="예: OO초등학교 5학년 2반"
      onChange={(e) => setForm({ ...form, publisher: e.target.value })} />
  </label>
  <label>발행인 <span className="label-note">담임 선생님</span>
    <input value={form.editorName} maxLength={40}
      placeholder="예: 김선생"
      onChange={(e) => setForm({ ...form, editorName: e.target.value })} />
  </label>
</div>
<label>편집장의 말 <span className="label-note">선택 · 마지막 면에 실려요</span>
  <textarea rows={4} value={form.editorNote} maxLength={1000}
    placeholder="이번 호를 내며 학생들에게 전할 말을 적어 주세요."
    onChange={(e) => setForm({ ...form, editorNote: e.target.value })} />
</label>

<h3>지면 스타일</h3>
<div className="style-cards" role="group" aria-label="지면 스타일">
  {SHEET_STYLES.map(([key, label, desc]) => (
    <button key={key} type="button"
      className={`style-card style-${key}${form.sheetStyle === key ? ' on' : ''}`}
      aria-pressed={form.sheetStyle === key}
      onClick={() => setForm({ ...form, sheetStyle: key })}>
      <strong>{label}</strong>
      <span>{desc}</span>
    </button>
  ))}
</div>

<h3>컬러 · 흑백</h3>
<div className="segmented" role="group" aria-label="컬러 흑백">
  {[['color', '컬러'], ['mono', '흑백']].map(([key, label]) => (
    <button key={key} type="button"
      className={form.colorMode === key ? 'on' : ''}
      aria-pressed={form.colorMode === key}
      onClick={() => setForm({ ...form, colorMode: key })}>{label}</button>
  ))}
</div>

<h3>신문 언어</h3>
<div className="segmented" role="group" aria-label="신문 언어">
  {[['ko', '한국어'], ['en', 'English']].map(([key, label]) => (
    <button key={key} type="button"
      className={form.language === key ? 'on' : ''}
      aria-pressed={form.language === key}
      onClick={() => setForm({ ...form, language: key })}>{label}</button>
  ))}
</div>
<p className="hint">제호·날짜·호수 같은 지면 고정 문구만 바뀌어요. 기사 내용은 그대로예요.</p>

<h3>인쇄 크기</h3>
<div className="segmented" role="group" aria-label="인쇄 크기">
  {['A2', 'A3', 'A4'].map((s) => (
    <button key={s} type="button"
      className={form.size === s ? 'on' : ''}
      aria-pressed={form.size === s}
      onClick={() => setForm({ ...form, size: s })}>{s}</button>
  ))}
</div>
<p className="hint">지면은 고른 크기의 비율로 짜이고, 인쇄 창에서 그 크기로 맞춰 인쇄해요. A2는 대판이라 한 면에 기사가 더 많이 들어가요.</p>

<DesignSettings form={form} setForm={setForm}
  showToast={showToast} />
<h3>지면 템플릿</h3>
<p className="hint">
  템플릿은 미리보기 화면에서 면(1면, 2면, 3면…)을 골라 예시를 보고 정해요.
  지금은 {pageLayoutsOf(form).map((entry, i) => (
    `${i + 1}면 ${templateOf(entry.template).name}`)).join(' · ')}이에요.
  쪽이 늘면 새 면은 마지막 면 템플릿을 따르고,
  발행하면 그 호 템플릿으로 저장돼 지난호는 그때 모습으로 남아요.
</p>
<details className="layout-details">
  <summary>세부 조절 (면별 밀도 · 단 수)</summary>
  <p className="hint">템플릿을 고르면 밀도와 단 수가 함께 정해져요. 여기서 면마다 따로 바꿀 수도 있어요.</p>
  {pageLayoutsOf(form).map((entry, pageIdx) => {
    const setEntry = (patch) => {
      const next = pageLayoutsOf(form)
        .map((e, i) => (i === pageIdx ? { ...e, ...patch } : e));
      setForm({ ...form, pageLayouts: next });
    };
    const label = `${pageIdx + 1}면`;
    return (
      <div key={pageIdx} className="layout-row">
        <strong>{label} <small>{templateOf(entry.template).name}</small></strong>
        <div className="segmented" role="group" aria-label={`${label} 밀도`}>
          {[['roomy', '여유 있게'], ['normal', '보통'], ['compact', '촘촘하게']].map(([key, text]) => (
            <button key={key} type="button"
              className={entry.density === key ? 'on' : ''}
              aria-pressed={entry.density === key}
              onClick={() => setEntry({ density: key })}>{text}</button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label={`${label} 일반 기사 단 수`}>
          {[2, 3].map((n) => (
            <button key={n} type="button"
              className={entry.columns === n ? 'on' : ''}
              aria-pressed={entry.columns === n}
              onClick={() => setEntry({ columns: n })}>{n}단</button>
          ))}
        </div>
      </div>
    );
  })}
</details>

<button className="primary big" disabled={busy} onClick={onSave}>설정 저장</button>
    </>
  );
}

/* 현재 호 신문 설정 저장(미리보기 패널·편집실 공용). 호수 변경 시 기사 이동과
   규칙 게시 전 폴백(면 채우기만 빼기 → 레이아웃·디자인 빼기)을 포함한다. */
async function saveCurrentRoomSettings({ room, form: f, onRoomChange, showToast, setBusy }) {
  if (!f) return false;
  if (!validIssueInput(f.issue)) { showToast('호수는 1~999 숫자로 입력해 주세요.'); return false; }
  if (!f.date) { showToast('발행일을 골라 주세요.'); return false; }
  const name = (f.name || '').trim().slice(0, 40);
  if (!name) { showToast('신문 이름을 입력해 주세요.'); return false; }
  const currentIssue = String(room.issue);
  const publishedIssues = publishedOf(room);
  const publishedEmpty = publishedIssues.length === 0;
  if (f.issue !== currentIssue
    && publishedIssues.some((r) => r.issue === f.issue)) {
    showToast(`제${f.issue}호는 이미 발행한 호예요. 발행한 호수와 겹치지 않게 해 주세요.`);
    return false;
  }
  let moveCount = 0;
  let moveFilter = null;
  if (f.issue !== currentIssue) {
    try {
      moveFilter = await unpublishedArticleFilter(room, currentIssue);
      moveCount = await countIssueArticles(
        room.code, currentIssue, publishedEmpty, moveFilter);
    } catch {
      // 0건으로 넘기면 기사는 두고 호수만 바뀌어 기사가 화면에서 사라진다.
      showToast('옮길 기사를 확인하지 못해 호수를 바꾸지 않았어요. 인터넷 연결을 확인하고 다시 해 주세요.');
      return false;
    }
    if (moveCount > 0
      && !confirm(`제${currentIssue}호 기사 ${moveCount}건을 제${f.issue}호로 함께 옮겨요. `
        + '발행으로 호수를 올리는 게 안전해요. 그래도 바꿀까요?')) return false;
  }
  const layouts = pageLayoutsOf(f);
  const data = {
    name, date: f.date, issue: f.issue, size: f.size,
    sheetStyle: f.sheetStyle, colorMode: f.colorMode, language: f.language,
    publisher: f.publisher.trim().slice(0, 60),
    editorName: f.editorName.trim().slice(0, 40),
    editorNote: f.editorNote.trim().slice(0, 1000),
    densityFirst: layouts[0].density, columnsFirst: columnsOf(layouts[0].columns),
    densityRest: (layouts[1] || layouts[0]).density,
    columnsRest: columnsOf((layouts[1] || layouts[0]).columns),
    templateFirst: layouts[0].template,
    templateRest: (layouts[1] || layouts[0]).template,
    pageLayouts: layouts, ...designOf(f),
    acceptingArticles: f.acceptingArticles,
  };
  const roomRef = doc(db, 'rooms', room.code);
  setBusy(true);
  try {
    if (f.issue !== currentIssue && moveCount > 0) {
      await moveIssueArticles(
        room.code, currentIssue, f.issue, publishedEmpty, moveFilter);
    }
    await updateDoc(roomRef, { ...data, teacherProof: deleteField() });
    onRoomChange(data);
    showToast('신문 설정을 저장했어요.');
    return true;
  } catch (e) {
    if (e?.code === 'permission-denied') {
      // 면 채우기 필드만 새 규칙이 필요한 경우: 그것만 빼고 저장한다.
      try {
        const { pageFill, ...noFill } = data;
        await updateDoc(roomRef, { ...noFill, teacherProof: deleteField() });
        onRoomChange(noFill);
        showToast('설정을 저장했어요. 다만 면 채우기는 새 규칙을 게시한 뒤에 저장돼요.');
        return true;
      } catch { /* 아래 전체 폴백으로 */ }
      // 레이아웃·디자인 필드 규칙 게시 전이면 그것만 빼고 저장한다.
      try {
        const {
          densityFirst, columnsFirst, densityRest, columnsRest,
          templateFirst, templateRest, pageLayouts, theme, mastheadFont,
          mastheadScale, mastheadColor, mastheadLogo, showHeaderFooter,
          elements, pageFill, ...restData
        } = data;
        await updateDoc(roomRef, { ...restData, teacherProof: deleteField() });
        onRoomChange(restData);
        showToast('설정을 저장했어요. 다만 템플릿·디자인 설정은 새 규칙을 게시한 뒤에 저장돼요.');
        return true;
      } catch { /* 아래 실패 안내로 */ }
    }
    showToast(e?.code === 'permission-denied'
      ? '설정 저장이 거부됐어요. 이 기자실의 주인 계정인지 확인해 주세요.'
      : `설정 저장 실패: ${e.message}`);
    return false;
  } finally { setBusy(false); }
}

function Teacher({ room, authUser, onLogin, onRoomChange, showToast, goPreview, initialArchive, initialTab, initialLastPublished, onRoomDeleted }) {
  const [articles, setArticles] = useState([]);
  const [studentsText, setStudentsText] = useState('');
  const [geminiKey, setGeminiKeyState] = useState(getGeminiKey());
  const [polish, setPolish] = useState(null); // {id, before, after}
  const [editing, setEditing] = useState(null);
  const [rejecting, setRejecting] = useState(null); // {id, reason} 반려 사유 입력 중
  const [busy, setBusy] = useState(false);
  const [newStudent, setNewStudent] = useState('');
  const [editingStudent, setEditingStudent] = useState(null); // {idx, value}
  const [archive, setArchive] = useState(initialArchive || null); // null | 'all' | 호수 문자열
  const [archiveSize, setArchiveSize] = useState(null);
  const [includeCurrent, setIncludeCurrent] = useState(true);
  const [editIssue, setEditIssue] = useState(null); // null=현재 호, 문자열=지난호 편집 중
  const [archiveArticles, setArchiveArticles] = useState({}); // 호수 -> 승인 기사 배열
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveCounts, setArchiveCounts] = useState({}); // 호수 -> 승인 기사 수
  const [roomCount, setRoomCount] = useState(null); // 내 기자실 개수(불러온 뒤)
  const [showCreate, setShowCreate] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all'); // all|pending|approved|rejected
  const [articleLayout, setArticleLayout] = useState(() => {
    try { return localStorage.getItem('cn-article-layout') === 'grid' ? 'grid' : 'list'; }
    catch { return 'list'; }
  });
  useEffect(() => {
    try { localStorage.setItem('cn-article-layout', articleLayout); } catch {}
  }, [articleLayout]);
  const [tab, setTab] = useState(initialTab || 'papers'); // papers|articles|invite|roster|ai|rooms (신문 설정은 미리보기 패널)
  const [archiveFrom, setArchiveFrom] = useState('papers'); // 지난호 미리보기를 연 곳
  const [archiveSettingsOpen, setArchiveSettingsOpen] = useState(false);
  // 지난호 미리보기 요소 속성 패널(현재 호 미리보기와 같은 방식)
  const [archiveElementId, setArchiveElementId] = useState(null);
  const [archiveElementDraft, setArchiveElementDraft] = useState(null);
  const [archiveElementAddOpen, setArchiveElementAddOpen] = useState(false);
  // 지난호 템플릿 갤러리: 현재 호와 같은 방식으로 면을 골라 그 호
  // 발행 스냅샷에만 적용한다. 저장 실패 시 화면 적용은 override로 유지.
  const [archiveGalleryOpen, setArchiveGalleryOpen] = useState(false);
  const [archiveTargetPage, setArchiveTargetPage] = useState(0);
  const [archiveTplOverride, setArchiveTplOverride] = useState(null);
  const archiveElementAddRef = useRef(null);
  const clearArchiveElementPanel = () => {
    setArchiveElementId(null);
    setArchiveElementDraft(null);
  };
  useEffect(() => {
    clearArchiveElementPanel();
    setArchiveGalleryOpen(false);
    setArchiveTargetPage(0);
    setArchiveTplOverride(null);
  }, [archive]);
  useEffect(() => {
    if (!archiveElementAddOpen) return undefined;
    const onDoc = (e) => {
      if (archiveElementAddRef.current
        && !archiveElementAddRef.current.contains(e.target)) {
        setArchiveElementAddOpen(false);
      }
    };
    const onKey = (e) => { if (e.key === 'Escape') setArchiveElementAddOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [archiveElementAddOpen]);
  const [expandedId, setExpandedId] = useState(null); // 기사 검토에서 본문을 펼친 기사
  const [issueThumbs, setIssueThumbs] = useState({}); // 호수 -> 썸네일 재료
  const thumbCacheRef = useRef({}); // 호수 -> 썸네일 재료 캐시(탭 재방문 시 재읽기 방지)
  const [currentCounts, setCurrentCounts] = useState(null); // {total, approved, pending}
  const [settingsForm, setSettingsForm] = useState(null);
  const [publicViews, setPublicViews] = useState({}); // pubId -> 학부모 조회수
  const [archiveSnapshots, setArchiveSnapshots] = useState({}); // 호수 -> 발행 스냅샷
  // 스냅샷까지 다 읽은 지난호('기자실/호수'). 이 값과 맞을 때만 편집·저장을 연다.
  // 읽기 전에 저장하면 빈 로고·요소가 발행 스냅샷을 덮어쓴다.
  const [archiveReady, setArchiveReady] = useState('');
  const [archiveFailed, setArchiveFailed] = useState(false);
  const [archiveRetry, setArchiveRetry] = useState(0);
  const migratedRoomRef = useRef('');
  const [qrModal, setQrModal] = useState(null); // {title,big,note,link} QR 크게 보기 창
  const [lastPublished, setLastPublished] = useState(initialLastPublished || null); // 방금 발행한 호
  const isTeacherAccount = Boolean(authUser && !authUser.isAnonymous);
  // 구글 계정이 이 기자실의 주인일 때만 편집 화면을 연다.
  const loggedIn = Boolean(room && isTeacherAccount && room.ownerUid === authUser.uid);

  const currentIssue = room ? String(room.issue) : null;
  const isPastEdit = editIssue !== null && editIssue !== currentIssue;
  const visibleIssue = isPastEdit ? editIssue : currentIssue;
  const publishedIssues = publishedOf(room);
  const publishedEmpty = publishedIssues.length === 0;
  const publishedKey = publishedIssues.map((r) => r.issue).join(',');
  // 옛 기록이 스냅샷 문서로 옮겨지면 기록에서 로고·요소가 빠진다. 그때 열려
  // 있던 지난호가 빈 값으로 저장되지 않게 이 값이 바뀌면 다시 읽는다.
  const snapshotKey = publishedIssues.filter((r) => r.hasSnapshot)
    .map((r) => r.issue).join(',');

  useEffect(() => {
    if (!loggedIn) return;
    setStudentsText(studentsOf(room).join('\n'));
  }, [loggedIn, room?.code]); // eslint-disable-line react-hooks/exhaustive-deps

  // 검토 목록은 보고 있는 호수의 기사만 읽는다(호가 쌓여도 읽기량이 늘지 않게).
  // 아직 발행 기록이 없으면 모든 기사가 현재 호(issue 없는 옛 기사 포함)라 전체를 읽는다.
  useEffect(() => {
    if (!loggedIn || !visibleIssue) return;
    const col = collection(db, 'rooms', room.code, 'articles');
    const q = visibleIssue === currentIssue && publishedEmpty
      ? query(col)
      : query(col, where('issue', '==', visibleIssue));
    return onSnapshot(q, (snap) =>
      setArticles(snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byOrder)),
      (e) => showToast(`기사 불러오기 실패: ${e.message}`));
  }, [loggedIn, room?.code, visibleIssue, currentIssue, publishedEmpty]); // eslint-disable-line react-hooks/exhaustive-deps

  // 기존 발행 기록 이전: 로고·요소가 기록에 복사돼 있는 옛 호는
  // 스냅샷 하위 문서로 옮기고 기록을 가볍게 만든다(기자실 문서 용량 보호).
  // 스냅샷 쓰기가 거부되면(규칙 게시 전) 아무것도 바꾸지 않는다.
  useEffect(() => {
    if (!loggedIn || !room?.code || migratedRoomRef.current === room.code) return;
    const heavy = publishedIssues.filter(
      (r) => !r.hasSnapshot && (r.mastheadLogo || r.elements?.length));
    if (heavy.length === 0) { migratedRoomRef.current = room.code; return; }
    migratedRoomRef.current = room.code;
    (async () => {
      try {
        for (const rec of heavy) await writeIssueSnapshot(room.code, rec);
        const nextPublished = publishedIssues.map(
          (r) => (heavy.some((h) => h.issue === r.issue)
            ? slimPublishedRecord(r) : r));
        await updateDoc(doc(db, 'rooms', room.code),
          { publishedIssues: nextPublished, teacherProof: deleteField() });
        onRoomChange({ publishedIssues: nextPublished });
      } catch { /* 규칙 게시 전이면 다음 진입 때 다시 시도한다 */ migratedRoomRef.current = ''; }
    })();
  }, [loggedIn, room?.code, publishedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 학부모 조회수는 publicIssues 문서에 쌓인다. 목록·참여 안내를 열 때 읽어 온다.
  useEffect(() => {
    if (!loggedIn || (tab !== 'papers' && tab !== 'invite')) return;
    // 공개 중단 중에도 ready:false 문서에 조회수가 남아 있어 함께 읽는다.
    const targets = publishedIssues.filter((r) => isPubId(r.pubId));
    if (targets.length === 0) return;
    let alive = true;
    Promise.all(targets.map(async (r) => {
      try {
        const snap = await getDoc(doc(db, 'publicIssues', r.pubId));
        return [r.pubId, snap.exists() ? Math.max(0, Number(snap.data().views) || 0) : 0];
      } catch { return [r.pubId, null]; }
    })).then((entries) => {
      if (!alive) return;
      setPublicViews((prev) => ({
        ...prev,
        ...Object.fromEntries(entries.filter(([, v]) => v !== null)),
      }));
    });
    return () => { alive = false; };
  }, [loggedIn, tab, publishedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 지난 신문 목록의 기사 수는 집계 쿼리로만 센다(기사 본문·사진을 읽지 않음).
  useEffect(() => {
    if (!loggedIn || publishedEmpty) return;
    let alive = true;
    Promise.all(publishedIssues.map(async (r) => {
      try {
        const snap = await getCountFromServer(query(
          collection(db, 'rooms', room.code, 'articles'),
          where('issue', '==', String(r.issue)), where('status', '==', 'approved')));
        return [String(r.issue), snap.data().count];
      } catch { return [String(r.issue), null]; }
    })).then((entries) => { if (alive) setArchiveCounts(Object.fromEntries(entries)); });
    return () => { alive = false; };
  }, [loggedIn, room?.code, publishedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 신문 목록 카드 재료: 호마다 대표 기사 몇 건만 읽어 1면 썸네일을 만들고,
  // 발행 중 호의 기사 수는 집계 쿼리로 센다(본문·사진 전체를 읽지 않음).
  useEffect(() => {
    if (!loggedIn || tab !== 'papers' || !room?.code || !currentIssue) return;
    let alive = true;
    const col = collection(db, 'rooms', room.code, 'articles');
    const fetchThumb = async (issue, published) => {
      const approvedQuery = publishedEmpty && !published
        ? query(col, where('status', '==', 'approved'), limit(3))
        : query(col, where('issue', '==', String(issue)),
            where('status', '==', 'approved'), limit(3));
      let snap = await getDocs(approvedQuery);
      if (snap.empty && !published) {
        // 발행 중 호는 승인 기사가 아직 없어도 검토 중 기사로 1면을 보여 준다.
        snap = await getDocs(publishedEmpty
          ? query(col, limit(3))
          : query(col, where('issue', '==', String(issue)), limit(3)));
      }
      return [String(issue),
        thumbOfArticles(snap.docs.map((d) => ({ id: d.id, ...d.data() })))];
    };
    const wanted = [[currentIssue, false],
      ...publishedIssues.map((r) => [r.issue, true])];
    const cached = {};
    const missing = [];
    for (const [iss, pub] of wanted) {
      if (thumbCacheRef.current[String(iss)]) cached[String(iss)] = thumbCacheRef.current[String(iss)];
      else missing.push([iss, pub]);
    }
    if (Object.keys(cached).length) setIssueThumbs((prev) => ({ ...prev, ...cached }));
    Promise.all(missing.map(([iss, pub]) => fetchThumb(iss, pub)))
      .then((entries) => {
        if (!alive) return;
        const obj = Object.fromEntries(entries);
        Object.assign(thumbCacheRef.current, obj);
        setIssueThumbs((prev) => ({ ...prev, ...obj }));
      })
      .catch((e) => { if (alive) showToast(`신문 썸네일 불러오기 실패: ${e.message}`); });
    const countOf = async (status) => {
      const parts = [];
      if (!publishedEmpty) parts.push(where('issue', '==', currentIssue));
      if (status) parts.push(where('status', '==', status));
      const snap = await getCountFromServer(query(col, ...parts));
      return snap.data().count;
    };
    Promise.all([countOf(''), countOf('approved'), countOf('pending')])
      .then(([total, approved, pending]) => {
        if (alive) setCurrentCounts({ total, approved, pending });
      })
      .catch(() => { if (alive) setCurrentCounts(null); });
    return () => { alive = false; };
  }, [loggedIn, tab, room?.code, currentIssue, publishedEmpty, publishedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 지난 신문 보기/PDF는 열 때 필요한 호수의 승인 기사만 읽는다.
  useEffect(() => {
    if (!loggedIn || !archive) return;
    let alive = true;
    setArchiveLoading(true);
    setArchiveReady(''); setArchiveFailed(false);
    const issues = archive === 'all'
      ? [...publishedIssues.map((r) => String(r.issue)),
         ...(includeCurrent ? [currentIssue] : [])]
      : [archive];
    Promise.all(issues.map(async (iss) => {
      const col = collection(db, 'rooms', room.code, 'articles');
      const q = iss === currentIssue && publishedEmpty
        ? query(col, where('status', '==', 'approved'))
        : query(col, where('issue', '==', iss), where('status', '==', 'approved'));
      const snap = await getDocs(q);
      return [iss, snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byOrder)];
    })).then(async (entries) => {
      // 로고·요소가 분리 저장된 호는 스냅샷 문서를 읽어 지면에 합친다.
      let failed = false;
      const snaps = await Promise.all(issues.map(async (iss) => {
        const rec = publishedIssues.find((r) => String(r.issue) === iss);
        try {
          return [iss, await readIssueSnapshot(room.code, iss, rec?.hasSnapshot)];
        } catch { failed = true; return [iss, null]; }
      }));
      if (alive) {
        setArchiveFailed(failed);
        if (!failed) setArchiveReady(`${room.code}/${archive}`);
        setArchiveArticles(Object.fromEntries(entries));
        setArchiveSnapshots(Object.fromEntries(snaps.filter(([, v]) => v)));
        setArchiveLoading(false);
      }
    }).catch((e) => {
      if (alive) {
        setArchiveLoading(false); setArchiveFailed(true);
        showToast(`지난 신문 불러오기 실패: ${e.message}`);
      }
    });
    return () => { alive = false; };
  }, [loggedIn, archive, archiveRetry, includeCurrent, room?.code, currentIssue, publishedEmpty, publishedKey, snapshotKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentJoinCode = joinCodeOf(room);

  const googleLogin = async () => {
    setBusy(true);
    try {
      await signInWithGoogle();
      showToast('구글 계정으로 로그인했어요.');
    } catch (e) { showToast(googleLoginError(e)); }
    finally { setBusy(false); }
  };

  const googleLogout = async () => {
    setBusy(true);
    try { await signOutTeacher(); showToast('로그아웃했어요.'); }
    catch (e) { showToast(`로그아웃 실패: ${e.message}`); }
    finally { setBusy(false); }
  };

  if (!loggedIn) {
    // 구글 로그인한 선생님은 기자실이 열려 있지 않아도(기자실 삭제 후·처음 진입)
    // 편집실 메뉴가 통째로 사라지지 않게 사이드메뉴를 그대로 보여 준다.
    // 기자실을 골라 열면 나머지 메뉴가 활성화된다.
    if (isTeacherAccount) {
      return (
        <div className="teacher-shell">
          <aside className="teacher-menu no-print">
            <nav className="side-menu" aria-label="편집실 메뉴">
              {[['rooms', '내 기자실'], ['papers', '신문 목록'], ['articles', '기사 검토'],
                ['roster', '명단'], ['invite', '참여 안내'],
                ['ai', 'AI 설정']].map(([key, label]) => (
                <button key={key} type="button"
                  aria-current={key === 'rooms' ? 'page' : undefined}
                  className={`${key === 'rooms' ? 'on side-menu-small' : ''}`}
                  title={key === 'rooms' ? undefined : '기자실을 먼저 열어 주세요'}
                  onClick={() => {
                    if (key !== 'rooms') {
                      showToast('기자실을 먼저 열어 주세요. 아래 내 기자실 목록에서 기자실 열기를 누르거나 새 기자실을 만들어 주세요.');
                    }
                    document.getElementById('teacher-rooms-card')
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}>
                  {label}
                </button>
              ))}
            </nav>
            <div className="workbook-download">
              <strong>기사 초고 워크북</strong>
              <div>
                <button type="button" onClick={() => downloadWorkbook('hwpx')}>한글 받기</button>
                <button type="button" onClick={() => downloadWorkbook('pdf')}>PDF 받기</button>
              </div>
            </div>
            <p className="side-menu-room">
              {authUser.displayName || '선생님'} 선생님
            </p>
          </aside>
          <div className="teacher-content">
            <main className="card rooms-card" id="teacher-rooms-card">
              <p className="role-tag">선생님용</p>
              <h2>기자실 열기</h2>
              <div className="account-row">
                <span>{authUser.displayName || '선생님'} · {authUser.email}</span>
                <button type="button" disabled={busy} onClick={googleLogout}>로그아웃</button>
              </div>
              <p className="hint">
                기자실을 골라 편집실을 열면 왼쪽 메뉴의 신문 목록·기사 검토·명단·참여 안내를 쓸 수 있어요.
              </p>
              <MyRooms authUser={authUser} showToast={showToast} onEnter={onLogin}
                onDeleted={onRoomDeleted} onRoomsLoaded={setRoomCount} autoEnterSingle
                onCreate={roomCount === 0 || showCreate ? undefined : () => setShowCreate(true)} />
              {roomCount !== null && (roomCount === 0 || showCreate) && (
                <CreateRoomForm authUser={authUser} showToast={showToast} onRoomReady={onLogin} />
              )}
            </main>
          </div>
        </div>
      );
    }
    return (
      <main className="card narrow teacher-login">
        <p className="role-tag">선생님용</p>
        <h2>기자실 열기</h2>
        <p className="hint login-hint">선생님은 구글 계정으로 로그인해요. 어느 기기에서든 로그인하면 내 기자실이 바로 열려요.</p>
        <GoogleButton busy={busy} onClick={googleLogin} />
      </main>
    );
  }

  const roomRef = doc(db, 'rooms', room.code);
  const artRef = (id) => doc(db, 'rooms', room.code, 'articles', id);
  // 주인(구글 uid)이므로 증명 없이 쓴다. 규칙이 ownerUid를 대조한다.
  // 옛 문서에 teacherProof 필드가 남아 있으면 규칙이 거부하므로,
  // 모든 주인 쓰기에서 그 필드를 함께 지운다.
  const writeDoc = async (ref, data) => {
    await updateDoc(ref, { ...data, teacherProof: deleteField() });
  };
  const visibleArticles = articles.filter((a) => issueOf(a, room) === visibleIssue);
  const currentArticles = isPastEdit ? [] : visibleArticles;
  const counts = {
    all: visibleArticles.filter((a) => a.status !== 'rejected').length,
    pending: visibleArticles.filter((a) => a.status === 'pending').length,
    approved: visibleArticles.filter((a) => a.status === 'approved').length,
    rejected: visibleArticles.filter((a) => a.status === 'rejected').length,
  };
  // 전체 목록에서는 반려 기사를 숨긴다(반려 칩에서만 보인다).
  // 학생이 고쳐 다시 제출하면 검토 중이 돼 전체 목록에 다시 나타난다.
  const listedArticles = statusFilter === 'all'
    ? visibleArticles.filter((a) => a.status !== 'rejected')
    : visibleArticles.filter((a) => a.status === statusFilter);
  // 명단 대비 제출 현황판: 보고 있는 호 기사 기준으로 학생별 제출 여부와
  // 승인/검토 중/반려 수를 센다. 명단에 없는 이름으로 낸 기사도 따로 센다.
  const rosterStudents = studentsOf(room);
  const boardRows = rosterStudents.map((name) => {
    const mine = visibleArticles.filter((a) => textOf(a.author).trim() === name);
    return {
      name, total: mine.length,
      pending: mine.filter((a) => a.status === 'pending').length,
      approved: mine.filter((a) => a.status === 'approved').length,
      rejected: mine.filter((a) => a.status === 'rejected').length,
    };
  });
  const notSubmitted = boardRows.filter((r) => r.total === 0);
  const extraAuthors = [...new Set(visibleArticles
    .map((a) => textOf(a.author).trim())
    .filter((n) => n && !rosterStudents.includes(n)))];
  const openIssueEdit = (issue) => {
    setEditing(null); setPolish(null); setArchive(null); setStatusFilter('all');
    setEditIssue(String(issue) === currentIssue ? null : String(issue));
    setTab('articles');
  };
  const openArchive = (value, from) => {
    setArchiveFrom(from === 'articles' ? 'articles' : 'papers');
    setArchive(value);
  };
  const closeArchive = () => { setArchive(null); setArchiveSettingsOpen(false); setTab(archiveFrom); };
  const approvedCountOf = (issue) => archiveCounts[String(issue)] ?? '…';
  // 내 기자실 메뉴에서 기자실 전환: 현재 기자실 상태를 새 기자실으로 바꾸고 편집 상태를 비운다.
  // 발행한 호 칩으로 들어오면 그 호 지면을 바로 연다.
  const switchRoom = (code, data, intent) => {
    setEditing(null); setPolish(null); setEditIssue(null);
    setStatusFilter('all'); setSettingsForm(null); setArticles([]);
    setArchive(intent?.archiveIssue ? String(intent.archiveIssue) : null);
    setTab('papers');
    onLogin(code, data, intent);
    if (code !== room.code) showToast(`'${data.name}' 기자실로 전환했어요.`);
  };

  const setStatus = async (a, status, rejectReason = '') => {
    if (isPastEdit && status === 'approved') {
      showToast('이미 발행된 호는 여기서 승인할 수 없어요. "현재 호로 복사"를 이용해 주세요.');
      return;
    }
    try {
      // 반려 사유는 학생 "내가 쓴 기사"에 보인다. 승인하면 사유를 지운다.
      await writeDoc(artRef(a.id), status === 'rejected'
        ? { status, rejectReason: rejectReason.trim().slice(0, 300) }
        : { status, rejectReason: deleteField() });
      delete thumbCacheRef.current[String(visibleIssue)];
      setRejecting(null);
      showToast(status === 'approved'
        ? `'${textOf(a.title, '제목 없음')}' 기사에 승인 도장을 찍었어요.`
        : `'${textOf(a.title, '제목 없음')}' 기사를 반려했어요.`);
    } catch (e) { showToast(`변경 실패: ${e.message}`); }
  };

  // 지난호의 대기 기사를 현재 호로 복사(원본은 유지, 현재 호에 pending으로 새로 생성).
  const copyToCurrentIssue = async (a) => {
    if (!confirm(`'${textOf(a.title, '제목 없음')}' 기사를 현재 제${currentIssue}호로 복사할까요?\n원본은 제${visibleIssue}호에 그대로 남고, 제${currentIssue}호 검토 중 기사로 추가돼요.`)) {
      return;
    }
    setBusy(true);
    try {
      const payload = {
        type: textOf(a.type, '학급 소식').slice(0, 20),
        title: textOf(a.title, '제목 없음').slice(0, 200),
        subtitle: textOf(a.subtitle).slice(0, 200),
        body: textOf(a.body).slice(0, 10000),
        useQuote: a.useQuote === true,
        quote: textOf(a.quote).slice(0, 120),
        photo: typeof a.photo === 'string' && a.photo.startsWith('data:image/') ? a.photo : '',
        photoCaption: textOf(a.photoCaption).slice(0, 200),
        author: textOf(a.author, '이름 없음').slice(0, 50),
        status: 'pending',
        issue: currentIssue,
        order: Date.now(),
        createdAt: serverTimestamp(),
      };
      if (typeof a.uid === 'string' && a.uid && a.uid.length <= 128) payload.uid = a.uid;
      if (hasManualPhotoSize(a)) payload.photoSize = Math.round(Number(a.photoSize));
      if (hasManualPhotoPos(a)) payload.photoPos = a.photoPos;
      payload.titleScale = titleScaleOf(a); payload.articleSpan = articleSpanOf(a);
      const cps = photoStyleOf(a);
      payload.photoCropX = cps.cropX; payload.photoCropY = cps.cropY;
      payload.photoCropZoom = cps.cropZoom; payload.photoRadius = cps.radius;
      payload.photoFilter = cps.filter;
      try {
        await addDoc(collection(db, 'rooms', room.code, 'articles'), payload);
      } catch (e) {
        // 사진 위치 규칙 게시 전이면 위치만 빼고 복사한다.
        if (e?.code !== 'permission-denied') throw e;
        const {
          photoPos, titleScale, articleSpan, photoCropX, photoCropY,
          photoCropZoom, photoRadius, photoFilter, ...rest
        } = payload;
        await addDoc(collection(db, 'rooms', room.code, 'articles'), rest);
      }
      showToast(`'${textOf(a.title, '제목 없음')}' 기사를 제${currentIssue}호로 복사했어요.`);
    } catch (e) { showToast(`복사 실패: ${e.message}`); }
    finally { setBusy(false); }
  };

  // 지난호 복제: 승인 기사를 현재 호 검토 중으로 복사하고, 그 호의
  // 템플릿·디자인 설정을 현재 호에 적용한다. 원본 지난호는 그대로다.
  const duplicatePastIssue = async (rec) => {
    if (!rec) return;
    setBusy(true);
    try {
      const source = await fetchIssueApprovedArticles(
        room.code, rec.issue, publishedEmpty);
      const currentSnap = await getDocs(query(
        collection(db, 'rooms', room.code, 'articles'),
        where('issue', '==', currentIssue)));
      const currentCount = currentSnap.size;
      if (!confirm(
        `제${rec.issue}호 승인 기사 ${source.length}건을 현재 제${currentIssue}호로 복제할까요?\n`
        + '복제 기사는 검토 중 상태로 들어가고, 제'
        + `${rec.issue}호 템플릿·색상 테마·제호·지면 요소가 현재 호에 적용돼요.`
        + (currentCount > 0 ? `\n현재 호 기사 ${currentCount}건은 지워지지 않고 뒤에 붙어요.` : ''))) return;
      // 기사를 쓰기 전에 읽는다. 나중에 실패하면 기사만 복제된 채 남는다.
      const fullRec = await withIssueSnapshot(room.code, rec);
      const baseOrder = Date.now();
      const payloads = source.map((a, idx) => {
        const payload = {
          type: textOf(a.type, '학급 소식').slice(0, 20),
          title: textOf(a.title, '제목 없음').slice(0, 200),
          subtitle: textOf(a.subtitle).slice(0, 200),
          body: textOf(a.body).slice(0, 10000),
          useQuote: a.useQuote === true,
          quote: textOf(a.quote).slice(0, 120),
          photo: typeof a.photo === 'string' && a.photo.startsWith('data:image/') ? a.photo : '',
          photoCaption: textOf(a.photoCaption).slice(0, 200),
          author: textOf(a.author, '이름 없음').slice(0, 50),
          status: 'pending', issue: currentIssue,
          order: baseOrder + idx * 10, createdAt: serverTimestamp(),
          titleScale: titleScaleOf(a), articleSpan: articleSpanOf(a),
          photoCropX: photoStyleOf(a).cropX, photoCropY: photoStyleOf(a).cropY,
          photoCropZoom: photoStyleOf(a).cropZoom,
          photoRadius: photoStyleOf(a).radius, photoFilter: photoStyleOf(a).filter,
        };
        if (typeof a.uid === 'string' && a.uid && a.uid.length <= 128) payload.uid = a.uid;
        if (hasManualPhotoSize(a)) payload.photoSize = Math.round(Number(a.photoSize));
        if (hasManualPhotoPos(a)) payload.photoPos = a.photoPos;
        return payload;
      });
      const writePayloads = async (items) => {
        for (let i = 0; i < items.length; i += 20) {
          const batch = writeBatch(db);
          items.slice(i, i + 20).forEach((payload) => batch.set(
            doc(collection(db, 'rooms', room.code, 'articles')), payload));
          await batch.commit();
        }
      };
      try {
        await writePayloads(payloads);
      } catch (e) {
        if (e?.code !== 'permission-denied') throw e;
        await writePayloads(payloads.map((payload) => {
          const {
            photoPos, titleScale, articleSpan, photoCropX, photoCropY,
            photoCropZoom, photoRadius, photoFilter, ...rest
          } = payload;
          return rest;
        }));
      }
      const layouts = pageLayoutsOf(fullRec);
      const designData = {
        size: sizeOf(fullRec.size || room.size),
        sheetStyle: fullRec.sheetStyle || roomSettings.sheetStyle,
        colorMode: fullRec.colorMode || roomSettings.colorMode,
        language: fullRec.language || roomSettings.language,
        pageLayouts: layouts,
        templateFirst: layouts[0].template,
        densityFirst: layouts[0].density, columnsFirst: columnsOf(layouts[0].columns),
        templateRest: (layouts[1] || layouts[0]).template,
        densityRest: (layouts[1] || layouts[0]).density,
        columnsRest: columnsOf((layouts[1] || layouts[0]).columns),
        ...designOf(fullRec),
      };
      try {
        await writeDoc(roomRef, designData);
        onRoomChange(designData);
      } catch (e) {
        if (e?.code !== 'permission-denied') throw e;
        const {
          pageLayouts, templateFirst, templateRest, theme, mastheadFont,
          mastheadScale, mastheadColor, mastheadLogo, showHeaderFooter,
          elements, ...restData
        } = designData;
        await writeDoc(roomRef, restData);
        onRoomChange(restData);
        showToast('기사는 복제했어요. 템플릿·디자인 적용은 새 규칙을 게시한 뒤에 돼요.');
        return;
      }
      delete thumbCacheRef.current[currentIssue];
      setEditIssue(null); setStatusFilter('all'); setTab('articles');
      showToast(`제${rec.issue}호를 현재 제${currentIssue}호로 복제했어요. 기사 검토에서 확인하세요.`);
    } catch (e) { showToast(`지난호 복제 실패: ${e.message}`); }
    finally { setBusy(false); }
  };

  // 순서 변경은 같은 상태 기사끼리 자리를 바꾼다(지면 순서는 승인 기사끼리,
  // 검토 중 목록 순서는 검토 중끼리). 바꾼 뒤에는 보고 있는 호 기사 전체를
  // 0,10,20…으로 다시 매겨 order 동률(옛 기사 0 등)로 정렬이 흔들리지 않게
  // 하고, 화면에도 바로 반영한다. 머리기사는 순서의 첫 승인 기사다(lib.js).
  const sameStatus = (a) => visibleArticles.filter((x) => x.status === a.status);
  const canMove = (a, dir) => {
    const same = sameStatus(a);
    return Boolean(same[same.findIndex((x) => x.id === a.id) + dir]);
  };
  const move = async (a, dir) => {
    const same = sameStatus(a);
    const idx = same.findIndex((x) => x.id === a.id);
    const other = same[idx + dir];
    if (!other) return;
    const nextSame = [...same];
    [nextSame[idx], nextSame[idx + dir]] = [nextSame[idx + dir], nextSame[idx]];
    // 같은 상태 기사들의 자리(slot)에 새 순서를 끼워 넣고 전체를 renumber한다.
    const queue = [...nextSame];
    const nextAll = visibleArticles.map((x) => (x.status === a.status ? queue.shift() : x));
    const orderOf = new Map(nextAll.map((x, i) => [x.id, i * 10]));
    setArticles((prev) => prev
      .map((x) => (orderOf.has(x.id) ? { ...x, order: orderOf.get(x.id) } : x))
      .sort(byOrder));
    try {
      const batch = writeBatch(db);
      for (const x of nextAll) {
        batch.update(artRef(x.id), { order: orderOf.get(x.id), teacherProof: deleteField() });
      }
      await batch.commit();
      showToast(`'${textOf(a.title, '제목 없음')}' 기사를 ${dir < 0 ? '위로' : '아래로'} 옮겼어요.`);
    } catch (e) { showToast(`순서 변경 실패: ${e.message}`); }
  };

  const remove = async (a) => {
    const pastWarn = isPastEdit && a.status === 'approved'
      ? '\n공개 지면은 바뀌지 않아요. 공개본까지 반영하려면 신문 목록에서 "공개본 다시 만들기"를 눌러 주세요.'
      : '';
    if (!confirm(`'${a.title}' 기사를 지울까요?${pastWarn}`)) return;
    try {
      await deleteArticleComments(room.code, a.id);
      await deleteDoc(artRef(a.id));
    } catch (e) { showToast(`삭제 실패: ${e.message}`); }
  };

  const saveStudentsList = async (students, msg) => {
    try {
      await writeDoc(roomRef, { students });
      onRoomChange({ students });
      setStudentsText(students.join('\n'));
      showToast(msg);
      return true;
    } catch (e) { showToast(`명단 저장 실패: ${e.message}`); return false; }
  };

  const saveStudents = async () => {
    const students = normalizeRoster(studentsText.split(/[\n,]/));
    const before = studentsOf(room).length;
    if (!confirm(`붙여넣은 명단 ${students.length}명으로 전체 명단을 바꿀까요? (지금 ${before}명)`)) return;
    await saveStudentsList(students, `학생 명단 ${students.length}명을 저장했어요.`);
  };

  const addStudent = async () => {
    const name = newStudent.trim().slice(0, 20);
    if (!name) { showToast('추가할 학생 이름을 입력해 주세요.'); return; }
    const students = studentsOf(room);
    if (students.includes(name)) { showToast(`'${name}'은(는) 이미 명단에 있어요.`); return; }
    if (students.length >= 200) { showToast('명단은 200명까지 넣을 수 있어요.'); return; }
    if (await saveStudentsList(normalizeRoster([...students, name]), `'${name}' 학생을 명단에 추가했어요.`)) {
      setNewStudent('');
    }
  };

  const renameStudent = async () => {
    const name = editingStudent.value.trim().slice(0, 20);
    const students = studentsOf(room);
    if (!name) { showToast('이름을 입력해 주세요.'); return; }
    if (students.some((n, i) => n === name && i !== editingStudent.idx)) {
      showToast(`'${name}'은(는) 이미 명단에 있어요.`); return;
    }
    const next = normalizeRoster(students.map((n, i) => (i === editingStudent.idx ? name : n)));
    if (await saveStudentsList(next, `이름을 '${name}'(으)로 바꿨어요.`)) {
      setEditingStudent(null);
    }
  };

  const deleteStudent = async (idx) => {
    const students = studentsOf(room);
    if (!confirm(`'${students[idx]}' 학생을 명단에서 지울까요?`)) return;
    await saveStudentsList(
      students.filter((_, i) => i !== idx),
      `'${students[idx]}' 학생을 명단에서 지웠어요.`);
  };

  // pubId가 없는 구형 발행호에 새 학부모 공개본을 만든다.
  const createPublicLink = async (rec) => {
    if (busy) return;
    if (!confirm(`제${rec.issue}호의 학부모용 공개 링크를 만들까요?\n지금 이 호에 승인된 기사와 설정 기준으로 공개본이 만들어져요.`)) {
      return;
    }
    setBusy(true);
    try {
      const approvedList = await fetchIssueApprovedArticles(room.code, rec.issue, false);
      const fullRec = await withIssueSnapshot(room.code, rec);
      const snap = { ...settingsOf(room), name: room.name, size: sizeOf(room.size), ...fullRec };
      const pubId = await writePublicIssueSnapshot({
        ownerUid: authUser.uid,
        record: snap,
        approvedArticles: approvedList,
      });
      const nextPublished = publishedIssues.map((r) => (String(r.issue) === String(rec.issue)
        ? { ...r, pubId, publicHidden: false } : r));
      await writeDoc(roomRef, { publishedIssues: nextPublished });
      onRoomChange({ publishedIssues: nextPublished });
      showToast(`제${rec.issue}호 학부모용 공개 링크를 만들었어요.`);
    } catch (e) { showToast(`공개 링크 만들기 실패: ${e.message}`); }
    finally { setBusy(false); }
  };

  // 교정 재발행: 같은 pubId를 덮어써 이미 보낸 학부모 링크가 깨지지 않게 한다.
  const republishPublicIssue = async (rec) => {
    if (busy || !isPubId(rec.pubId)) return;
    if (!confirm(`제${rec.issue}호 공개본을 지금 승인된 기사와 설정으로 다시 만들까요?\n학부모 링크는 그대로 유지돼요.`)) {
      return;
    }
    setBusy(true);
    try {
      const approvedList = await fetchIssueApprovedArticles(room.code, rec.issue, false);
      const fullRec = await withIssueSnapshot(room.code, rec);
      const snap = { ...settingsOf(room), name: room.name, size: sizeOf(room.size), ...fullRec };
      await writePublicIssueSnapshot({
        ownerUid: authUser.uid,
        record: snap,
        approvedArticles: approvedList,
        existingPubId: rec.pubId,
      });
      if (rec.publicHidden) {
        const nextPublished = publishedIssues.map((r) => (String(r.issue) === String(rec.issue)
          ? { ...r, publicHidden: false } : r));
        await writeDoc(roomRef, { publishedIssues: nextPublished });
        onRoomChange({ publishedIssues: nextPublished });
      }
      showToast(`제${rec.issue}호 공개본을 다시 만들었어요. 학부모 링크는 그대로 유지돼요.`);
    } catch (e) { showToast(`공개본 다시 만들기 실패: ${e.message}`); }
    finally { setBusy(false); }
  };

  // 공개 중단 / 재공개 토글: 중단 시 ready:false로 링크를 즉시 막고
  // (문서·조회수는 보존), 재공개 시 같은 pubId로 다시 만든다.
  const togglePublicVisibility = async (rec) => {
    if (busy || !isPubId(rec.pubId)) return;
    if (rec.publicHidden) {
      if (!confirm(`제${rec.issue}호를 같은 학부모 링크로 다시 공개할까요?`)) return;
      setBusy(true);
      try {
        const approvedList = await fetchIssueApprovedArticles(room.code, rec.issue, false);
        const fullRec = await withIssueSnapshot(room.code, rec);
        const snap = { ...settingsOf(room), name: room.name, size: sizeOf(room.size), ...fullRec };
        await writePublicIssueSnapshot({
          ownerUid: authUser.uid,
          record: snap,
          approvedArticles: approvedList,
          existingPubId: rec.pubId,
        });
        const nextPublished = publishedIssues.map((r) => (String(r.issue) === String(rec.issue)
          ? { ...r, publicHidden: false } : r));
        await writeDoc(roomRef, { publishedIssues: nextPublished });
        onRoomChange({ publishedIssues: nextPublished });
        showToast(`제${rec.issue}호를 같은 링크로 다시 공개했어요.`);
      } catch (e) { showToast(`다시 공개 실패: ${e.message}`); }
      finally { setBusy(false); }
    } else {
      if (!confirm(`제${rec.issue}호 학부모 링크를 지금 중단할까요?\n중단하면 링크가 열리지 않아요. 나중에 같은 링크로 다시 공개할 수 있어요.`)) {
        return;
      }
      setBusy(true);
      try {
        await hidePublicIssueDocs(rec.pubId);
        const nextPublished = publishedIssues.map((r) => (String(r.issue) === String(rec.issue)
          ? { ...r, publicHidden: true } : r));
        await writeDoc(roomRef, { publishedIssues: nextPublished });
        onRoomChange({ publishedIssues: nextPublished });
        showToast(`제${rec.issue}호 공개를 중단했어요.`);
      } catch (e) { showToast(`공개 중단 실패: ${e.message}`); }
      finally { setBusy(false); }
    }
  };

  // 발행 완료 호 삭제: 그 호 기사(전 상태)와 발행 기록을 함께 지운다.
  // 발행 중 호는 이 경로로 지울 수 없다(카드에 삭제 버튼이 없음).
  const deletePublishedIssue = async (rec) => {
    if (busy) return;
    if (String(rec.issue) === currentIssue) {
      showToast('발행 중인 호는 삭제할 수 없어요.');
      return;
    }
    setBusy(true);
    try {
      const col = collection(db, 'rooms', room.code, 'articles');
      const issue = String(rec.issue);
      const queries = [query(col, where('issue', '==', issue))];
      if (validIssueInput(issue)) queries.push(query(col, where('issue', '==', Number(issue))));
      const snaps = await Promise.all(queries.map((q) => getDocs(q)));
      const docs = [...new Map(
        snaps.flatMap((snap) => snap.docs).map((d) => [d.id, d])).values()];
      if (!confirm(`제${issue}호를 삭제할까요?\n`
        + `기사 ${docs.length}건과 발행 기록이 함께 지워지고 되돌릴 수 없어요. `
        + '학부모용 발행신문 링크도 더 이상 열리지 않아요.')) return;
      // 공개본 정리를 기사보다 먼저 한다. 여기서 실패하면 기사는 그대로
      // 남아 있어, 기사만 지워지고 발행 기록만 남는 일이 없다.
      // 공개 중단(publicHidden) 호도 시도한다: 새 방식은 ready:false 문서가
      // 남아 있어 지워야 하고, 옛 방식(이미 삭제됨)은 없음으로 통과한다.
      if (isPubId(rec.pubId)) await deletePublicIssueDocs(rec.pubId);
      try { await deleteDoc(issueSnapshotRef(room.code, issue)); }
      catch (e) { if (e?.code !== 'not-found') throw e; }
      for (const d of docs) await deleteArticleComments(room.code, d.id);
      for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(db);
        docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      const nextPublished = publishedIssues.filter((r) => String(r.issue) !== issue);
      await writeDoc(roomRef, { publishedIssues: nextPublished });
      onRoomChange({ publishedIssues: nextPublished });
      if (editIssue === issue) setEditIssue(null);
      if (archive === issue) setArchive(null);
      if (lastPublished && String(lastPublished.issue) === issue) setLastPublished(null);
      setArchiveCounts((prev) => {
        const next = { ...prev }; delete next[issue]; return next;
      });
      setIssueThumbs((prev) => {
        const next = { ...prev }; delete next[issue]; return next;
      });
      setArchiveArticles((prev) => {
        const next = { ...prev }; delete next[issue]; return next;
      });
      showToast(`제${issue}호를 삭제했어요.`);
    } catch (e) { showToast(`제${rec.issue}호 삭제 실패: ${e.message}`); }
    finally { setBusy(false); }
  };

  const runPolish = async (a) => {
    if (!geminiKey) { showToast('아래에 Gemini API 키를 먼저 넣어 주세요.'); return; }
    // 학생 글이 외부(Google Gemini)로 전송되므로 처음 한 번은 알리고 확인받는다.
    let acked = false;
    try { acked = localStorage.getItem('cn-ai-notice-ack') === '1'; } catch { /* 무시 */ }
    if (!acked) {
      if (!confirm('AI 다듬기는 학생 기사(표제·부제·본문)를 Google Gemini로 보내 다듬어 와요.\n학교 규정상 외부 전송이 괜찮은지 확인한 뒤 사용해 주세요. 계속할까요?')) return;
      try { localStorage.setItem('cn-ai-notice-ack', '1'); } catch { /* 무시 */ }
    }
    setBusy(true);
    try {
      const after = await polishWithGemini(geminiKey, a);
      setPolish({ id: a.id, before: a, after });
    } catch (e) { showToast(e.message); }
    finally { setBusy(false); }
  };

  const applyPolish = async () => {
    if (isPastEdit && polish?.before?.status === 'approved') {
      if (!confirm('공개 지면은 바뀌지 않아요. 이 호의 편집본만 수정할까요?\n공개본까지 반영하려면 신문 목록에서 "공개본 다시 만들기"를 눌러 주세요.')) {
        return;
      }
    }
    try {
      await writeDoc(artRef(polish.id), polish.after);
      setPolish(null);
      showToast('AI 다듬기를 적용했어요.');
    } catch (e) { showToast(`적용 실패: ${e.message}`); }
  };

  const saveEdit = async () => {
    if (isPastEdit && editing?.status === 'approved') {
      if (!confirm('공개 지면은 바뀌지 않아요. 이 호의 편집본만 수정할까요?\n공개본까지 반영하려면 신문 목록에서 "공개본 다시 만들기"를 눌러 주세요.')) {
        return;
      }
    }
    const data = {
      title: editing.title, subtitle: editing.subtitle, body: editing.body,
      photoCaption: editing.photoCaption || '',
      useQuote: editing.useQuote === true,
      quote: editing.useQuote ? (editing.quote || '').trim().slice(0, 120) : '',
      // 사진 크기·위치: 수동값이면 저장, 자동이면 필드를 지워 자동 규칙을 따른다.
      photoSize: hasManualPhotoSize(editing)
        ? Math.round(Number(editing.photoSize)) : deleteField(),
      photoPos: hasManualPhotoPos(editing) ? editing.photoPos : deleteField(),
      titleScale: titleScaleOf(editing), articleSpan: articleSpanOf(editing),
      photoCropX: photoStyleOf(editing).cropX, photoCropY: photoStyleOf(editing).cropY,
      photoCropZoom: photoStyleOf(editing).cropZoom,
      photoRadius: photoStyleOf(editing).radius, photoFilter: photoStyleOf(editing).filter,
    };
    try {
      await writeDoc(artRef(editing.id), data);
      setEditing(null);
      showToast('수정했어요.');
    } catch (e) {
      // 사진 위치 규칙 게시 전이면 위치 저장만 거부된다. 위치를 빼고
      // 나머지는 저장하고, 규칙 게시가 필요하다고 안내한다.
      if (e?.code === 'permission-denied') {
        try {
          const {
            photoPos, titleScale, articleSpan, photoCropX, photoCropY,
            photoCropZoom, photoRadius, photoFilter, ...rest
          } = data;
          await writeDoc(artRef(editing.id), rest);
          setEditing(null);
          showToast('수정했어요. 다만 사진 위치·디자인 조절은 새 규칙을 게시한 뒤에 저장돼요.');
          return;
        } catch { /* 아래 실패 안내로 */ }
      }
      showToast(`수정 실패: ${e.message}`);
    }
  };

  // ---- 신문 설정 · 참여 안내 ----
  const roomSettings = settingsOf(room);
  // 지난호 편집 중 설정 정책: 신문 설정 화면은 그 호의 발행 스냅샷을 고친다.
  // 지금 만드는 호의 기자실 설정은 바뀌지 않는다. 현재 호에서는 기자실 설정을 고치고,
  // 발행할 때 그 설정이 스냅샷으로 저장된다. 이미 발행한 호는 각자 스냅샷을
  // 유지하므로 현재 설정을 바꿔도 지난호·학부모 링크 모습이 바뀌지 않는다.
  // 지난호 미리보기의 신문 설정 패널: 그 호 발행 스냅샷을 고치는 폼을 만든다.
  // 현재 호 설정은 미리보기 패널에서 saveCurrentRoomSettings로 저장한다.
  const openSettings = (record, issue) => {
    setSettingsForm({
      date: record.date || room.date || todaySeoul(),
      issue: String(issue),
      size: sizeOf(record.size || room.size),
      name: record.name || room.name || '',
      sheetStyle: record.sheetStyle || roomSettings.sheetStyle,
      colorMode: record.colorMode || roomSettings.colorMode,
      language: record.language || roomSettings.language,
      publisher: record.publisher ?? roomSettings.publisher,
      editorName: record.editorName ?? roomSettings.editorName,
      editorNote: record.editorNote ?? roomSettings.editorNote,
      pageLayouts: pageLayoutsOf(
        Array.isArray(record.pageLayouts) ? record : roomSettings),
      acceptingArticles: roomSettings.acceptingArticles,
      ...designOf({ ...roomSettings, ...record }),
      isPast: true, targetIssue: String(issue),
    });
  };
  // 지난 호 수정(설정·요소)을 학부모 공개본에도 자동 반영한다.
  // 같은 pubId를 덮어써 링크는 유지하고, 공개 중단 호는 ready:false를
  // 유지한 채 내용만 갱신한다(조회수 보존은 writePublicIssueSnapshot 담당).
  const syncPastPublicIssue = async (record) => {
    if (!isPubId(record?.pubId)) return 'none';
    const approvedList = await fetchIssueApprovedArticles(room.code, record.issue, false);
    const snap = {
      ...settingsOf(room), name: room.name, size: sizeOf(room.size), ...record,
    };
    await writePublicIssueSnapshot({
      ownerUid: authUser.uid,
      record: snap,
      approvedArticles: approvedList,
      existingPubId: record.pubId,
      keepHidden: record.publicHidden === true,
    });
    return record.publicHidden ? 'hidden' : 'synced';
  };
  const publicSyncNote = (status) => (status === 'synced'
    ? ' 학부모 링크에도 반영됐어요.'
    : status === 'hidden'
      ? ' 공개 중단 상태라 학부모 링크는 계속 막혀 있고, 다시 공개하면 반영돼요.'
      : ' 학부모 링크가 아직 없어 이 호 지면에만 반영돼요.');
  const publicSyncFailNote = ' 다만 학부모 링크 반영에 실패했어요.'
    + ' 신문 목록에서 "공개본 다시 만들기"를 눌러 주세요.';
  const archiveEditable = Boolean(archive && archive !== 'all'
    && archiveReady === `${room.code}/${archive}`);
  const saveSettings = async () => {
    const f = settingsForm;
    if (!f || !f.isPast || !archiveEditable || f.targetIssue !== archive) return;
    if (!f.date) { showToast('발행일을 골라 주세요.'); return; }
    const name = (f.name || '').trim().slice(0, 40);
    if (!name) { showToast('신문 이름을 입력해 주세요.'); return; }
    const layouts = pageLayoutsOf(f);
    const fullRecord = {
      ...(publishedIssues.find((r) => String(r.issue) === f.targetIssue) || {}),
      issue: f.targetIssue, date: f.date, name, size: f.size,
      sheetStyle: f.sheetStyle, colorMode: f.colorMode, language: f.language,
      publisher: f.publisher.trim().slice(0, 60),
      editorName: f.editorName.trim().slice(0, 40),
      editorNote: f.editorNote.trim().slice(0, 1000),
      densityFirst: layouts[0].density, columnsFirst: columnsOf(layouts[0].columns),
      densityRest: (layouts[1] || layouts[0]).density,
      columnsRest: columnsOf((layouts[1] || layouts[0]).columns),
      templateFirst: layouts[0].template,
      templateRest: (layouts[1] || layouts[0]).template,
      pageLayouts: layouts, ...designOf(f),
    };
    setBusy(true);
    try {
      // 로고·요소는 스냅샷 문서에, 기록에는 가벼운 값만 남긴다.
      let storedRecord = fullRecord;
      try {
        await writeIssueSnapshot(room.code, fullRecord);
        storedRecord = slimPublishedRecord(fullRecord);
        setArchiveSnapshots((prev) => ({
          ...prev, [f.targetIssue]: snapshotOf(fullRecord),
        }));
      } catch (e) {
        // 이미 분리 저장한 호는 기록에 남겨도 옛 스냅샷에 가려지므로 실패로 알린다.
        if (fullRecord.hasSnapshot) throw e;
        /* 규칙 게시 전 폴백: 기록에 전부 남긴다 */
      }
      const nextPublished = publishedIssues.map((r) => (String(r.issue) === f.targetIssue
        ? storedRecord : r));
      await writeDoc(roomRef, { publishedIssues: nextPublished });
      onRoomChange({ publishedIssues: nextPublished });
      let note;
      try { note = publicSyncNote(await syncPastPublicIssue(fullRecord)); }
      catch { note = publicSyncFailNote; }
      showToast(`제${f.targetIssue}호 설정을 저장했어요.${note}`);
    } catch (e) {
      showToast(e?.code === 'permission-denied'
        ? '설정 저장이 거부됐어요. 이 기자실의 주인 계정인지 확인해 주세요.'
        : `설정 저장 실패: ${e.message}`);
    } finally { setBusy(false); }
  };
  // 기사 받는 중 토글: 끄면 학생 제출이 막힌다(삭제용 closed와 별개 필드).
  const toggleAccepting = async () => {
    const next = !roomSettings.acceptingArticles;
    setBusy(true);
    try {
      await writeDoc(roomRef, { acceptingArticles: next });
      onRoomChange({ acceptingArticles: next });
      setSettingsForm((f) => (f ? { ...f, acceptingArticles: next } : f));
      showToast(next ? '기사 접수를 다시 열었어요.' : '기사 접수를 마감했어요. 학생 제출이 막혀요.');
    } catch (e) { showToast(`접수 상태 변경 실패: ${e.message}`); }
    finally { setBusy(false); }
  };
  const copyText = (text, label) => copyTextUtil(text, label, showToast);
  const copyLink = (kind, label) => copyText(roomLink(kind, currentJoinCode), `${label} 링크`);
  // 지난 신문 보기 (선생님 로그인 후에만)
  if (archive) {
    const archiveRecord = archive !== 'all'
      ? publishedIssues.find((r) => String(r.issue) === archive) : null;
    // 단일 호는 발행 스냅샷 크기가 기본, 전체 PDF는 한 가지 용지로 통일한다.
    const size = archiveSize || archiveRecord?.size || room.size || 'A3';
    const mergedRecord = archiveRecord
      ? { ...archiveRecord, ...(archiveSnapshots[archive] || {}) } : null;
    const sheets = archive === 'all'
      ? [
          ...publishedIssues.map((r) => ({
            issue: String(r.issue), date: r.date,
            snapshot: { ...r, ...(archiveSnapshots[String(r.issue)] || {}) },
          })),
          ...(includeCurrent
            ? [{ issue: currentIssue, date: room.date, snapshot: null }] : []),
        ]
      : [mergedRecord
          ? { issue: archive, date: mergedRecord.date, snapshot: mergedRecord }
          : { issue: archive, date: room.date, snapshot: null }];
    const settingsOverride = archiveSettingsOpen && settingsForm?.isPast
      && settingsForm.targetIssue === archive ? settingsForm : null;
    const archiveBaseElements = mergedRecord
      ? designOf(mergedRecord).elements : [];
    const archiveSelectedElement = archiveBaseElements
      .find((e) => e.id === archiveElementId) || null;
    const archiveLiveElements = archiveElementDraft && archiveSelectedElement
      ? archiveBaseElements.map(
        (e) => (e.id === archiveElementDraft.id ? archiveElementDraft : e))
      : archiveBaseElements;
    const liveSheets = (settingsOverride
      ? sheets.map((sh) => ({
        ...sh, date: settingsOverride.date,
        snapshot: { ...(sh.snapshot || {}), ...settingsOverride },
      }))
      : sheets).map((sh) => (archive !== 'all' && sh.snapshot
        ? {
          ...sh,
          snapshot: {
            ...sh.snapshot, ...(archiveTplOverride || {}),
            elements: archiveLiveElements,
          },
        }
        : sh));
    const archiveLayouts = pageLayoutsOf({
      ...(mergedRecord || {}), ...(archiveTplOverride || {}), size,
    });
    // 지난호 요소 저장: 그 호 발행 스냅샷에만 반영한다.
    const saveArchiveElements = async (elements, message, syncDraft = true) => {
      if (!archiveEditable || !archiveRecord || !mergedRecord) return;
      const nextElements = sortedSheetElements(elementsOf({ elements }));
      const fullRecord = {
        ...archiveRecord, ...designOf(mergedRecord), elements: nextElements,
      };
      setBusy(true);
      try {
        let storedRecord = fullRecord;
        try {
          await writeIssueSnapshot(room.code, fullRecord);
          storedRecord = slimPublishedRecord(fullRecord);
          setArchiveSnapshots((prev) => ({
            ...prev, [archive]: snapshotOf(fullRecord),
          }));
        } catch (e) {
          if (fullRecord.hasSnapshot) throw e;
          /* 규칙 게시 전 폴백: 기록에 전부 남긴다 */
        }
        const nextPublished = publishedIssues.map(
          (r) => (String(r.issue) === archive ? storedRecord : r));
        await writeDoc(roomRef, { publishedIssues: nextPublished });
        onRoomChange({ publishedIssues: nextPublished });
        if (syncDraft && archiveElementId) {
          const next = nextElements.find((e) => e.id === archiveElementId);
          if (next) setArchiveElementDraft({ ...next });
          else clearArchiveElementPanel();
        }
        let note;
        try {
          note = publicSyncNote(await syncPastPublicIssue(
            { ...mergedRecord, elements: nextElements }));
        } catch { note = publicSyncFailNote; }
        showToast(`${message}${note}`);
      } catch (e) {
        showToast(e?.code === 'permission-denied'
          ? '요소 저장이 거부됐어요. 이 기자실의 주인 계정인지 확인해 주세요.'
          : `요소 저장 실패: ${e.message}`);
      } finally { setBusy(false); }
    };
    const archivePageCount = Math.max(1, paginateArticles(
      archiveArticles[archive] || [], size,
      layoutOf({ ...settingsOf(mergedRecord || room), pageLayouts: archiveLayouts }),
    ).length);
    // 지난호 템플릿 적용: 고른 면만 바꿔 그 호 스냅샷과 학부모
    // 공개본에 반영한다. 현재 호 기자실 설정은 건드리지 않는다.
    const applyArchiveTemplate = async (tpl) => {
      if (!archiveEditable || !archiveRecord || !mergedRecord) return;
      const pageIdx = Math.min(archiveTargetPage, archivePageCount - 1);
      const next = applyTemplateToLayouts(archiveLayouts, pageIdx, tpl);
      const data = {
        pageLayouts: next,
        templateFirst: next[0].template,
        densityFirst: next[0].density, columnsFirst: columnsOf(next[0].columns),
        templateRest: next[1].template,
        densityRest: next[1].density,
        columnsRest: columnsOf(next[1].columns),
      };
      setArchiveTplOverride(data);
      const fullRecord = { ...mergedRecord, ...data };
      setBusy(true);
      try {
        let storedRecord = fullRecord;
        try {
          await writeIssueSnapshot(room.code, fullRecord);
          storedRecord = slimPublishedRecord(fullRecord);
          setArchiveSnapshots((prev) => ({
            ...prev, [archive]: snapshotOf(fullRecord),
          }));
        } catch (e) {
          if (fullRecord.hasSnapshot) throw e;
          /* 규칙 게시 전 폴백: 기록에 전부 남긴다 */
        }
        const nextPublished = publishedIssues.map(
          (r) => (String(r.issue) === archive ? storedRecord : r));
        await writeDoc(roomRef, { publishedIssues: nextPublished });
        onRoomChange({ publishedIssues: nextPublished });
        let note;
        try { note = publicSyncNote(await syncPastPublicIssue(fullRecord)); }
        catch { note = publicSyncFailNote; }
        showToast(`${pageIdx + 1}면 템플릿을 '${tpl.name}'으로 바꿨어요.${note}`);
      } catch (e) {
        showToast(`템플릿 저장 실패: ${e.message} 화면 적용은 유지돼요.`);
      } finally { setBusy(false); }
    };
    const addArchiveElement = async (type) => {
      if (!archiveEditable) return;
      if (!confirmDiscardElementDraft(archiveElementDraft, archiveSelectedElement)) return;
      setArchiveElementAddOpen(false);
      setArchiveSettingsOpen(false);
      setArchiveGalleryOpen(false);
      const label = ELEMENT_TYPES.find(([k]) => k === type)?.[1] || '알림';
      const el = newSheetElement(
        type, archivePageCount - 1, archiveLiveElements.length * 10);
      const elements = sortedSheetElements([...archiveLiveElements, el]);
      setArchiveElementId(el.id);
      setArchiveElementDraft({ ...elements.find((e) => e.id === el.id) });
      await saveArchiveElements(elements,
        `마지막 면에 ${label}을(를) 넣었어요. 오른쪽 패널에서 내용을 고쳐 저장하세요.`,
        false);
    };
    const selectArchiveElement = (id) => {
      if (id !== archiveElementId
        && !confirmDiscardElementDraft(archiveElementDraft, archiveSelectedElement)) return;
      setArchiveSettingsOpen(false);
      setArchiveGalleryOpen(false);
      if (id === archiveElementId && archiveElementDraft) return;
      const el = archiveLiveElements.find((e) => e.id === id);
      setArchiveElementId(id);
      setArchiveElementDraft(el ? { ...el } : null);
    };
    return (
      <main>
        <div className="row no-print preview-tools archive-tools">
          <span className="tool-cluster" role="group" aria-label="보기">
            <select className="tool-ghost tool-select" value={size}
              onChange={(e) => setArchiveSize(e.target.value)} aria-label="지면 크기"
              title="이번 인쇄에만 적용되는 지면 크기예요">
              <option value="A2">A2 대판</option>
              <option value="A3">A3 벽신문</option>
              <option value="A4">A4</option>
            </select>
          </span>
          <span className="tool-cluster tool-cluster-end">
            {archive !== 'all' && archiveRecord && (
              <>
                <button type="button" aria-expanded={archiveGalleryOpen}
                  disabled={!archiveEditable}
                  className={`tool-solid${archiveGalleryOpen ? ' on' : ''}`}
                  title="지면을 클릭해 면을 고른 뒤 템플릿을 그 면에만 적용해요"
                  onClick={() => {
                    if (!archiveGalleryOpen
                      && !confirmDiscardElementDraft(
                        archiveElementDraft, archiveSelectedElement)) return;
                    if (!archiveGalleryOpen) {
                      clearArchiveElementPanel();
                      setArchiveSettingsOpen(false);
                    }
                    setArchiveGalleryOpen((v) => !v);
                  }}>템플릿</button>
                <button type="button" aria-expanded={archiveSettingsOpen}
                  disabled={!archiveEditable}
                  className={`tool-solid${archiveSettingsOpen ? ' on' : ''}`}
                  title="이 호의 제호·테마·발행 정보를 옆 패널에서 바꾸면 지면에 바로 반영돼요"
                  onClick={() => {
                    if (!archiveSettingsOpen
                      && !confirmDiscardElementDraft(
                        archiveElementDraft, archiveSelectedElement)) return;
                    if (!archiveSettingsOpen) openSettings(mergedRecord, archive);
                    clearArchiveElementPanel();
                    setArchiveGalleryOpen(false);
                    setArchiveSettingsOpen((v) => !v);
                  }}>신문 설정</button>
                <span className="tool-more" ref={archiveElementAddRef}>
                  <button type="button" aria-expanded={archiveElementAddOpen}
                    disabled={!archiveEditable}
                    aria-haspopup="menu"
                    className={`tool-solid${archiveElementAddOpen ? ' on' : ''}`}
                    title="알림 박스·일정 표·날씨 칸·한마디·퀴즈 박스·구분선을 이 호 마지막 면에 넣고 바로 내용을 고쳐요"
                    onClick={() => setArchiveElementAddOpen((v) => !v)}>
                    요소 추가 ▾
                  </button>
                  {archiveElementAddOpen && (
                    <span className="tool-menu" role="menu" aria-label="요소 추가">
                      {ELEMENT_TYPES.map(([key, label]) => (
                        <button key={key} type="button" role="menuitem"
                          className="tool-menu-item"
                          onClick={() => addArchiveElement(key)}>
                          <span>+ {label}</span>
                        </button>
                      ))}
                    </span>
                  )}
                </span>
                <button type="button" className="tool-solid"
                  onClick={() => openIssueEdit(archive)}
                  title={`제${archive}호 기사를 편집해요`}>기사 편집하기</button>
              </>
            )}
            <button type="button" className="tool-ghost" onClick={() => window.print()}
              title={archive === 'all'
                ? `제${sheets[0]?.issue}호부터 ${sheets.length}개 호를 호마다 새 쪽으로 인쇄해요. 인쇄 창에서 용지 크기를 ${size}로 맞추고 'PDF로 저장', 배경 그래픽 켜기, 여백 최소로 고르세요`
                : `인쇄 창에서 용지 크기를 ${size}로 맞추고 'PDF로 저장', 배경 그래픽 켜기, 여백 최소로 고르세요`}>
              인쇄 · PDF 저장
            </button>
            <button type="button" className="tool-ghost preview-close" onClick={closeArchive}
              title="열었던 화면으로 돌아가요">닫기</button>
          </span>
        </div>
        <style>{`@media print { @page { size: ${pageSizeCss(size)}; margin: 10mm; } }`}</style>
        {archiveLoading && <p className="hint no-print">신문을 불러오는 중이에요…</p>}
        {archiveFailed && !archiveLoading && (
          <p className="hint no-print" role="alert">
            {archive === 'all'
              ? '일부 호를 다 불러오지 못했어요. 로고·지면 요소가 빠져 보일 수 있으니 다시 불러온 뒤 인쇄해 주세요. '
              : '이 호를 다 불러오지 못했어요. 로고·지면 요소가 지워지지 않게 편집을 잠갔어요. '}
            <button type="button" onClick={() => setArchiveRetry((n) => n + 1)}>다시 불러오기</button>
          </p>
        )}
        <div className={`preview-layout${settingsOverride || archiveGalleryOpen
          || (archiveSelectedElement && archiveElementDraft) ? ' gallery-open' : ''}`}>
          <div className="archive-sheets preview-sheet-wrap">
            {liveSheets.map((sh) => (
              <Sheet key={sh.issue} room={room} issue={sh.issue} date={sh.date}
                size={archive === 'all' ? size
                  : (settingsOverride?.size || archiveSize || sh.snapshot?.size || size)}
                snapshot={sh.snapshot}
                reorderable={archiveEditable && Boolean(archiveRecord)}
                onElementsChange={archiveEditable && archiveRecord
                  ? saveArchiveElements : null}
                selectedElementId={archive !== 'all' ? archiveElementId : null}
                onSelectElement={archiveEditable ? selectArchiveElement : null}
                selectedPage={archiveGalleryOpen ? archiveTargetPage : null}
                onSelectPage={archive !== 'all' && archiveRecord
                  ? setArchiveTargetPage : null}
                articles={archiveArticles[sh.issue] || []} />
            ))}
          </div>
          {archiveGalleryOpen && archive !== 'all' && archiveRecord && (
            <TemplateGallery targetPage={archiveTargetPage}
              setTargetPage={setArchiveTargetPage}
              pageCount={archivePageCount} pageLayouts={archiveLayouts}
              onApply={applyArchiveTemplate}
              onClose={() => setArchiveGalleryOpen(false)} />
          )}
          {archiveSelectedElement && archiveElementDraft && !settingsOverride
            && !archiveGalleryOpen && (
            <aside className="template-gallery property-panel no-print"
              aria-label="요소 속성 패널">
              <div className="template-gallery-head">
                <strong>요소 속성</strong>
                <button type="button" className="template-gallery-close"
                  onClick={() => {
                    if (confirmDiscardElementDraft(
                      archiveElementDraft, archiveSelectedElement)) {
                      clearArchiveElementPanel();
                    }
                  }}
                  aria-label="요소 속성 패널 닫기">닫기</button>
              </div>
              <ElementPropertyFields draft={archiveElementDraft}
                onChange={setArchiveElementDraft} busy={busy}
                onSave={() => saveArchiveElements(
                  sortedSheetElements(archiveBaseElements.map(
                    (e) => (e.id === archiveElementDraft.id
                      ? archiveElementDraft : e))),
                  '요소 내용을 저장했어요.')}
                onDelete={() => {
                  const label = ELEMENT_TYPES
                    .find(([k]) => k === archiveSelectedElement.type)?.[1] || '요소';
                  // 지난 호 화면에는 실행 취소가 없어 삭제 전에 확인받는다.
                  if (!confirm(`${label}을(를) 삭제할까요? 지난 호에서는 되돌릴 수 없어요.`)) return;
                  clearArchiveElementPanel();
                  saveArchiveElements(
                    sortedSheetElements(archiveBaseElements.filter(
                      (e) => e.id !== archiveSelectedElement.id)),
                    `${label}을(를) 삭제했어요.`, false);
                }} />
            </aside>
          )}
          {settingsOverride && (
            <aside className="template-gallery settings-panel no-print" aria-label="신문 설정 패널">
              <div className="template-gallery-head">
                <strong>신문 설정</strong>
                <button type="button" className="template-gallery-close"
                  onClick={() => setArchiveSettingsOpen(false)}
                  aria-label="신문 설정 패널 닫기">닫기</button>
              </div>
              <NewspaperSettingsFields form={settingsForm} setForm={setSettingsForm}
                showToast={showToast} isPastEdit visibleIssue={archive}
                currentIssue={currentIssue} onSave={saveSettings} busy={busy} />
            </aside>
          )}
        </div>
      </main>
    );
  }

  return (
    <>
      <div className="teacher-shell">
      <aside className="teacher-menu no-print">
        <nav className="side-menu" aria-label="편집실 메뉴">
          {[['rooms', '내 기자실'], ['papers', '신문 목록'],
            ['articles', '기사 검토'],
            ['roster', '명단'], ['invite', '참여 안내'],
            ['ai', 'AI 설정']].map(([key, label]) => (
            <button key={key} type="button" aria-current={tab === key ? 'page' : undefined}
              className={`${tab === key ? 'on' : ''}${key === 'rooms' ? ' side-menu-small' : ''}`}
              onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </nav>
        <div className="workbook-download">
          <strong>기사 초고 워크북</strong>
          <div>
            <button type="button" onClick={() => downloadWorkbook('hwpx')}>한글 받기</button>
            <button type="button" onClick={() => downloadWorkbook('pdf')}>PDF 받기</button>
          </div>
        </div>
        <div className="accepting-toggle">
          <button type="button" role="switch" aria-checked={roomSettings.acceptingArticles}
            className={`switch${roomSettings.acceptingArticles ? ' on' : ''}`}
            disabled={busy} onClick={toggleAccepting}
            aria-label="기사 받는 중 켜기 끄기">
            <span className="switch-knob" />
          </button>
          <strong>{roomSettings.acceptingArticles ? '기사 받는 중' : '기사 접수 마감'}</strong>
        </div>
        <p className="side-menu-room">
          {room.name} 제{room.issue}호
        </p>
      </aside>
      <div className="teacher-content">
      {tab === 'articles' && (
    <main className="teacher-articles">
      <section className="card review-card">
        {isPastEdit && (
          <div className="past-edit-banner" role="status">
            <strong>이미 발행된 제{visibleIssue}호예요.</strong>
            <span>여기서 승인해도 학부모에게 보이는 지면은 바뀌지 않아요. 공개본을 고치려면 신문 목록에서 '공개본 다시 만들기'를 눌러 주세요.</span>
            <button onClick={() => openIssueEdit(currentIssue)}>제{currentIssue}호로 돌아가기</button>
          </div>
        )}
        <div className="review-head">
          <h2>{isPastEdit ? `제${visibleIssue}호 기사 편집` : `제${currentIssue}호 제출 기사 검토`}</h2>
          <div className="count-chips" role="group" aria-label="기사 상태 필터">
            {[['all', '전체'], ['pending', '검토 중'], ['approved', '승인'], ['rejected', '반려']].map(([key, label]) => (
              <button key={key} type="button"
                className={`count-chip ${key}${statusFilter === key ? ' on' : ''}`}
                aria-pressed={statusFilter === key}
                onClick={() => setStatusFilter(key)}>
                {label} <strong>{counts[key]}</strong>
              </button>
            ))}
          </div>
          <div className="segmented review-segmented" role="group" aria-label="기사 보기 방식">
            {[['list', '목록'], ['grid', '그리드']].map(([key, label]) => (
              <button key={key} type="button"
                className={articleLayout === key ? 'on' : ''}
                aria-pressed={articleLayout === key}
                onClick={() => setArticleLayout(key)}>{label}</button>
            ))}
          </div>
        </div>
        {rosterStudents.length > 0 && (
          <p className="hint board-summary">
            제출 현황: {rosterStudents.length - notSubmitted.length}/{rosterStudents.length}명 제출
            {notSubmitted.length > 0
              ? ` · 아직 안 낸 학생: ${notSubmitted.map((r) => r.name).join(', ')}`
              : ' · 전원 제출했어요'}
            {' '}(자세히 보기는 명단 메뉴)
          </p>
        )}
        {visibleArticles.length === 0 && <p className="hint">{isPastEdit ? `제${visibleIssue}호에 기사가 없어요.` : <>제{currentIssue}호에 아직 제출된 기사가 없어요. 참여 안내 메뉴에서 참여번호를 확인해 학생들에게 알려 주세요.</>}</p>}
        {visibleArticles.length > 0 && listedArticles.length === 0 && (
          <p className="hint">{statusFilter === 'all'
            ? "반려한 기사만 있어요. 위에서 '반려'를 눌러 확인하세요."
            : "이 상태의 기사가 없어요. 위에서 '전체'를 눌러 보세요."}</p>
        )}
        <div className={`article-list layout-${articleLayout}`}>
        {listedArticles.map((a) => (
          <article key={a.id} className={`article-row ${a.status}`}>
            <div className="article-line">
              <span className={`badge ${a.status}`}>
                {a.status === 'pending' ? '검토 중' : a.status === 'approved' ? '승인' : a.status === 'rejected' ? '반려' : a.status || '상태 없음'}
              </span>
              <strong className="article-title">{textOf(a.title, '제목 없음')}</strong>
              <span className="hint article-meta">{textOf(a.type, '학급 소식')} · {textOf(a.author, '이름 없음')} 기자</span>
            <div className="row wrap article-actions">
              <button aria-expanded={expandedId === a.id}
                onClick={() => setExpandedId(expandedId === a.id ? null : a.id)}>
                {expandedId === a.id ? '접기' : '보기'}
              </button>
              {a.status !== 'approved' && (
                <button className="approve-btn" disabled={isPastEdit}
                  title={isPastEdit ? "이미 발행된 호는 여기서 승인할 수 없어요. '현재 호로 복사'를 이용해 주세요." : undefined}
                  onClick={() => setStatus(a, 'approved')}>
                  승인
                </button>
              )}
              {isPastEdit && a.status === 'pending' && (
                <button disabled={busy} onClick={() => copyToCurrentIssue(a)}>
                  현재 호로 복사
                </button>
              )}
              {a.status !== 'rejected' && (
                <button className="reject-btn" aria-expanded={rejecting?.id === a.id}
                  onClick={() => setRejecting(rejecting?.id === a.id
                    ? null : { id: a.id, reason: textOf(a.rejectReason) })}>
                  {rejecting?.id === a.id ? '반려 닫기' : '반려'}
                </button>
              )}
              <button className="edit-btn" aria-expanded={editing?.id === a.id}
                onClick={() => setEditing(editing?.id === a.id ? null : {
                  ...a, title: textOf(a.title), subtitle: textOf(a.subtitle),
                  body: textOf(a.body), photoCaption: textOf(a.photoCaption),
                  quote: textOf(a.quote), useQuote: quoteEnabledOf(a),
                  photoSize: hasManualPhotoSize(a) ? Math.round(Number(a.photoSize)) : null,
                  photoPos: hasManualPhotoPos(a) ? a.photoPos : null,
                })}>
                {editing?.id === a.id ? '편집 닫기' : '편집'}
              </button>
              <button disabled={!canMove(a, -1)} onClick={() => move(a, -1)} aria-label="위로">↑</button>
              <button disabled={!canMove(a, 1)} onClick={() => move(a, 1)} aria-label="아래로">↓</button>
              <button className="danger" onClick={() => remove(a)}>삭제</button>
            </div>
            </div>
            {expandedId === a.id && (
              <div className="article-detail">
                {a.subtitle && <p className="subtitle">{textOf(a.subtitle)}</p>}
                {a.status === 'rejected' && textOf(a.rejectReason).trim() && (
                  <p className="reject-reason">
                    <strong>반려 사유:</strong> {textOf(a.rejectReason).trim()}
                  </p>
                )}
                <p className="body-preview">{textOf(a.body)}</p>
                {quoteEnabledOf(a) && textOf(a.quote).trim() && (
                  <blockquote className="article-quote">{textOf(a.quote).trim()}</blockquote>
                )}
                {typeof a.photo === 'string' && a.photo && (
                  <figure className="article-detail-photo">
                    <img className="photo-thumb" src={a.photo} alt={textOf(a.photoCaption, '기사 사진')} />
                    {textOf(a.photoCaption).trim() && <figcaption>{textOf(a.photoCaption).trim()}</figcaption>}
                  </figure>
                )}
              </div>
            )}
            {rejecting?.id === a.id && (
              <div className="edit-box reject-box">
                <label>반려 사유 <span className="label-note">선택 · 학생 "내가 쓴 기사"에 보여요</span>
                  <textarea rows={3} maxLength={300} value={rejecting.reason}
                    ref={(el) => {
                      if (el && !el.dataset.scrolled) {
                        el.dataset.scrolled = '1';
                        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        el.focus({ preventScroll: true });
                      }
                    }}
                    placeholder="예: 표제가 내용과 달라요. 본문 첫 문장을 제목으로 바꿔 보세요."
                    onChange={(e) => setRejecting({ ...rejecting, reason: e.target.value })} />
                </label>
                <div className="row wrap">
                  <button className="reject-btn"
                    onClick={() => setStatus(a, 'rejected', rejecting.reason)}>
                    {rejecting.reason.trim() ? '사유와 함께 반려하기' : '사유 없이 반려하기'}
                  </button>
                  <button onClick={() => setRejecting(null)}>취소</button>
                </div>
              </div>
            )}
            {polish?.id === a.id && (
              <div className="polish-box">
                <div><h4>원문</h4><strong>{polish.before.title}</strong><p>{polish.before.body}</p></div>
                <div><h4>AI 제안</h4><strong>{polish.after.title}</strong>
                  {polish.after.subtitle && <p className="subtitle">{polish.after.subtitle}</p>}
                  <p>{polish.after.body}</p></div>
                <div className="row">
                  <button className="primary" onClick={applyPolish}>제안 적용</button>
                  <button onClick={() => setPolish(null)}>원문 유지</button>
                </div>
              </div>
            )}
            {editing?.id === a.id && (
              <div className="edit-box">
                <div className="row wrap edit-ai-row">
                  <button disabled={busy} onClick={() => runPolish(a)}>AI 다듬기</button>
                  <span className="hint">AI 제안은 원문과 비교한 뒤 적용할 수 있어요.</span>
                </div>
                <label>표제<input value={editing.title || ''} maxLength={60}
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })} /></label>
                <label>부제<input value={editing.subtitle || ''} maxLength={80}
                  onChange={(e) => setEditing({ ...editing, subtitle: e.target.value })} /></label>
                <label className="check-row quote-check">
                  <input type="checkbox" checked={editing.useQuote === true}
                    onChange={(e) => setEditing({ ...editing, useQuote: e.target.checked })} />
                  인용구 넣기 <span className="step-optional">체크했을 때만 지면에 실려요</span>
                </label>
                {editing.useQuote && (
                  <label>인용구 (비워 두면 본문 첫 문장에서 자동 발췌)
                    <input value={editing.quote || ''} maxLength={120}
                      onChange={(e) => setEditing({ ...editing, quote: e.target.value })} /></label>
                )}
                <label>본문<textarea rows={6} value={editing.body || ''} maxLength={5000}
                  onChange={(e) => setEditing({ ...editing, body: e.target.value })} /></label>
                {typeof editing.photo === 'string' && editing.photo && (
                  <div className="photo-size-box">
                    <label>첨부 사진 설명
                      <input value={editing.photoCaption || ''} maxLength={60}
                        onChange={(e) => setEditing({ ...editing, photoCaption: e.target.value })} />
                    </label>
                    <div className="row wrap photo-size-head"
                      title="자동은 기사 길이에 따라 크기가 정해져요. 슬라이더·숫자 입력·미리보기 사진 꼭지점 끌기로 직접 바꿀 수도 있어요">
                      <strong>사진 크기</strong>
                      <span className="hint">
                        {hasManualPhotoSize(editing)
                          ? `수동 ${Math.round(Number(editing.photoSize))}%`
                          : `자동 ${photoSizeOf(editing, 'general')}%`}
                      </span>
                      <button type="button" className={hasManualPhotoSize(editing) ? '' : 'primary'}
                        aria-pressed={!hasManualPhotoSize(editing)}
                        onClick={() => setEditing({ ...editing, photoSize: null })}>자동</button>
                      {[50, 70, 85, 100].map((v) => (
                        <button key={v} type="button"
                          className={Number(editing.photoSize) === v ? 'primary' : ''}
                          aria-pressed={Number(editing.photoSize) === v}
                          onClick={() => setEditing({ ...editing, photoSize: v })}>
                          {v === 50 ? '작게' : v === 70 ? '보통' : v === 85 ? '크게' : '가득'}
                        </button>
                      ))}
                    </div>
                    <input type="range" min={PHOTO_SIZE_MIN} max={PHOTO_SIZE_MAX} step={5}
                      aria-label="사진 크기 퍼센트"
                      value={photoSizeOf(editing, 'general')}
                      onChange={(e) => setEditing({ ...editing, photoSize: Number(e.target.value) })} />
                    <PhotoSizeNumberInputs editing={editing} setEditing={setEditing} />
                    <div className="row wrap photo-size-head"
                      title="자동은 머리기사는 위, 일반 기사는 오른쪽 옆에 실려요. 왼쪽·오른쪽은 본문이 사진 옆으로 흘러요">
                      <strong>사진 위치</strong>
                      <button type="button" className={hasManualPhotoPos(editing) ? '' : 'primary'}
                        aria-pressed={!hasManualPhotoPos(editing)}
                        onClick={() => setEditing({ ...editing, photoPos: null })}>자동</button>
                      {[['top', '위'], ['left', '왼쪽'], ['right', '오른쪽']].map(([v, label]) => (
                        <button key={v} type="button"
                          className={editing.photoPos === v ? 'primary' : ''}
                          aria-pressed={editing.photoPos === v}
                          onClick={() => setEditing({ ...editing, photoPos: v })}>
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="photo-pos-preview"
                      title="왼쪽·오른쪽은 본문이 사진 옆으로 흘러요. 지면 비율과 쪽 나눔 높이에 반영되고, 저장해야 적용돼요">
                      <figure className={`article-photo pos-${photoPosOf(editing, 'general')}`}
                        style={{ width: `${photoWidthOf(editing, 'general')}%` }}>
                        <img src={editing.photo} alt={editing.photoCaption || '기사 사진'} />
                        {editing.photoCaption?.trim() && <figcaption>{editing.photoCaption}</figcaption>}
                      </figure>
                      <p>{textOf(editing.body).slice(0, 220) || '본문이 사진 옆으로 흘러요. 왼쪽에 두면 본문이 오른쪽으로, 오른쪽에 두면 본문이 왼쪽으로 흘러요.'}</p>
                    </div>
                  </div>
                )}
                <ArticleDesignControls value={editing} onChange={setEditing} />
                <ArticleComments roomCode={room.code} articleId={a.id}
                  authUser={authUser} showToast={showToast} />
                <div className="row">
                  <button className="primary" onClick={saveEdit}>저장</button>
                  <button onClick={() => setEditing(null)}>취소</button>
                </div>
              </div>
            )}
          </article>
        ))}
        </div>
        {isPastEdit
          ? <button className="primary big" onClick={() => openArchive(visibleIssue, 'articles')}>제{visibleIssue}호 미리보기</button>
          : (
            <div className="row wrap preview-entry">
              <button className="primary big" onClick={() => goPreview('articles')}
                title="미리보기 화면에서 인쇄와 검토 중 기사 포함을 고를 수 있어요. 인쇄·PDF와 학생용 보기에는 승인 기사만 나가요">미리보기</button>
            </div>
          )}
        {!isPastEdit && (
          <p className="hint publish-hint">
            {counts.approved === 0
              ? '승인된 기사가 있어야 발행할 수 있어요. 기사에 승인 도장을 먼저 찍어 주세요.'
              : `승인 기사 ${counts.approved}건`
                + (counts.pending > 0 ? ` · 검토 중 ${counts.pending}건` : '')
                + ' — 발행은 미리보기 화면에서 지면을 보고 해요.'}
          </p>
        )}
      </section>

    </main>
      )}
      {tab === 'roster' && (
        <main className="teacher-panel">
        <section className="card side-card board-card">
          <h3>제{visibleIssue}호 제출 현황판</h3>
          {rosterStudents.length === 0
            ? <p className="hint">명단이 비어 있어 현황판을 만들 수 없어요. 아래에서 학생을 추가해 주세요.</p>
            : (
              <>
                <p className="hint">
                  제출 {rosterStudents.length - notSubmitted.length}/{rosterStudents.length}명
                  · 승인 {counts.approved}건 · 검토 중 {counts.pending}건
                  · 반려 {counts.rejected}건
                  {notSubmitted.length > 0
                    ? ` · 아직 안 낸 학생 ${notSubmitted.length}명`
                    : ' · 전원 제출했어요'}
                </p>
                <ul className="board-list">
                  {boardRows.map((r) => (
                    <li key={r.name} className={r.total === 0 ? 'not-submitted' : ''}>
                      <span className="roster-name">{r.name}</span>
                      {r.total === 0
                        ? <span className="badge rejected">안 냄</span>
                        : (
                          <span className="board-counts">
                            {r.approved > 0 && <span className="badge approved">승인 {r.approved}</span>}
                            {r.pending > 0 && <span className="badge">검토 중 {r.pending}</span>}
                            {r.rejected > 0 && <span className="badge rejected">반려 {r.rejected}</span>}
                          </span>
                        )}
                    </li>
                  ))}
                </ul>
                {extraAuthors.length > 0 && (
                  <p className="hint">
                    명단에 없는 이름으로 낸 기사: {extraAuthors.join(', ')}
                    (이름을 잘못 골랐는지 확인해 주세요)
                  </p>
                )}
              </>
            )}
        </section>
        <section className="card side-card">
          <h3>학생 명단 {studentsOf(room).length}명</h3>
          <div className="row roster-add">
            <input value={newStudent} maxLength={20} placeholder="추가할 학생 이름"
              onChange={(e) => setNewStudent(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addStudent()} />
            <button className="primary" onClick={addStudent}>추가</button>
          </div>
          {studentsOf(room).length === 0
            ? <p className="hint">아직 명단이 없어요. 이름을 추가하면 학생 입장 화면에서 고를 수 있어요.</p>
            : (
              <ul className="roster-list">
                {studentsOf(room).map((n, i) => (
                  <li key={`${n}-${i}`}>
                    {editingStudent?.idx === i ? (
                      <>
                        <input value={editingStudent.value} maxLength={20} autoFocus
                          onChange={(e) => setEditingStudent({ idx: i, value: e.target.value })}
                          onKeyDown={(e) => e.key === 'Enter' && renameStudent()} />
                        <button className="primary" onClick={renameStudent}>저장</button>
                        <button onClick={() => setEditingStudent(null)}>취소</button>
                      </>
                    ) : (
                      <>
                        <span className="roster-name">{n}</span>
                        <button onClick={() => setEditingStudent({ idx: i, value: n })}>수정</button>
                        <button className="danger" onClick={() => deleteStudent(i)}>삭제</button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          <details className="roster-bulk">
            <summary>명단 한 번에 붙여넣기</summary>
            <textarea rows={8} value={studentsText} onChange={(e) => setStudentsText(e.target.value)}
              placeholder={'한 줄에 한 명씩\n김민준\n이서연\n박지호'} />
            <button className="primary" onClick={saveStudents}>붙여넣은 명단 저장</button>
          </details>
        </section></main>
      )}
      {tab === 'papers' && (
        <>
        {lastPublished && (
          <div className="publish-panel">
            <PublishedLinkBox room={room} record={lastPublished}
              showToast={showToast} onClose={() => setLastPublished(null)} />
          </div>
        )}
        <PaperList room={room} roomSettings={roomSettings}
          currentIssue={currentIssue} publishedIssues={publishedIssues}
          publicViews={publicViews}
          issueThumbs={issueThumbs} currentCounts={currentCounts}
          approvedCountOf={approvedCountOf} isPastEdit={isPastEdit}
          visibleIssue={visibleIssue} busy={busy}
          showToast={showToast}
          openIssueEdit={openIssueEdit}
          goPreview={() => goPreview('papers')}
          copyText={copyText} deletePublishedIssue={deletePublishedIssue}
          republishPublicIssue={republishPublicIssue}
          togglePublicVisibility={togglePublicVisibility}
          createPublicLink={createPublicLink}
          setArchive={(v) => openArchive(v, 'papers')} includeCurrent={includeCurrent}
          setIncludeCurrent={setIncludeCurrent} duplicatePastIssue={duplicatePastIssue} />
        </>
      )}
      {tab === 'ai' && (
        <main className="teacher-panel"><section className="card side-card">
          <h3>AI 다듬기 설정</h3>
          <label>Gemini API 키
            <input type="password" value={geminiKey} placeholder="AIza…"
              onChange={(e) => { setGeminiKeyState(e.target.value); setGeminiKey(e.target.value.trim()); }} />
          </label>
          <p className="hint">키는 이 브라우저에만 저장돼요. 코드나 서버에 올라가지 않아요.</p>
          <p className="hint">
            AI 다듬기를 누르면 학생 기사(표제·부제·본문)가 Google Gemini로 전송돼요.
            학교 규정과 학부모 안내가 필요한지 확인한 뒤 사용해 주세요.
          </p>
        </section><section className="card side-card room-info">
          <h3>기자실 정보</h3>
          <p>{room.name} 제{room.issue}호 · {room.date} · {sizeOf(room.size)}</p>
          <p className="hint">학생 참여번호는 참여 안내 메뉴에서 확인하고 바꿀 수 있어요.</p>
          <button disabled={busy} onClick={googleLogout}>구글 계정 로그아웃</button>
        </section></main>
      )}
      {tab === 'invite' && (
        <main className="card invite-card">
          <h2>참여 안내</h2>
          <section className="invite-section">
            <div className="invite-section-head">
              <h3>학생 참여</h3>
              <span className="hint">QR을 찍거나 참여번호와 자기 이름을 넣으면 돼요.</span>
            </div>
            {currentJoinCode ? (
              <>
                <div className="invite-line">
                  <div className="invite-code">
                    <span className="invite-code-label">참여번호</span>
                    <strong className="big-code">{currentJoinCode}</strong>
                  </div>
                  <div className="invite-actions">
                    <button type="button" className="primary" onClick={() => setQrModal({
                      title: '학생 참여 QR', big: currentJoinCode,
                      note: 'QR을 찍거나 참여번호와 자기 이름을 넣으면 돼요.',
                      link: roomLink('code', currentJoinCode),
                    })}>QR 크게 보기</button>
                    <button type="button" onClick={() => copyLink('code', '학생 참여')}>링크 복사</button>
                  </div>
                </div>
                <p className="invite-link" title={roomLink('code', currentJoinCode)}>
                  <span className="invite-link-label">참여 링크</span>
                  <span className="invite-link-text">{displayLink(roomLink('code', currentJoinCode))}</span>
                </p>
              </>
            ) : (
              <p className="hint">
                아직 학생 참여번호가 없어요. 아래에서 참여번호를 설정하면
                학생이 그 번호와 자기 이름으로 입장할 수 있어요.
              </p>
            )}
            <JoinCodeSettings key={`${room.code}-${currentJoinCode}`}
              room={room} authUser={authUser} busy={busy} setBusy={setBusy}
              showToast={showToast} onRoomChange={onRoomChange} />
          </section>
          <section className="invite-section">
            <div className="invite-section-head">
              <h3>학부모용 발행신문</h3>
              <span className="hint">발행한 호만 참여번호 없이 읽기 전용으로 열려요.</span>
            </div>
            {publishedIssues.length === 0
              ? <p className="hint">아직 발행한 신문이 없어요. 첫 호를 발행하면 학부모용 링크가 생겨요.</p>
              : [...publishedIssues].reverse().map((rec, i) => {
                const link = parentLink(rec.pubId);
                return (
                  <div key={rec.issue} className="parent-link-row">
                    <div className="parent-line">
                      <strong className="parent-line-title">
                        제{rec.issue}호{rec.date ? ` · ${rec.date}` : ''}{i === 0 ? ' (최신)' : ''}
                        {rec.publicHidden ? ' · 공개 중단' : ''}
                        {link && !rec.publicHidden
                          ? ` · 조회수 ${publicViews[rec.pubId] ?? Number(rec.views) ?? 0}회` : ''}
                      </strong>
                      {link && !rec.publicHidden ? (
                        <div className="invite-actions">
                          <button type="button"
                            onClick={() => window.open(link, '_blank', 'noopener,noreferrer')}>보기</button>
                          <button type="button"
                            onClick={() => copyText(link, `제${rec.issue}호 학부모용 링크`)}>링크 복사</button>
                          <button type="button" onClick={() => setQrModal({
                            title: `제${rec.issue}호 학부모용 QR`,
                            big: `${room.name} 제${rec.issue}호`,
                            note: 'QR을 찍으면 발행신문이 바로 열려요.', link,
                          })}>QR</button>
                          {i === 0 && (
                            <button type="button"
                              onClick={() => copyText(parentNoticeText(room, rec), '가정통신문 안내 문구')}>
                              가정통신문 문구 복사
                            </button>
                          )}
                        </div>
                      ) : rec.publicHidden && isPubId(rec.pubId) ? (
                        <div className="invite-actions">
                          <span className="hint">같은 링크로 다시 공개할 수 있어요.</span>
                          <button type="button" disabled={busy}
                            onClick={() => togglePublicVisibility(rec)}>다시 공개</button>
                        </div>
                      ) : (
                        <div className="invite-actions">
                          <span className="hint">아직 공개 링크가 없어요.</span>
                          <button type="button" disabled={busy}
                            onClick={() => createPublicLink(rec)}>공개 링크 만들기</button>
                        </div>
                      )}
                    </div>
                    {i === 0 && link && !rec.publicHidden && (
                      <details className="notice-details">
                        <summary>가정통신문 문구 보기</summary>
                        <p className="notice-preview">{parentNoticeText(room, rec)}</p>
                      </details>
                    )}
                  </div>
                );
              })}
          </section>
          <p className="hint invite-foot">
            참여번호를 바꾸면 옛 참여번호와 옛 참여 링크는 바로 못 쓰게 돼요.
            선생님 편집실은 구글 로그인으로만 열리니, 따로 교사용 링크는 없어요.
          </p>
          {qrModal && <QrModal {...qrModal} onClose={() => setQrModal(null)} />}
        </main>
      )}
      {tab === 'rooms' && (
        <main className="card rooms-card">
          <p className="hint">
            기자실을 골라 전환하거나, 기자실 정보를 고치거나, 잘못 만든 기자실을 지울 수 있어요.
          </p>
          <MyRooms authUser={authUser} showToast={showToast} currentCode={room.code}
            onEnter={switchRoom} onDeleted={onRoomDeleted}
            onCreate={showCreate ? undefined : () => setShowCreate(true)} />
          {showCreate && (
            <CreateRoomForm authUser={authUser} showToast={showToast}
              onRoomReady={(code, data) => { setShowCreate(false); switchRoom(code, data); }} />
          )}
        </main>
      )}
      </div>
      </div>
    </>
  );
}


/* ---------------- 참여번호 설정 (선생님) ---------------- */
// 참여번호는 이 참여 안내 메뉴에서만 보인다. 바꾸면 옛 번호는 즉시 무효다.
function JoinCodeSettings({ room, authUser, busy, setBusy, showToast, onRoomChange }) {
  const current = joinCodeOf(room);
  const [input, setInput] = useState(current);
  const save = async () => {
    const next = normalizeJoinCode(input);
    if (!validJoinCode(next)) {
      showToast('참여번호를 공백 없이 4~20자로 입력해 주세요. 영어·한글·숫자·특수기호를 섞을 수 있어요.');
      return;
    }
    if (next === current) { showToast('지금 쓰는 참여번호와 같아요.'); return; }
    if (current && !confirm(
      `참여번호를 바꾸면 옛 참여번호와 옛 참여 링크는 바로 못 쓰게 돼요. 새 번호로 바꿀까요?`)) return;
    setBusy(true);
    try {
      await setRoomJoinCode({
        roomId: room.code, ownerUid: authUser.uid, nextCode: next, prevCode: current,
      });
      onRoomChange({ joinCode: next });
      showToast(current
        ? '참여번호를 바꿨어요. 옛 번호는 이제 못 써요. 학생들에게 새 번호를 알려 주세요.'
        : '참여번호를 설정했어요. 학생들에게 알려 주세요.');
    } catch (e) {
      showToast(e?.code === 'join-code-duplicate'
        ? '그 참여번호는 이미 다른 기자실이 쓰고 있어요. 다른 번호로 정해 주세요.'
        : e?.code === 'permission-denied'
          ? '참여번호 설정이 거부됐어요. 새 Firestore 규칙을 게시한 뒤 다시 해 주세요.'
          : `참여번호 설정 실패: ${e.message}`);
    } finally { setBusy(false); }
  };
  return (
    <details className="join-code-settings" open={!current}>
      <summary>{current ? '참여번호 바꾸기' : '참여번호 설정하기'}</summary>
      <div className="join-code-line">
        <input value={input} maxLength={20} autoComplete="off"
          aria-label="학생 참여번호" placeholder="예: 우리반-신문!2026"
          onChange={(e) => setInput(e.target.value.replace(/\s/g, '').slice(0, 20))}
          onKeyDown={(e) => e.key === 'Enter' && save()} />
        <button type="button" disabled={busy} onClick={save}>
          {current ? '바꾸기' : '설정하기'}
        </button>
      </div>
      <p className="hint">
        영어·한글·숫자·특수기호를 섞어 공백 없이 4~20자로 정하세요.
        다른 기자실과 겹치는 번호는 쓸 수 없고, 쉽게 맞힐 수 있는 번호는 피해 주세요.
        {current ? ' 바꾸면 옛 참여번호는 바로 무효가 돼요.' : ''}
      </p>
    </details>
  );
}

/* ---------------- 템플릿 갤러리 ----------------
   미리보기 옆 패널에서 템플릿 예시 카드를 눌러 지면 구성을 바꾼다.
   카드 썸네일은 실제 지면 모양을 축소한 미니 목업(제호·기사 칸·사진 칸)이다. */
function TemplateThumb({ tpl }) {
  const line = (w, key) => <span key={key} className="tt-line" style={{ width: w }} />;
  const lines = (n, seed) => Array.from({ length: n }, (_, i) => line(`${88 - ((i + seed) % 3) * 14}%`, i));
  const article = (key, { photo = null, title = '72%', n = 3, seed = 0 } = {}) => (
    <div key={key} className="tt-article">
      <span className="tt-title" style={{ width: title }} />
      {photo === 'top' && <span className="tt-photo tt-photo-top" />}
      {photo === 'left' && <span className="tt-photo tt-photo-left" />}
      {photo === 'right' && <span className="tt-photo tt-photo-right" />}
      {lines(n, seed)}
    </div>
  );
  let body;
  if (tpl.mode === 'album') {
    body = (
      <div className="tt-album">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="tt-album-cell">
            <span className="tt-photo tt-photo-cell" />
            <span className="tt-title" style={{ width: '80%' }} />
            {line('60%', 'c')}
          </div>
        ))}
      </div>
    );
  } else if (tpl.mode === 'briefs') {
    body = (
      <div className="tt-grid3">
        {Array.from({ length: 6 }, (_, i) => article(i, { title: '64%', n: 3, seed: i }))}
      </div>
    );
  } else if (tpl.mode === 'mix') {
    body = (
      <>
        {article('lead', { photo: 'right', title: '58%', n: 4 })}
        <div className="tt-album tt-album-row">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="tt-album-cell">
              <span className="tt-photo tt-photo-cell" />
              <span className="tt-title" style={{ width: '80%' }} />
            </div>
          ))}
        </div>
      </>
    );
  } else if (tpl.mode === 'poster' || tpl.mode === 'leadfull') {
    body = (
      <>
        <div className="tt-article">
          <span className="tt-title tt-title-huge" style={{ width: '92%' }} />
          <span className="tt-photo tt-photo-hero" />
          {lines(tpl.mode === 'poster' ? 2 : 5, 1)}
        </div>
        {tpl.mode === 'poster' && (
          <div className="tt-grid3">
            {Array.from({ length: 3 }, (_, i) => article(i, { title: '66%', n: 2, seed: i }))}
          </div>
        )}
      </>
    );
  } else if (tpl.mode === 'interview' || tpl.mode === 'home') {
    body = (
      <>
        {article('lead', { photo: 'right', title: '62%', n: 3 })}
        {tpl.mode === 'interview' && <span className="tt-quote" />}
        {article('a', { title: '54%', n: 4, seed: 2 })}
        {article('b', { title: '48%', n: 3, seed: 1 })}
      </>
    );
  } else {
    const cols = tpl.columns === 3 ? 'tt-grid3' : 'tt-grid2';
    body = (
      <>
        {article('lead', {
          photo: tpl.photoPos === 'left' ? 'left' : tpl.photoPos === 'right' ? 'right' : 'top',
          title: tpl.mode === 'magazine' ? '84%' : '62%',
          n: tpl.mode === 'magazine' ? 2 : 3,
        })}
        <div className={cols}>
          {Array.from({ length: tpl.columns === 3 ? 3 : 2 }, (_, i) => article(i, {
            photo: tpl.photoPos === 'left' ? 'left'
              : tpl.photoPos === 'right' ? 'right'
                : tpl.mode === 'magazine' ? 'top' : null,
            title: '70%', n: tpl.density === 'compact' ? 5 : 3, seed: i,
          }))}
        </div>
      </>
    );
  }
  return (
    <span className={`tpl-thumb mode-${tpl.mode} density-${tpl.density}${tpl.colorMode === 'mono' ? ' mono' : ''}`}
      aria-hidden="true">
      <span className="tt-masthead" />
      <span className="tt-rule" />
      {body}
    </span>
  );
}

function TemplateGallery({ targetPage, setTargetPage, pageCount, pageLayouts, onApply, onClose }) {
  const entryOf = (idx) => pageLayouts[Math.min(idx, pageLayouts.length - 1)];
  const selected = entryOf(targetPage).template;
  return (
    <aside className="template-gallery no-print" aria-label="지면 템플릿 갤러리">
      <div className="template-gallery-head"
        title="미리보기에서 면을 클릭하거나 아래에서 면을 고른 뒤 예시를 눌러 그 면에 바로 적용해요. 면마다 다른 템플릿을 쓸 수 있어요. 예: 1면 정통 신문, 2면 활동사진 앨범, 3면 짧은 소식 모음. 쪽이 늘면 새 면은 마지막 면 템플릿을 따르고, 발행하면 그 호 템플릿으로 저장돼요">
        <strong>템플릿</strong>
        <button type="button" className="template-gallery-close" onClick={onClose}
          aria-label="템플릿 갤러리 닫기">닫기</button>
      </div>
      <div className="segmented template-target" role="group" aria-label="템플릿 적용 면">
        {Array.from({ length: Math.max(1, pageCount) }, (_, idx) => (
          <button key={idx} type="button" className={targetPage === idx ? 'on' : ''}
            aria-pressed={targetPage === idx} onClick={() => setTargetPage(idx)}
            title={`${idx + 1}면에 적용할 템플릿을 골라요`}>
            {idx + 1}면
            <small>{templateOf(entryOf(idx).template).name}</small>
          </button>
        ))}
      </div>
      <div className="template-grid">
        {TEMPLATES.map((tpl) => (
          <button key={tpl.id} type="button"
            className={`template-card${selected === tpl.id ? ' on' : ''}`}
            aria-pressed={selected === tpl.id}
            title={`${targetPage + 1}면에 '${tpl.name}' 템플릿을 적용해요`}
            onClick={() => onApply(tpl)}>
            <TemplateThumb tpl={tpl} />
            <span className="template-card-name">
              {tpl.name}
              {selected === tpl.id && <span className="template-card-check">적용 중</span>}
            </span>
            <span className="template-card-desc">{tpl.desc}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}

/* ---------------- 지면 미리보기 · 인쇄 ---------------- */
function Preview({ room, authUser, showToast, onClose, onRoomChange, onPublished }) {
  const [articles, setArticles] = useState(null); // null=불러오는 중
  const [size, setSize] = useState(sizeOf(room.size));
  // 승인 전 미리보기는 기자실 주인(선생님 구글 계정)만 켤 수 있다.
  // 학생이 미리보기로 들어오면 승인 기사만 보인다.
  const isOwner = Boolean(authUser && !authUser.isAnonymous
    && room.ownerUid && room.ownerUid === authUser.uid);
  const [includePending, setIncludePending] = useState(false);
  // 템플릿 갤러리: 카드 클릭 즉시 미리보기에 적용하고 기자실 설정에 저장한다.
  // 저장 실패(규칙 게시 전)여도 화면 적용은 유지하고 안내한다.
  const [galleryOpen, setGalleryOpen] = useState(false);
  // 신문 설정 패널: 템플릿 갤러리와 같은 옆 패널 방식. 값을 바꾸면 지면에
  // 바로 반영되고, 저장 버튼을 눌러야 기자실 설정에 남는다.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsForm, setSettingsForm] = useState(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [fillSuggestDismissed, setFillSuggestDismissed] = useState(false);
  const [galleryTargetPage, setGalleryTargetPage] = useState(0); // 적용할 면 번호(0=1면)
  const [tplOverride, setTplOverride] = useState(null);
  const [printApprovedOnly, setPrintApprovedOnly] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [propertyDraft, setPropertyDraft] = useState(null);
  // 요소 속성 패널: 클릭한 요소의 초안을 오른쪽 패널에서 고친다.
  // 초안은 지면에 바로 반영되지만 저장 전에는 기자실 설정에 남지 않는다.
  const [selectedElementId, setSelectedElementId] = useState(null);
  const [elementDraft, setElementDraft] = useState(null);
  const [elementAddOpen, setElementAddOpen] = useState(false);
  const elementAddRef = useRef(null);
  useEffect(() => {
    if (!elementAddOpen) return undefined;
    const onDoc = (e) => {
      if (elementAddRef.current && !elementAddRef.current.contains(e.target)) {
        setElementAddOpen(false);
      }
    };
    const onKey = (e) => { if (e.key === 'Escape') setElementAddOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [elementAddOpen]);
  const clearElementPanel = () => {
    setSelectedElementId(null);
    setElementDraft(null);
  };
  const [zoomMode, setZoomMode] = useState('fit'); // fit | 숫자(0.5~1.5)
  const [wrapWidth, setWrapWidth] = useState(0);
  const [printMode, setPrintMode] = useState('print'); // print | screen
  const [exportBusy, setExportBusy] = useState(false);
  const [publishBusy, setPublishBusy] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false); // 도구줄 '더보기' 메뉴
  const moreRef = useRef(null);
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDoc = (e) => {
      if (moreRef.current && !moreRef.current.contains(e.target)) setMoreOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const sheetWrapRef = useRef(null);
  const previewLayoutRef = useRef(null);
  useEffect(() => { setSize(sizeOf(room.size)); }, [room.size]);
  const showPending = isOwner && includePending && !printApprovedOnly;

  useEffect(() => {
    // 현재 호 기사만 읽는다. 발행 기록이 아직 없으면 issue 없는 옛 기사도
    // 현재 호이므로 전체를 읽는다(전부 현재 호 기사다).
    // 주인만 검토 중 기사까지 읽을 수 있고(규칙), 그 외에는 승인만 읽는다.
    const col = collection(db, 'rooms', room.code, 'articles');
    const noPublished = publishedOf(room).length === 0;
    const q = isOwner
      ? (noPublished ? query(col) : query(col, where('issue', '==', String(room.issue))))
      : (noPublished
        ? query(col, where('status', '==', 'approved'))
        : query(col, where('issue', '==', String(room.issue)),
            where('status', '==', 'approved')));
    return onSnapshot(q, (snap) =>
      setArticles(snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((a) => issueOf(a, room) === String(room.issue)).sort(byOrder)),
      (e) => { setArticles([]); showToast(`신문 불러오기 실패: ${e.message}`); });
  }, [room.code, room.issue, isOwner, publishedOf(room).length]); // eslint-disable-line react-hooks/exhaustive-deps

  const approved = (articles || []).filter((a) => a.status === 'approved');
  const pending = (articles || []).filter((a) => a.status === 'pending');
  const shown = showPending ? [...approved, ...pending].sort(byOrder) : approved;
  const selectedArticle = shown.find((a) => a.id === selectedId) || null;
  useEffect(() => {
    setPropertyDraft(selectedArticle ? { ...selectedArticle } : null);
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps
  // 떨림 방지: zoom이 걸린 지면 자체를 재면 배율 변화가 너비 변화로
  // 되먹임돼 화면이 계속 흔들린다. zoom 없는 바깥 틀 너비를 재고,
  // 패널 너비(340+간격 20)는 상수로 빼며, 배율은 0.01 단위로 고정한다.
  const panelOpen = isOwner && (galleryOpen || settingsOpen
    || Boolean(selectedArticle) || Boolean(selectedElementId && elementDraft));
  useEffect(() => {
    const el = previewLayoutRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const w = el.clientWidth;
      setWrapWidth((prev) => (Math.abs(prev - w) < 2 ? prev : w));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el); measure();
    return () => ro.disconnect();
  }, []);
  const sheetBaseWidth = size === 'A2' ? 980 : size === 'A4' ? 720 : 860;
  const availWidth = wrapWidth > 0 ? wrapWidth - (panelOpen ? 360 : 0) : 0;
  const fitZoom = availWidth > 0
    ? Math.round(Math.min(1.15, Math.max(0.32,
        (availWidth - 8) / sheetBaseWidth)) * 100) / 100 : 1;
  const effectiveZoom = zoomMode === 'fit' ? fitZoom : zoomMode;
  // 실행 취소는 동작별로 실제 바뀐 문서·필드만 기록한다.
  // 전체 기사를 저장해 되쓰면, 그 사이 학생이 다시 낸 글이나 다른
  // 기기에서 고친 내용이 옛 값으로 덮인다. 요소·템플릿 작업은
  // 기사에 쓰지 않고, 기사 작업은 그 기사·그 필드만 되돌린다.
  // scope: { articleFields: { [id]: [field, ...] }, roomFields: [key, ...] }
  const LAYOUT_KEYS = ['pageLayouts', 'templateFirst', 'densityFirst',
    'columnsFirst', 'templateRest', 'densityRest', 'columnsRest'];
  const historySnapshot = (scope) => {
    const articleFields = scope?.articleFields || {};
    const roomFields = scope?.roomFields || [];
    const byId = new Map((articles || []).map((a) => [a.id, a]));
    const snapArticles = Object.entries(articleFields)
      .filter(([id]) => byId.has(id))
      .map(([id, fields]) => ({
        id,
        // deleteField() 센티넬이 상태에 남아 있으면 없음(null)으로 본다.
        fields: Object.fromEntries(fields.map((f) => {
          const v = byId.get(id)[f];
          return [f, v == null || typeof v === 'object' ? null : v];
        })),
      }));
    let snapRoom = null;
    if (roomFields.length > 0) {
      // 템플릿·요소는 임시 적용/설정 패널 폼까지 합친 화면 기준 값을
      // 저장한다. 첫 템플릿 적용 전에도 되돌릴 pageLayouts가 있어야 한다.
      const merged = {
        ...room, ...(tplOverride || {}),
        ...(settingsOpen && settingsForm ? settingsForm : {}),
      };
      const settings = settingsOf(merged);
      const layouts = settings.pageLayouts;
      const layoutValues = {
        pageLayouts: layouts,
        templateFirst: layouts[0].template,
        densityFirst: layouts[0].density, columnsFirst: columnsOf(layouts[0].columns),
        templateRest: (layouts[1] || layouts[0]).template,
        densityRest: (layouts[1] || layouts[0]).density,
        columnsRest: columnsOf((layouts[1] || layouts[0]).columns),
      };
      snapRoom = Object.fromEntries(roomFields.map((k) => [
        k, k === 'elements' ? settings.elements
          : LAYOUT_KEYS.includes(k) ? layoutValues[k]
            : (merged[k] ?? null),
      ]));
    }
    return { scope: { articleFields, roomFields }, articles: snapArticles, room: snapRoom };
  };
  const syncHistoryCounts = () => setHistoryCounts({
    undo: undoStackRef.current.length, redo: redoStackRef.current.length,
  });
  const pushHistory = (scope) => {
    if (!isOwner) return;
    undoStackRef.current = [...undoStackRef.current.slice(-39), historySnapshot(scope)];
    redoStackRef.current = [];
    syncHistoryCounts();
  };
  const applyHistory = async (snap) => {
    const byId = new Map((snap.articles || []).map((a) => [a.id, a.fields]));
    if (byId.size > 0) {
      setArticles((prev) => (prev || []).map((a) => {
        const fields = byId.get(a.id);
        if (!fields) return a;
        const next = { ...a };
        Object.entries(fields).forEach(([f, v]) => {
          if (v == null) delete next[f]; else next[f] = v;
        });
        return next;
      }).sort(byOrder));
    }
    if (snap.room) {
      setTplOverride((prev) => ({ ...(prev || {}), ...snap.room }));
      if (settingsForm && snap.room.elements) {
        setSettingsForm({ ...settingsForm, elements: snap.room.elements });
      }
      if (snap.room.elements && selectedElementId) {
        const restored = snap.room.elements.find((e) => e.id === selectedElementId);
        if (restored) setElementDraft({ ...restored });
        else clearElementPanel();
      }
    }
    // 문서별로 따로 쓴다. 한 기사가 지워졌거나 거부돼도 나머지는 반영한다.
    const errors = [];
    for (const h of snap.articles || []) {
      try {
        await updateDoc(doc(db, 'rooms', room.code, 'articles', h.id), {
          ...Object.fromEntries(Object.entries(h.fields).map(
            ([f, v]) => [f, v == null ? deleteField() : v])),
          teacherProof: deleteField(),
        });
      } catch (e) { if (e?.code !== 'not-found') errors.push(e); }
    }
    if (snap.room) {
      try {
        await updateDoc(doc(db, 'rooms', room.code),
          { ...snap.room, teacherProof: deleteField() });
        onRoomChange?.(snap.room);
      } catch (e) { errors.push(e); }
    }
    if (errors.length > 0) {
      const e = errors[0];
      showToast(e?.code === 'permission-denied'
        ? '화면에는 반영했어요. 저장은 새 규칙을 게시한 뒤에 돼요.'
        : `실행 취소 저장 실패: ${e.message}`);
    }
  };
  const undo = async () => {
    const snap = undoStackRef.current[undoStackRef.current.length - 1];
    if (!snap) return;
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    redoStackRef.current = [...redoStackRef.current, historySnapshot(snap.scope)];
    syncHistoryCounts();
    await applyHistory(snap);
    showToast('실행 취소했어요.');
  };
  const redo = async () => {
    const snap = redoStackRef.current[redoStackRef.current.length - 1];
    if (!snap) return;
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    undoStackRef.current = [...undoStackRef.current, historySnapshot(snap.scope)];
    syncHistoryCounts();
    await applyHistory(snap);
    showToast('다시 실행했어요.');
  };
  useEffect(() => {
    if (!isOwner) return;
    const onKey = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
        || e.target?.isContentEditable) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && e.shiftKey) { e.preventDefault(); redo(); }
      else if (key === 'z') { e.preventDefault(); undo(); }
      else if (key === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }); // 매 렌더 최신 기사 상태로 단축키를 건다.
  const saveArticlePatch = async (article, patch, message) => {
    pushHistory({ articleFields: { [article.id]: Object.keys(patch) } });
    setArticles((prev) => (prev || []).map(
      (a) => (a.id === article.id ? { ...a, ...patch } : a)));
    try {
      await updateDoc(doc(db, 'rooms', room.code, 'articles', article.id),
        { ...patch, teacherProof: deleteField() });
      showToast(message);
    } catch (e) {
      showToast(e?.code === 'permission-denied'
        ? '화면에는 반영했어요. 저장은 새 규칙을 게시한 뒤에 돼요.'
        : `저장 실패: ${e.message}`);
    }
  };
  const saveProperty = async () => {
    if (!selectedArticle || !propertyDraft) return;
    await saveArticlePatch(selectedArticle, {
      titleScale: titleScaleOf(propertyDraft),
      articleSpan: articleSpanOf(propertyDraft),
      photoSize: hasManualPhotoSize(propertyDraft)
        ? Math.round(Number(propertyDraft.photoSize)) : deleteField(),
      photoPos: hasManualPhotoPos(propertyDraft) ? propertyDraft.photoPos : deleteField(),
      photoCropX: photoStyleOf(propertyDraft).cropX,
      photoCropY: photoStyleOf(propertyDraft).cropY,
      photoCropZoom: photoStyleOf(propertyDraft).cropZoom,
      photoRadius: photoStyleOf(propertyDraft).radius,
      photoFilter: photoStyleOf(propertyDraft).filter,
    }, '기사 속성을 저장했어요.');
  };
  const exportPng = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    const restorePending = showPending;
    try {
      if (restorePending) {
        setPrintApprovedOnly(true);
        await new Promise((r) => setTimeout(r, 180));
      }
      const sheet = sheetWrapRef.current?.querySelector('.sheet');
      if (!sheet) throw new Error('지면이 아직 준비되지 않았어요.');
      // html-to-image가 스타일·웹폰트·사진(dataURL)을 임베드해 그린다.
      // 예전 수동 foreignObject 방식은 canvas 오염으로 저장이 막혔다.
      const { toPng } = await import('html-to-image');
      const dataUrl = await toPng(sheet, {
        pixelRatio: 2,
        backgroundColor: '#ffffff',
        cacheBust: false,
        filter: (node) => !(node.classList && node.classList.contains('no-print')),
        style: { margin: '0', boxShadow: 'none', outline: 'none' },
      });
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `${room.name || '학급신문'}-제${room.issue}호-1면.png`;
      a.click();
      showToast('승인 기사만 담긴 1면 PNG를 저장했어요.');
    } catch (e) {
      showToast(`PNG 저장 실패: ${e.message || '브라우저가 이미지 만들기를 막았어요.'} 인쇄·PDF 저장을 이용해 주세요.`);
    } finally {
      if (restorePending) setPrintApprovedOnly(false);
      setExportBusy(false);
    }
  };

  // 인쇄·PDF는 승인 기사만: 포함 미리보기 중이어도 승인만으로 바꿔 찍고 되돌린다.
  // 브라우저 인쇄(Ctrl+P)로 바로 찍어도 검토 중 기사는 CSS로 숨긴다.
  const printFromButtonRef = useRef(false);
  useEffect(() => {
    if (!printApprovedOnly) return;
    const restore = () => setPrintApprovedOnly(false);
    window.addEventListener('afterprint', restore);
    let t;
    if (printFromButtonRef.current) {
      printFromButtonRef.current = false;
      t = setTimeout(() => window.print(), 60);
    }
    return () => { clearTimeout(t); window.removeEventListener('afterprint', restore); };
  }, [printApprovedOnly]);
  // Ctrl+P로 바로 인쇄해도 승인 기사만으로 쪽 나눔을 다시 계산한다.
  useEffect(() => {
    const before = () => { if (isOwner && includePending) setPrintApprovedOnly(true); };
    window.addEventListener('beforeprint', before);
    return () => window.removeEventListener('beforeprint', before);
  }, [isOwner, includePending]);
  const printSheet = () => {
    if (showPending) { printFromButtonRef.current = true; setPrintApprovedOnly(true); }
    else window.print();
  };

  // 발행은 미리보기에서만 한다. 지면을 보고 결정하고, 발행하면
  // 신문 목록으로 돌아가 학부모 링크 패널이 뜬다. 지난호 미리보기에는
  // 발행 버튼이 없다(이 화면은 현재 호 전용이다).
  const publishNext = async () => {
    if (publishBusy || approved.length === 0) return;
    if (settingsOpen) {
      showToast('신문 설정을 저장하거나 닫은 뒤 발행해 주세요.');
      return;
    }
    if (elementDraft && selectedElementId) {
      const saved = settingsOf({ ...room, ...(tplOverride || {}) }).elements
        .find((e) => e.id === selectedElementId);
      if (!sameElement(saved, elementDraft)) {
        showToast('요소 내용을 저장하거나 패널을 닫은 뒤 발행해 주세요.');
        return;
      }
    }
    setPublishBusy(true);
    try {
      const result = await publishIssue(
        { ...room, ...(tplOverride || {}) }, articles || [], authUser.uid, showToast);
      if (!result) return;
      onRoomChange?.(result.data);
      showToast(`제${result.record.issue}호를 발행했어요. 학부모용 링크를 복사해 보내세요.`);
      onPublished?.(result.record);
    } catch (e) { showToast(`발행 실패: ${e.message}`); }
    finally { setPublishBusy(false); }
  };

  // 드래그로 바꾼 순서를 저장한다. 보이는 기사(승인만/검토 중 포함)의
  // 자리(slot)에 새 순서를 끼워 넣고 호 전체를 0,10,20…으로 renumber해
  // 숨은 기사(반려·미포함 검토 중)의 상대 위치는 그대로 둔다.
  const reorderShown = async (nextShown) => {
    pushHistory({
      articleFields: Object.fromEntries((articles || []).map((a) => [a.id, ['order']])),
    });
    const shownIds = new Set(nextShown.map((a) => a.id));
    const queue = [...nextShown];
    const nextAll = (articles || []).map((a) => (shownIds.has(a.id) ? queue.shift() : a));
    const orderOf = new Map(nextAll.map((a, i) => [a.id, i * 10]));
    setArticles(nextAll.map((a) => ({ ...a, order: orderOf.get(a.id) })));
    try {
      const batch = writeBatch(db);
      for (const a of nextAll) {
        batch.update(doc(db, 'rooms', room.code, 'articles', a.id),
          { order: orderOf.get(a.id), teacherProof: deleteField() });
      }
      await batch.commit();
      showToast('기사 순서를 바꿨어요. 첫 기사가 머리기사예요.');
    } catch (e) { showToast(`순서 변경 실패: ${e.message}`); }
  };

  // 미리보기에서 사진 꼭지점을 끌어 바꾼 크기를 저장한다. 화면에 먼저
  // 반영해 쪽 나눔이 바로 다시 계산되고, 기존 photoSize 필드를 재사용한다.
  const resizePhoto = async (article, size) => {
    pushHistory({ articleFields: { [article.id]: ['photoSize'] } });
    setArticles((prev) => (prev || []).map(
      (a) => (a.id === article.id ? { ...a, photoSize: size } : a)));
    try {
      await updateDoc(doc(db, 'rooms', room.code, 'articles', article.id),
        { photoSize: size, teacherProof: deleteField() });
      showToast(`사진 크기를 ${size}%로 바꿨어요.`);
    } catch (e) { showToast(`사진 크기 변경 실패: ${e.message}`); }
  };

  // pageIdxOverride: 빈 구석 제안처럼 갤러리 선택 면이 아닌 면에 바로
  // 적용할 때 쓴다. 상태 변경(setGalleryTargetPage)은 비동기라 그 값을
  // 읽으면 이전 선택 면에 적용돼 버린다.
  const applyTemplate = async (tpl, pageIdxOverride = null) => {
    pushHistory({ roomFields: LAYOUT_KEYS });
    const pageIdx = pageIdxOverride ?? galleryTargetPage;
    const current = settingsOf({ ...room, ...(tplOverride || {}) }).pageLayouts;
    // 고른 면만 바꾸고 다른 면은 그대로 둔다. 배열 최소 2개를 보장해
    // 1면 템플릿이 나머지 면까지 따라가지 않는다.
    const next = applyTemplateToLayouts(current, pageIdx, tpl);
    const data = {
      pageLayouts: next,
      templateFirst: next[0].template,
      densityFirst: next[0].density, columnsFirst: columnsOf(next[0].columns),
      templateRest: next[1].template,
      densityRest: next[1].density,
      columnsRest: columnsOf(next[1].columns),
    };
    setTplOverride((prev) => ({ ...(prev || {}), ...data }));
    try {
      await updateDoc(doc(db, 'rooms', room.code), { ...data, teacherProof: deleteField() });
      onRoomChange?.(data);
      showToast(`${pageIdx + 1}면 템플릿을 '${tpl.name}'으로 바꿨어요.`);
    } catch (e) {
      if (e?.code === 'permission-denied') {
        // 면별 템플릿 필드 규칙 게시 전: 밀도·단 수만이라도 저장해 본다.
        const { pageLayouts, templateFirst, templateRest, ...restData } = data;
        try {
          await updateDoc(doc(db, 'rooms', room.code),
            { ...restData, teacherProof: deleteField() });
          onRoomChange?.(restData);
        } catch { /* 화면 적용만 유지 */ }
        showToast('템플릿을 화면에 적용했어요. 저장은 새 규칙을 게시한 뒤에 돼요.');
      } else {
        showToast(`템플릿 저장 실패: ${e.message}`);
      }
    }
  };
  const settingsOverride = settingsOpen && settingsForm ? settingsForm : null;
  const baseRoom = { ...room, ...(tplOverride || {}), ...(settingsOverride || {}) };
  const baseSettings = settingsOf(baseRoom);
  const selectedElement = baseSettings.elements
    .find((e) => e.id === selectedElementId) || null;
  // 저장 안 한 초안이 있으면 확인받고 패널을 닫는다. 취소하면 false.
  const closeElementPanel = () => {
    if (!confirmDiscardElementDraft(elementDraft, selectedElement)) return false;
    clearElementPanel();
    return true;
  };
  // 요소 초안은 저장 전에도 지면에 바로 반영한다. 실행 취소 기록은
  // 초안이 아닌 저장된 elements를 기준으로 남는다.
  const liveElements = elementDraft && selectedElement
    ? baseSettings.elements.map((e) => (e.id === elementDraft.id ? elementDraft : e))
    : baseSettings.elements;
  const effectiveRoom = { ...baseRoom, elements: liveElements };
  const roomSettingsNow = { ...baseSettings, elements: liveElements };
  // 지금 쪽 나눔 기준 면 수. 갤러리에서 면을 골라 템플릿을 적용한다.
  const previewPages = articles === null ? []
    : paginateArticles(shown, size, layoutOf(roomSettingsNow));
  const pageCount = Math.max(1, previewPages.length);
  // 빈 구석 제안: 마지막 면이 65% 미만으로 차면 요소·앨범을 제안한다.
  const lastPageFill = previewPages.length > 0
    ? pageFillOf(previewPages[previewPages.length - 1]) : null;
  const showFillSuggest = isOwner && !fillSuggestDismissed && shown.length > 0
    && lastPageFill && lastPageFill.slack > 0.35;
  const openSettingsPanel = () => {
    if (!closeElementPanel()) return;
    setSettingsForm({
      date: room.date || todaySeoul(), issue: String(room.issue),
      size, name: room.name || '', ...baseSettings,
      isPast: false, targetIssue: String(room.issue),
    });
    setGalleryOpen(false);
    setSelectedId(null);
    setSettingsOpen(true);
  };
  const closeSettingsPanel = () => {
    setSettingsOpen(false);
    setSettingsForm(null);
    setSize(sizeOf(room.size)); // 저장 안 한 크기 변경은 되돌린다
  };
  const changeSettingsForm = (next) => {
    setSettingsForm(next);
    if (next.size && next.size !== size) setSize(next.size);
  };
  const savePreviewSettings = async () => {
    const ok = await saveCurrentRoomSettings({
      room, form: settingsForm, onRoomChange, showToast, setBusy: setSettingsBusy,
    });
    if (ok) {
      // 저장된 값이 기자실 설정이 됐으므로 템플릿 임시 적용은 비운다.
      setTplOverride(null);
      setSettingsOpen(false);
      setSettingsForm(null);
    }
  };
  // 면 채우기 토글: 화면에 바로 적용하고 기자실 설정에 저장한다.
  const togglePageFill = async () => {
    const next = !roomSettingsNow.pageFill;
    setTplOverride((prev) => ({ ...(prev || {}), pageFill: next }));
    if (settingsForm) setSettingsForm({ ...settingsForm, pageFill: next });
    try {
      await updateDoc(doc(db, 'rooms', room.code),
        { pageFill: next, teacherProof: deleteField() });
      onRoomChange?.({ pageFill: next });
      showToast(next ? '면 채우기를 켰어요. 단 균형과 세로 맞춤으로 빈 구석을 줄여요.'
        : '면 채우기를 껐어요.');
    } catch (e) {
      showToast(e?.code === 'permission-denied'
        ? '화면에는 반영했어요. 저장은 새 규칙을 게시한 뒤에 돼요.'
        : `면 채우기 저장 실패: ${e.message}`);
    }
  };
  // 요소 저장: 미리보기 이동·크기·인라인 수정·속성 패널이 함께 쓴다.
  // 요소 값은 elements 목록 안에 있어 규칙의 목록 검증 범위 안이다.
  // 규칙 게시 전이면 화면 적용만 유지한다. 실행 취소는 elements만 기록한다.
  const saveElements = async (elements, message, syncDraft = true) => {
    // 저장 모양으로 정규화해 둔다. 초안과 저장본 모양이 같아야
    // 발행 전 '저장 안 한 요소' 판정이 어긋나지 않는다.
    const nextElements = sortedSheetElements(elementsOf({ elements }));
    pushHistory({ roomFields: ['elements'] });
    setTplOverride((prev) => ({ ...(prev || {}), elements: nextElements }));
    if (settingsForm) setSettingsForm({ ...settingsForm, elements: nextElements });
    if (syncDraft && selectedElementId) {
      const next = nextElements.find((e) => e.id === selectedElementId);
      if (next) setElementDraft({ ...next });
      else clearElementPanel();
    }
    try {
      await updateDoc(doc(db, 'rooms', room.code),
        { elements: nextElements, teacherProof: deleteField() });
      onRoomChange?.({ elements: nextElements });
      showToast(message);
    } catch (e) {
      showToast(e?.code === 'permission-denied'
        ? '화면에는 반영했어요. 저장은 새 규칙을 게시한 뒤에 돼요.'
        : `요소 저장 실패: ${e.message}`);
    }
  };
  // 요소 추가: 마지막 면 기사 아래에 넣고 바로 속성 패널을 연다.
  // 면·위치·너비는 패널에서 바꿀 수 있다. 빈 구석 제안도 같은 경로다.
  const addSheetElement = async (type) => {
    if (!closeElementPanel()) return;
    setElementAddOpen(false);
    setGalleryOpen(false);
    setSettingsOpen(false);
    setSelectedId(null);
    const label = ELEMENT_TYPES.find(([k]) => k === type)?.[1] || '알림';
    const el = newSheetElement(
      type, pageCount - 1, roomSettingsNow.elements.length * 10);
    const elements = sortedSheetElements([...roomSettingsNow.elements, el]);
    setSelectedElementId(el.id);
    setElementDraft({ ...elements.find((e) => e.id === el.id) });
    await saveElements(elements,
      `마지막 면에 ${label}을(를) 넣었어요. 오른쪽 패널에서 내용을 고쳐 저장하세요.`,
      false);
  };
  const selectSheetElement = (id) => {
    if (id !== selectedElementId && !closeElementPanel()) return;
    setGalleryOpen(false);
    setSettingsOpen(false);
    setSelectedId(null);
    if (id === selectedElementId && elementDraft) return;
    const el = roomSettingsNow.elements.find((e) => e.id === id);
    setSelectedElementId(id);
    setElementDraft(el ? { ...el } : null);
  };
  const saveElementDraft = async () => {
    if (!elementDraft || !selectedElement) return;
    const elements = sortedSheetElements(baseSettings.elements.map(
      (e) => (e.id === elementDraft.id ? elementDraft : e)));
    await saveElements(elements, '요소 내용을 저장했어요.');
  };
  const deleteSheetElement = async () => {
    if (!selectedElement) return;
    const label = ELEMENT_TYPES.find(([k]) => k === selectedElement.type)?.[1] || '요소';
    const elements = sortedSheetElements(
      baseSettings.elements.filter((e) => e.id !== selectedElement.id));
    clearElementPanel();
    await saveElements(elements, `${label}을(를) 삭제했어요.`, false);
  };
  useEffect(() => {
    if (galleryTargetPage > pageCount - 1) setGalleryTargetPage(Math.max(0, pageCount - 1));
  }, [pageCount, galleryTargetPage]);

  return (
    <main className={printMode === 'screen' ? 'print-screen' : 'print-paper'}>
      <div className="row no-print preview-tools">
        {/* 도구줄 위계: 보기(옅게) · 자주 쓰는 편집(종이색) · 더보기(접음)
            · 발행(도장 빨강 하나만 강조) · 닫기(옅게). 그룹 상자·라벨 없음. */}
        <span className="tool-cluster" role="group" aria-label="보기">
          <select className="tool-ghost tool-select" value={size}
            onChange={(e) => setSize(e.target.value)} aria-label="지면 크기"
            title="이번 인쇄에만 적용되는 지면 크기예요">
            <option value="A2">A2 대판</option>
            <option value="A3">A3 벽신문</option>
            <option value="A4">A4</option>
          </select>
          {isOwner && (
            <button type="button" role="switch" aria-checked={includePending}
              className={`tool-ghost tool-toggle${includePending ? ' on' : ''}`}
              title="검토 중 기사를 배지와 흐림으로 구분해 함께 봐요. 인쇄·PDF와 학생용 신문 보기에는 승인 기사만 나가요"
              onClick={() => setIncludePending((v) => !v)}>
              검토 중 포함{pending.length > 0 ? ` (${pending.length})` : ''}
            </button>
          )}
          {isOwner && (
            <span className="zoom-tools" role="group" aria-label="지면 확대 축소">
              <button type="button" className="tool-ghost" title="축소" aria-label="축소"
                onClick={() => setZoomMode(Math.max(0.4, Math.round((effectiveZoom - 0.1) * 10) / 10))}>−</button>
              <button type="button" className={`tool-ghost${zoomMode === 'fit' ? ' on' : ''}`}
                title="화면 너비에 맞춤" onClick={() => setZoomMode('fit')}>
                맞춤 {Math.round(effectiveZoom * 100)}%
              </button>
              <button type="button" className="tool-ghost" title="확대" aria-label="확대"
                onClick={() => setZoomMode(Math.min(1.5, Math.round((effectiveZoom + 0.1) * 10) / 10))}>+</button>
            </span>
          )}
        </span>
        <span className="tool-cluster tool-cluster-end">
          {isOwner && (
            <>
              <button type="button" aria-expanded={galleryOpen}
                className={`tool-solid${galleryOpen ? ' on' : ''}`}
                title="면을 고르고 템플릿 예시를 눌러 그 면 지면 구성을 바꿔요. 기사 클릭은 속성 조절, 더블클릭은 바로 편집, 점 손잡이 끌기는 순서 변경, 사진 모서리 끌기는 크기 조절이에요"
                onClick={() => {
                  if (!galleryOpen && !closeElementPanel()) return;
                  setSettingsOpen(false); setSelectedId(null);
                  setGalleryOpen((v) => !v);
                }}>
                템플릿
              </button>
              <button type="button" aria-expanded={settingsOpen}
                className={`tool-solid${settingsOpen ? ' on' : ''}`}
                title="제호·테마·발행 정보를 옆 패널에서 바꾸면 지면에 바로 반영돼요"
                onClick={() => (settingsOpen ? closeSettingsPanel() : openSettingsPanel())}>
                신문 설정
              </button>
              <span className="tool-more" ref={elementAddRef}>
                <button type="button" aria-expanded={elementAddOpen}
                  aria-haspopup="menu"
                  className={`tool-solid${elementAddOpen ? ' on' : ''}`}
                  title="알림 박스·일정 표·날씨 칸·한마디·퀴즈 박스·구분선을 마지막 면에 넣고 바로 내용을 고쳐요"
                  onClick={() => setElementAddOpen((v) => !v)}>
                  요소 추가 ▾
                </button>
                {elementAddOpen && (
                  <span className="tool-menu" role="menu" aria-label="요소 추가">
                    {ELEMENT_TYPES.map(([key, label]) => (
                      <button key={key} type="button" role="menuitem"
                        className="tool-menu-item"
                        onClick={() => addSheetElement(key)}>
                        <span>+ {label}</span>
                      </button>
                    ))}
                  </span>
                )}
              </span>
            </>
          )}
          <span className="tool-more" ref={moreRef}>
            <button type="button" className={`tool-ghost${moreOpen ? ' on' : ''}`}
              aria-expanded={moreOpen} aria-haspopup="menu"
              title="면 채우기, 실행 취소, 내보내기"
              onClick={() => setMoreOpen((v) => !v)}>
              더보기 ▾
            </button>
            {moreOpen && (
              <span className="tool-menu" role="menu">
                {isOwner && (
                  <>
                    <button type="button" role="menuitemcheckbox"
                      aria-checked={roomSettingsNow.pageFill}
                      className="tool-menu-item"
                      title="단 균형과 세로 맞춤으로 면 아래 빈 구석을 줄여요"
                      onClick={togglePageFill}>
                      <span>면 채우기</span>
                      <span className="tool-menu-check" aria-hidden="true">
                        {roomSettingsNow.pageFill ? '켜짐' : '꺼짐'}
                      </span>
                    </button>
                    <button type="button" role="menuitem" className="tool-menu-item"
                      disabled={historyCounts.undo === 0}
                      onClick={() => { setMoreOpen(false); undo(); }}>
                      <span>실행 취소</span><span className="tool-menu-key">Ctrl+Z</span>
                    </button>
                    <button type="button" role="menuitem" className="tool-menu-item"
                      disabled={historyCounts.redo === 0}
                      onClick={() => { setMoreOpen(false); redo(); }}>
                      <span>다시 실행</span><span className="tool-menu-key">Ctrl+Shift+Z</span>
                    </button>
                    <span className="tool-menu-sep" aria-hidden="true" />
                  </>
                )}
                <span className="tool-menu-row">
                  <span>PDF 종류</span>
                  <span className="tool-menu-seg" role="group" aria-label="PDF 종류">
                    <button type="button" aria-pressed={printMode === 'print'}
                      className={printMode === 'print' ? 'on' : ''}
                      title="여백을 두고 인쇄해요"
                      onClick={() => setPrintMode('print')}>인쇄용</button>
                    <button type="button" aria-pressed={printMode === 'screen'}
                      className={printMode === 'screen' ? 'on' : ''}
                      title="여백을 줄여 화면용 PDF로 저장해요"
                      onClick={() => setPrintMode('screen')}>화면용</button>
                  </span>
                </span>
                <button type="button" role="menuitem" className="tool-menu-item"
                  disabled={exportBusy}
                  title="승인 기사만 담긴 1면을 PNG 이미지로 저장해요"
                  onClick={() => { setMoreOpen(false); exportPng(); }}>
                  <span>{exportBusy ? 'PNG 만드는 중…' : 'PNG 저장'}</span>
                </button>
                <button type="button" role="menuitem" className="tool-menu-item"
                  title={`승인 기사만 인쇄해요. 인쇄 창에서 용지 크기를 ${size}로 맞추고 'PDF로 저장', 배경 그래픽 켜기, 여백 최소로 고르세요`}
                  onClick={() => { setMoreOpen(false); printSheet(); }}>
                  <span>인쇄 · PDF 저장</span>
                </button>
              </span>
            )}
          </span>
          {isOwner && (
            <button type="button" className="publish-toolbar-btn"
              disabled={publishBusy || articles === null || approved.length === 0}
              onClick={publishNext}
              title={approved.length === 0
                ? '승인된 기사가 있어야 발행할 수 있어요. 기사 검토에서 승인 도장을 먼저 찍어 주세요'
                : settingsOpen
                  ? '신문 설정을 저장하거나 닫은 뒤 발행해 주세요'
                  : `승인 기사 ${approved.length}건으로 제${room.issue}호를 발행하고 다음 호를 시작해요`
                    + (pending.length > 0
                      ? `. 검토 중 ${pending.length}건은 이 호에 남고 다음 호 지면에는 나오지 않아요`
                      : '')}>
              {publishBusy ? '발행 중…' : '발행'}
            </button>
          )}
          {onClose && (
            <button type="button" className="tool-ghost preview-close" onClick={onClose}
              title="열었던 화면으로 돌아가요">닫기</button>
          )}
        </span>
      </div>
      {showFillSuggest && (
        <div className="fill-suggest no-print" role="status">
          <span>마지막 면이 약 {Math.round(lastPageFill.slack * 100)}% 비어요.</span>
          <button type="button" onClick={() => addSheetElement('notice')}>+ 알림 박스</button>
          <button type="button" onClick={() => addSheetElement('weather')}>+ 날씨 칸</button>
          <button type="button" onClick={() => addSheetElement('quote')}>+ 한마디</button>
          <button type="button" onClick={() => addSheetElement('quiz')}>+ 퀴즈 박스</button>
          <button type="button"
            title="마지막 면을 활동사진 앨범 템플릿으로 바꿔요"
            onClick={() => {
              setGalleryTargetPage(pageCount - 1);
              applyTemplate(templateOf('photo-album'), pageCount - 1);
            }}>사진 앨범으로</button>
          <button type="button" className="fill-suggest-close"
            onClick={() => setFillSuggestDismissed(true)}
            title="이 제안 숨기기" aria-label="이 제안 숨기기">×</button>
        </div>
      )}
      <style>{`@media print { @page { size: ${pageSizeCss(size)}; margin: 10mm; } }`}</style>
      <div ref={previewLayoutRef}
        className={`preview-layout${panelOpen ? ' gallery-open' : ''}`}>
        <div className="preview-sheet-wrap" ref={sheetWrapRef}
          style={{ zoom: isOwner ? effectiveZoom : 1 }}>
          {articles === null
            ? <p className="hint no-print">신문을 불러오는 중이에요…</p>
            : <Sheet room={effectiveRoom}
                issue={settingsOverride?.issue || String(room.issue)}
                date={settingsOverride?.date || room.date} size={size}
                articles={shown} markPending={showPending}
                reorderable={isOwner} onReorder={reorderShown}
                onPhotoResize={isOwner ? resizePhoto : null}
                onElementsChange={isOwner ? saveElements : null}
                selectedElementId={isOwner ? selectedElementId : null}
                onSelectElement={isOwner ? selectSheetElement : null}
                selectedPage={galleryOpen ? galleryTargetPage : null}
                onSelectPage={isOwner ? setGalleryTargetPage : null}
                selectedId={isOwner ? selectedId : null}
                onSelect={isOwner ? (id) => {
                  if (!closeElementPanel()) return;
                  setGalleryOpen(false); setSettingsOpen(false);
                  setSelectedId(id);
                } : null}
                onInlineEdit={isOwner ? (a, patch) => saveArticlePatch(
                  a, patch, '지면 위에서 고친 내용을 저장했어요.') : null} />}
        </div>
        {selectedArticle && propertyDraft && isOwner && !galleryOpen && !settingsOpen && (
          <aside className="template-gallery property-panel no-print" aria-label="기사 속성 패널">
            <div className="template-gallery-head">
              <strong>기사 속성</strong>
              <button type="button" className="template-gallery-close"
                onClick={() => setSelectedId(null)} aria-label="속성 패널 닫기">닫기</button>
            </div>
            <p className="hint">{selectedArticle.title} · {selectedArticle.author} 기자</p>
            <ArticleDesignControls compact value={propertyDraft}
              onChange={setPropertyDraft} />
            {propertyDraft.photo && (
              <>
                <div className="row wrap design-row">
                  <strong>사진 위치</strong>
                  {[['', '자동'], ['top', '위'], ['left', '왼쪽'], ['right', '오른쪽']]
                    .map(([v, label]) => (
                      <button key={label} type="button"
                        className={(propertyDraft.photoPos || '') === v ? 'primary' : ''}
                        onClick={() => setPropertyDraft({
                          ...propertyDraft, photoPos: v || null })}>{label}</button>
                    ))}
                </div>
                <label>사진 크기 {photoSizeOf(propertyDraft, 'general')}%
                  <input type="range" min={PHOTO_SIZE_MIN} max={PHOTO_SIZE_MAX} step="5"
                    value={photoSizeOf(propertyDraft, 'general')}
                    onChange={(e) => setPropertyDraft({
                      ...propertyDraft, photoSize: Number(e.target.value) })} />
                </label>
              </>
            )}
            <button type="button" className="primary big" onClick={saveProperty}>
              속성 저장
            </button>
            <ArticleComments roomCode={room.code} articleId={selectedArticle.id}
              authUser={authUser} showToast={showToast} />
          </aside>
        )}
        {selectedElement && elementDraft && isOwner && !galleryOpen && !settingsOpen && (
          <aside className="template-gallery property-panel no-print"
            aria-label="요소 속성 패널">
            <div className="template-gallery-head">
              <strong>요소 속성</strong>
              <button type="button" className="template-gallery-close"
                onClick={closeElementPanel} aria-label="요소 속성 패널 닫기">닫기</button>
            </div>
            <ElementPropertyFields draft={elementDraft}
              onChange={setElementDraft}
              onSave={saveElementDraft} onDelete={deleteSheetElement} />
          </aside>
        )}
        {galleryOpen && isOwner && (
          <TemplateGallery targetPage={galleryTargetPage} setTargetPage={setGalleryTargetPage}
            pageCount={pageCount} pageLayouts={roomSettingsNow.pageLayouts}
            onApply={applyTemplate} onClose={() => setGalleryOpen(false)} />
        )}
        {settingsOpen && settingsForm && isOwner && (
          <aside className="template-gallery settings-panel no-print" aria-label="신문 설정 패널">
            <div className="template-gallery-head">
              <strong>신문 설정</strong>
              <button type="button" className="template-gallery-close"
                onClick={closeSettingsPanel} aria-label="신문 설정 패널 닫기">닫기</button>
            </div>
            <NewspaperSettingsFields form={settingsForm} setForm={changeSettingsForm}
              showToast={showToast} isPastEdit={false} visibleIssue={String(room.issue)}
              currentIssue={String(room.issue)} onSave={savePreviewSettings}
              busy={settingsBusy} />
          </aside>
        )}
      </div>
    </main>
  );
}

/* 학부모용 발행신문 링크(?view=pubId): 로그인 없이 publicIssues 공개 문서만
   읽기 전용으로 본다. rooms 컬렉션은 절대 조회하지 않으며, 구형(?view=코드)·없는
   ID·공개 중단된 링크는 모두 같은 안내 화면으로 통일한다. */
function PublicView({ pubId = '' }) {
  const [state, setState] = useState({
    loading: Boolean(pubId), pubDoc: null, articles: [], error: '',
  });
  useEffect(() => {
    if (!pubId) {
      setState({ loading: false, pubDoc: null, articles: [], error: PUBLIC_LINK_NOTICE });
      return;
    }
    let alive = true;
    (async () => {
      try {
        const snap = await getDoc(doc(db, 'publicIssues', pubId));
        if (!snap.exists()) {
          if (alive) setState({ loading: false, pubDoc: null, articles: [], error: PUBLIC_LINK_NOTICE });
          return;
        }
        const pubDoc = snap.data();
        if (pubDoc.ready !== true) {
          if (alive) {
            setState({
              loading: false, pubDoc: null, articles: [],
              error: '지금은 공개가 중단된 신문이에요. 담임 선생님이 다시 공개하면 이 링크로 볼 수 있어요.',
            });
          }
          return;
        }
        updateDoc(doc(db, 'publicIssues', pubId), { views: increment(1) })
          .catch(() => { /* 규칙 게시 전이면 조회수만 안 오른다 */ });
        const asnap = await getDocs(collection(db, 'publicIssues', pubId, 'articles'));
        const articles = asnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byOrder);
        if (alive) {
          setState({ loading: false, pubDoc, articles, error: '' });
        }
      } catch (e) {
        const msg = e?.code === 'permission-denied' || e?.code === 'not-found'
          ? PUBLIC_LINK_NOTICE
          : studentError(e, '신문을 볼 수 없었어요.');
        if (alive) setState({ loading: false, pubDoc: null, articles: [], error: msg });
      }
    })();
    return () => { alive = false; };
  }, [pubId]);

  if (state.loading) return <main className="card narrow"><p>신문을 불러오는 중이에요…</p></main>;
  if (state.error || !state.pubDoc) {
    return (
      <main className="card narrow">
        <h2>신문을 열 수 없어요</h2>
        <p>{state.error || PUBLIC_LINK_NOTICE}</p>
      </main>
    );
  }
  const pub = state.pubDoc;
  const size = sizeOf(pub.size);
  return (
    <main>
      <div className="row no-print preview-tools">
        <span className="tool-title">
          {pub.name || '우리반 신문'} 제{pub.issue}호
        </span>
        <span className="tool-cluster tool-cluster-end">
        <button type="button" className="tool-solid" onClick={() => window.print()}
          title={`인쇄 창에서 용지 크기를 ${size}로 맞추고 'PDF로 저장', 배경 그래픽 켜기, 여백 최소로 고르세요`}>
          인쇄 · PDF 저장
        </button>
        </span>
      </div>
      <style>{`@media print { @page { size: ${pageSizeCss(size)}; margin: 10mm; } }`}</style>
      <Sheet room={pub} issue={String(pub.issue)} date={pub.date || ''} size={size}
        snapshot={pub} articles={state.articles} />
    </main>
  );
}

/* 신문 한 호 지면. 현재 호 미리보기·지난 신문 보기·학생용 보기가 함께 쓴다.
   기사가 한 면을 넘으면 자동으로 2면, 3면으로 나뉜다.
   지면 스타일·컬러/흑백·언어·발행 정보는 기자실 설정(settingsOf)을 따른다. */
const TYPE_EN = { '학급 소식': 'Class News', '인터뷰': 'Interview', '자유 기사': 'Feature' };
function Sheet({
  room, issue, date, size: sizeProp, articles,
  markPending = false, snapshot = null,
  reorderable = false, onReorder = null, onPhotoResize = null,
  selectedId = null, onSelect = null, onInlineEdit = null,
  selectedPage = null, onSelectPage = null,
  onElementsChange = null,
  selectedElementId: selectedElementProp, onSelectElement = null,
}) {
  const [inlineEdit, setInlineEdit] = useState(null); // {id, field, value}
  const saveInline = () => {
    if (!inlineEdit || !onInlineEdit) { setInlineEdit(null); return; }
    const article = articles.find((a) => a.id === inlineEdit.id);
    const value = inlineEdit.value.trim();
    setInlineEdit(null);
    if (!article || !value || value === textOf(article[inlineEdit.field]).trim()) return;
    onInlineEdit(article, { [inlineEdit.field]: value.slice(
      0, inlineEdit.field === 'body' ? 5000 : 200) });
  };
  const inlineField = (a, field, className, multiline = false) => {
    if (inlineEdit?.id === a.id && inlineEdit.field === field) {
      const common = {
        className: `inline-edit ${className}`, value: inlineEdit.value, autoFocus: true,
        onChange: (e) => setInlineEdit({ ...inlineEdit, value: e.target.value }),
        onBlur: saveInline,
        onClick: (e) => e.stopPropagation(),
        onKeyDown: (e) => {
          if (e.key === 'Escape') setInlineEdit(null);
          if (e.key === 'Enter' && (!multiline || e.ctrlKey)) {
            e.preventDefault(); e.currentTarget.blur();
          }
        },
      };
      return multiline
        ? <textarea {...common} rows={8} aria-label="본문 바로 편집" />
        : <input {...common} aria-label="제목 바로 편집" />;
    }
    return null;
  };
  const articleProps = (a) => (onSelect ? {
    onClick: (e) => {
      if (e.target.closest('button,input,textarea,select,a')) return;
      onSelect(a.id);
    },
    title: '더블클릭해 바로 고쳐요',
  } : {});
  const selectedClass = (a) => (selectedId === a.id ? ' selected-article' : '');
  // 드래그 순서 바꾸기(선생님 미리보기 전용): 기사 오른쪽 위 손잡이를
  // 마우스·터치로 끌어 놓을 위치를 표시하고, 놓으면 새 순서 배열을 넘긴다.
  // 자유 고정 배치가 아니라 순서만 바꾸고 쪽 나눔은 자동 재계산된다.
  const [drag, setDrag] = useState(null); // {id, from, over, after}
  const dragRef = useRef(null);
  const orderIndexOf = (a) => articles.findIndex((x) => x.id === a.id);
  const finishDrag = (d) => {
    if (!d || d.over == null || !onReorder) return;
    let insert = d.over + (d.after ? 1 : 0);
    if (d.from < insert) insert -= 1;
    if (insert === d.from) return;
    const next = [...articles];
    const [moved] = next.splice(d.from, 1);
    next.splice(insert, 0, moved);
    onReorder(next);
  };
  const dragHandlers = (a) => {
    if (!reorderable || !onReorder) return {};
    const from = orderIndexOf(a);
    return {
      onPointerDown: (e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        const d = { id: a.id, from, over: from, after: false };
        dragRef.current = d; setDrag(d);
      },
      onPointerMove: (e) => {
        const d = dragRef.current;
        if (!d || d.id !== a.id) return;
        const el = document.elementFromPoint(e.clientX, e.clientY)
          ?.closest?.('[data-drag-index]');
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const cy = rect.top + rect.height / 2;
        const cx = rect.left + rect.width / 2;
        // 세로로 충분히 벗어나면 위/아래, 같은 줄(짧은 소식 격자)이면 좌/우.
        const after = e.clientY > cy + rect.height * 0.25 ? true
          : e.clientY < cy - rect.height * 0.25 ? false
            : e.clientX > cx;
        const next = { ...d, over: Number(el.dataset.dragIndex), after };
        dragRef.current = next; setDrag(next);
      },
      onPointerUp: () => { const d = dragRef.current; dragRef.current = null; setDrag(null); finishDrag(d); },
      onPointerCancel: () => { dragRef.current = null; setDrag(null); },
      onKeyDown: (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        const to = from + (e.key === 'ArrowUp' ? -1 : 1);
        if (to < 0 || to >= articles.length) return;
        const next = [...articles];
        [next[from], next[to]] = [next[to], next[from]];
        onReorder(next);
      },
    };
  };
  const dragClass = (a) => {
    if (!drag) return '';
    const idx = orderIndexOf(a);
    if (drag.id === a.id) return ' drag-source';
    if (drag.over === idx) return drag.after ? ' drop-after' : ' drop-before';
    return '';
  };
  const dragHandle = (a) => (reorderable && onReorder ? (
    <button type="button" className="drag-handle no-print"
      title="끌어서 기사 순서를 바꾸세요 (방향키 ↑↓도 돼요). 첫 기사가 머리기사예요"
      aria-label={`'${textOf(a.title, '제목 없음')}' 기사 순서 바꾸기 손잡이`}
      {...dragHandlers(a)}>⠿</button>
  ) : null);
  // 사진 꼭지점 끌기(선생님 미리보기 전용): 사진 모서리 손잡이를 마우스·
  // 터치로 끌면 비율을 유지한 채 크기가 바뀌고, 놓으면 저장돼 쪽 나눔이
  // 다시 계산된다. 순서 손잡이(⠿, 기사 오른쪽 위)와 위치가 겹치지 않는다.
  const [resizing, setResizing] = useState(null); // {id, size} 끌는 중 미리보기
  const resizeRef = useRef(null);
  const clampPhotoSize = (v) => Math.min(
    PHOTO_SIZE_MAX, Math.max(PHOTO_SIZE_MIN, Math.round(v)));
  const photoResizeHandlers = (a, kind, posOverride = null) => {
    if (!reorderable || !onPhotoResize) return {};
    const pos = photoPosOf(a, kind, posOverride);
    return {
      onPointerDown: (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        const figure = e.currentTarget.closest('figure');
        const startW = figure?.getBoundingClientRect().width || 0;
        const displayPct = photoWidthOf(a, kind);
        resizeRef.current = {
          id: a.id, kind, pos, startX: e.clientX, startW,
          colW: displayPct > 0 ? startW / (displayPct / 100) : startW,
          size: photoSizeOf(a, kind),
        };
        setResizing({ id: a.id, size: resizeRef.current.size });
      },
      onPointerMove: (e) => {
        const r = resizeRef.current;
        if (!r || r.id !== a.id || !r.colW) return;
        // 오른쪽 붙은 사진은 왼쪽 아래 꼭지점을 끌므로 방향이 반대다.
        const dx = r.pos === 'right' ? r.startX - e.clientX : e.clientX - r.startX;
        const displayPct = ((r.startW + dx) / r.colW) * 100;
        // 지면 표시 너비 → photoSize 역변환(옆 배치는 30~60%로 눌린 값).
        const size = clampPhotoSize(r.pos === 'top'
          ? displayPct : PHOTO_SIZE_MIN + (displayPct - 30) * 2);
        r.size = size;
        setResizing({ id: a.id, size });
      },
      onPointerUp: () => {
        const r = resizeRef.current;
        resizeRef.current = null;
        setResizing(null);
        if (r && r.size !== photoSizeOf(a, kind)) onPhotoResize(a, r.size);
      },
      onPointerCancel: () => { resizeRef.current = null; setResizing(null); },
      onKeyDown: (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const step = e.key === 'ArrowRight' ? 5 : -5;
        const size = clampPhotoSize(photoSizeOf(a, kind) + step);
        if (size !== photoSizeOf(a, kind)) onPhotoResize(a, size);
      },
    };
  };
  const photoResizeHandle = (a, kind, posOverride = null) => (reorderable && onPhotoResize && a.photo ? (
    <button type="button"
      className={`photo-resize-handle no-print corner-${photoPosOf(a, kind, posOverride) === 'right' ? 'bl' : 'br'}`}
      title="끌어서 사진 크기를 바꾸세요 (방향키 ←→도 돼요). 비율은 유지돼요"
      aria-label={`'${textOf(a.title, '제목 없음')}' 사진 크기 조절 꼭지점`}
      {...photoResizeHandlers(a, kind, posOverride)} />
  ) : null);
  // 발행 스냅샷이 있으면 그 호 설정으로, 없으면(현재 호·옛 호) 기자실 설정으로 그린다.
  const snap = snapshot ? snapshotOf(snapshot) : {};
  const effRoom = { ...room, ...snap };
  if (snapshot) {
    // 발행 스냅샷에 없는 레이아웃 필드는 현재 기자실 설정을 물려받지
    // 않는다. 옛 호(면별 배열 없이 templateFirst/Rest만 있는 호)가
    // 지금 호 템플릿으로 그려지는 것을 막는다.
    for (const key of ['pageLayouts', 'templateFirst', 'templateRest',
      'densityFirst', 'densityRest', 'columnsFirst', 'columnsRest']) {
      if (!(key in snap)) delete effRoom[key];
    }
  }
  const paperName = snap.name || room.name;
  const size = sizeOf(sizeProp || snap.size || room.size);
  const settings = settingsOf(effRoom);
  const en = settings.language === 'en';
  const layout = layoutOf(settings);
  const pageLayoutsKey = JSON.stringify([settings.pageLayouts, settings.elements]);
  const pages = useMemo(
    () => paginateArticles(articles, size, layout),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [articles, size, pageLayoutsKey]);
  const totalPages = pages.length;
  const dateLabel = en && /^\d{4}-\d{2}-\d{2}$/.test(date || '')
    ? new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
      .format(new Date(`${date}T00:00:00Z`))
    : date;
  const issueLabel = en ? `No. ${issue}` : `제${issue}호`;
  const pageLabel = (idx) => (en
    ? `Page ${idx + 1}${totalPages > 1 ? ` of ${totalPages}` : ''}`
    : `${idx + 1}면${totalPages > 1 ? ` / 전체 ${totalPages}면` : ''}`);
  const byline = (author) => (en ? `By ${author}` : `${author} 기자`);

  const pendingBadge = (a) => (markPending && a.status === 'pending'
    ? <span className="pending-badge no-print">검토 중 · 승인 전</span> : null);
  const renderArticle = (a, kind, side, fill = null) => {
    const posOverride = side.template.photoPos || null;
    const pos = photoPosOf(a, kind, posOverride);
    const ps = photoStyleOf(a);
    return (
    <article key={a.id} data-drag-index={reorderable ? orderIndexOf(a) : undefined}
      {...articleProps(a)}
      style={{ '--title-scale': titleScaleOf(a) / 100 }}
      className={`${kind === 'lead' ? 'lead-article' : 'general-article'}${articleSpanOf(a) === 'full' ? ' span-full' : ''}${selectedClass(a)}${markPending && a.status === 'pending' ? ' pending-article' : ''}${dragClass(a)}`}>
      {dragHandle(a)}
      <span className="kicker">{en ? (TYPE_EN[a.type] || a.type) : a.type}</span>
      {pendingBadge(a)}
      {inlineField(a, 'title', kind === 'lead' ? 'inline-title-lead' : 'inline-title')
        || (kind === 'lead'
          ? <h2 onDoubleClick={() => onInlineEdit
              && setInlineEdit({ id: a.id, field: 'title', value: a.title || '' })}>{a.title}</h2>
          : <h3 onDoubleClick={() => onInlineEdit
              && setInlineEdit({ id: a.id, field: 'title', value: a.title || '' })}>{a.title}</h3>)}
      {a.subtitle && <p className={kind === 'lead' ? 'lead-subtitle' : 'subtitle'}>{a.subtitle}</p>}
      <p className="byline">{byline(a.author)}</p>
      {a.photo && (
        <figure className={`article-photo pos-${pos}${reorderable && onPhotoResize ? ' resizable' : ''}`}
          style={{
            // 면 채우기: 수동 크기를 정하지 않은 사진은 빈 공간만큼 조금 키운다.
            width: `${Math.min(100, photoWidthOf(
              resizing?.id === a.id ? { ...a, photoSize: resizing.size } : a, kind, posOverride)
              * (fill && !hasManualPhotoSize(a) && resizing?.id !== a.id
                ? fill.photoScale : 1))}%`,
          }}>
          <span className="photo-crop-frame" style={{ borderRadius: ps.radius }}>
            <img src={a.photo} alt={a.photoCaption || a.title} style={{
              objectPosition: `${ps.cropX}% ${ps.cropY}%`,
              transform: `scale(${ps.cropZoom / 100})`,
              filter: photoFilterCss(ps.filter), borderRadius: ps.radius,
            }} />
          </span>
          {a.photoCaption && <figcaption>{a.photoCaption}</figcaption>}
          {resizing?.id === a.id && (
            <span className="photo-resize-badge no-print">{resizing.size}%</span>
          )}
          {photoResizeHandle(a, kind, posOverride)}
        </figure>
      )}
      {inlineField(a, 'body', 'inline-body', true)
        || textOf(a.body).split(/\n+/).map((para, i) => (
        <React.Fragment key={i}>
          <p className="body-text" onDoubleClick={() => onInlineEdit
            && setInlineEdit({ id: a.id, field: 'body', value: a.body || '' })}>{para}</p>
          {i === 0 && quoteOf(a) && <blockquote className="pull-quote">{quoteOf(a)}</blockquote>}
        </React.Fragment>
        ))}
    </article>
    );
  };
  // 활동사진 앨범 카드: 사진+제목+설명 중심. 사진이 없으면 본문 앞부분을 보여 준다.
  const renderAlbumCard = (a) => (
    <article key={a.id} data-drag-index={reorderable ? orderIndexOf(a) : undefined}
      {...articleProps(a)} style={{ '--title-scale': titleScaleOf(a) / 100 }}
      className={`album-card${selectedClass(a)}${markPending && a.status === 'pending' ? ' pending-article' : ''}${dragClass(a)}`}>
      {dragHandle(a)}
      {pendingBadge(a)}
      {a.photo
        ? (
          <figure className="album-photo">
            <span className="photo-crop-frame" style={{ borderRadius: photoStyleOf(a).radius }}>
              <img src={a.photo} alt={a.photoCaption || a.title} style={{
                objectPosition: `${photoStyleOf(a).cropX}% ${photoStyleOf(a).cropY}%`,
                transform: `scale(${photoStyleOf(a).cropZoom / 100})`,
                filter: photoFilterCss(photoStyleOf(a).filter),
                borderRadius: photoStyleOf(a).radius,
              }} />
            </span>
          </figure>
        )
        : <p className="album-excerpt">{textOf(a.body).slice(0, 120)}</p>}
      {inlineField(a, 'title', 'inline-title') || (
        <strong onDoubleClick={() => onInlineEdit
          && setInlineEdit({ id: a.id, field: 'title', value: a.title || '' })}>{a.title}</strong>
      )}
      {a.photoCaption && <span className="album-caption">{a.photoCaption}</span>}
      <span className="byline">{byline(a.author)}</span>
    </article>
  );

  // 지면 요소 편집(선생님 미리보기 전용): 점 손잡이로 끌어 면 안 순서와
  // 면을 바꾸고, 꼭지점으로 너비를 조절한다(단 경계 근처에서는 단에 붙음).
  const elementsEditable = Boolean(reorderable && onElementsChange);
  // 요소 선택: 미리보기가 속성 패널을 열 수 있게 밖에서 받을 수도 있다.
  // 손잡이(끌기·크기)는 패널을 열지 않고 테두리만 표시한다(끌는 중
  // 패널이 열리면 지면 배율이 바뀌어 끌기가 튄다). 클릭만 패널을 연다.
  const [internalElementId, setInternalElementId] = useState(null);
  const selectedElementId = selectedElementProp !== undefined
    ? selectedElementProp : internalElementId;
  const markElement = (id) => setInternalElementId(id);
  const selectElement = (id) => { setInternalElementId(id); onSelectElement?.(id); };
  const [elementInline, setElementInline] = useState(null); // {id, field, value}
  const [elementDrag, setElementDrag] = useState(null); // {id, overId, after, overPage}
  const elementDragRef = useRef(null);
  const [elementResizing, setElementResizing] = useState(null); // {id, widthPct, span}
  const elementResizeRef = useRef(null);
  const allElements = settings.elements || [];
  const commitElements = (next, message) => {
    onElementsChange(next.map((e, i) => ({ ...e, order: i * 10 })), message);
  };
  const finishElementDrag = (d) => {
    if (!d) return;
    const from = allElements.findIndex((e) => e.id === d.id);
    if (from < 0) return;
    const moved = allElements[from];
    // 제자리에서 눌렀다 놓은 경우(자기 위·같은 면)는 아무것도 안 바꾼다.
    if (d.overId === d.id && d.overPage === moved.page) return;
    // 다른 위치(기사 위/아래) 요소 위에 놓으면 그 위치를 따른다.
    const overPlace = d.overId && d.overId !== d.id
      ? allElements.find((e) => e.id === d.overId)?.place : null;
    const place = overPlace || moved.place || 'top';
    const rest = allElements.filter((e) => e.id !== d.id);
    let insertAt; let page;
    if (d.overId && d.overId !== d.id) {
      const overIdx = rest.findIndex((e) => e.id === d.overId);
      if (overIdx < 0) return;
      page = rest[overIdx].page;
      insertAt = overIdx + (d.after ? 1 : 0);
    } else if (d.overPage != null) {
      page = d.overPage;
      // 그 면 요소들의 맨 뒤(없으면 면 순서에 맞는 자리)에 넣는다.
      insertAt = rest.findIndex((e) => e.page > page);
      if (insertAt < 0) insertAt = rest.length;
    } else return;
    if (page === moved.page
      && rest.slice(0, insertAt).filter((e) => e.page === page).length
        === allElements.slice(0, from).filter((e) => e.page === page).length
      && insertAt === from) return;
    const next = [...rest];
    next.splice(insertAt, 0, { ...moved, page, place });
    commitElements(next, page !== moved.page
      ? `요소를 ${page + 1}면으로 옮겼어요.` : '요소 순서를 바꿨어요.');
  };
  const elementDragHandlers = (el) => {
    if (!elementsEditable) return {};
    return {
      onPointerDown: (e) => {
        e.preventDefault(); e.stopPropagation();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        markElement(el.id);
        const d = { id: el.id, overId: el.id, after: false, overPage: el.page };
        elementDragRef.current = d; setElementDrag(d);
      },
      onPointerMove: (e) => {
        const d = elementDragRef.current;
        if (!d || d.id !== el.id) return;
        const overEl = document.elementFromPoint(e.clientX, e.clientY)
          ?.closest?.('[data-element-id]');
        if (overEl) {
          const rect = overEl.getBoundingClientRect();
          const cy = rect.top + rect.height / 2;
          const cx = rect.left + rect.width / 2;
          const after = e.clientY > cy + rect.height * 0.25 ? true
            : e.clientY < cy - rect.height * 0.25 ? false
              : e.clientX > cx;
          const next = {
            ...d, overId: overEl.dataset.elementId, after,
            overPage: Number(overEl.dataset.elementPage),
            overPlace: overEl.dataset.elementPlace || null,
          };
          elementDragRef.current = next; setElementDrag(next);
          return;
        }
        const sheetEl = document.elementFromPoint(e.clientX, e.clientY)
          ?.closest?.('[data-sheet-page]');
        if (!sheetEl) return;
        const next = {
          ...d, overId: null, after: true,
          overPage: Number(sheetEl.dataset.sheetPage),
        };
        elementDragRef.current = next; setElementDrag(next);
      },
      onPointerUp: () => {
        const d = elementDragRef.current;
        elementDragRef.current = null; setElementDrag(null);
        finishElementDrag(d);
      },
      onPointerCancel: () => { elementDragRef.current = null; setElementDrag(null); },
      onKeyDown: (e) => {
        const from = allElements.findIndex((x) => x.id === el.id);
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          // 같은 면 안에서만 순서를 바꾼다. 면 이동은 ←→.
          const to = from + (e.key === 'ArrowUp' ? -1 : 1);
          if (to < 0 || to >= allElements.length
            || allElements[to].page !== el.page) return;
          const next = [...allElements];
          [next[from], next[to]] = [next[to], next[from]];
          commitElements(next, '요소 순서를 바꿨어요.');
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const page = Math.min(39, Math.max(0,
            el.page + (e.key === 'ArrowRight' ? 1 : -1)));
          if (page === el.page) return;
          commitElements(allElements.map((x) => (x.id === el.id ? { ...x, page } : x)),
            `요소를 ${page + 1}면으로 옮겼어요.`);
        }
      },
    };
  };
  const snapElementWidth = (pct, columns) => {
    const cols = Math.max(1, columns || 2);
    const candidates = [
      ['col1', Math.round(100 / cols)],
      ['col2', Math.min(100, Math.round(200 / cols))],
      ['full', 100],
    ];
    const hit = candidates.find(([, w]) => Math.abs(w - pct) <= 3);
    return hit
      ? { widthPct: hit[1], span: hit[0] }
      : { widthPct: Math.min(100, Math.max(20, Math.round(pct))), span: null };
  };
  const elementResizeHandlers = (el, columns) => {
    if (!elementsEditable) return {};
    return {
      onPointerDown: (e) => {
        e.preventDefault(); e.stopPropagation();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        markElement(el.id);
        const box = e.currentTarget.closest('[data-element-id]');
        const container = e.currentTarget.closest('.sheet-elements');
        elementResizeRef.current = {
          id: el.id, startX: e.clientX,
          startW: box?.getBoundingClientRect().width || 0,
          containerW: container?.clientWidth || 0, columns,
          ...snapElementWidth(elementWidthPct(el, columns), columns),
        };
        setElementResizing({
          id: el.id, widthPct: elementResizeRef.current.widthPct,
          span: elementResizeRef.current.span,
        });
      },
      onPointerMove: (e) => {
        const r = elementResizeRef.current;
        if (!r || r.id !== el.id || !r.containerW) return;
        const pct = ((r.startW + (e.clientX - r.startX)) / r.containerW) * 100;
        const snapped = snapElementWidth(pct, r.columns);
        r.widthPct = snapped.widthPct; r.span = snapped.span;
        setElementResizing({ id: el.id, ...snapped });
      },
      onPointerUp: () => {
        const r = elementResizeRef.current;
        elementResizeRef.current = null; setElementResizing(null);
        if (!r) return;
        const patch = r.span
          ? { span: r.span, widthPct: null } : { widthPct: r.widthPct };
        if (patch.span === el.span && !el.widthPct) return;
        if (!patch.span && patch.widthPct === el.widthPct) return;
        commitElements(allElements.map((x) => (x.id === el.id ? { ...x, ...patch } : x)),
          r.span
            ? `요소 너비를 ${ELEMENT_SPANS.find(([k]) => k === r.span)?.[1]}으로 맞췄어요.`
            : `요소 너비를 ${r.widthPct}%로 바꿨어요.`);
      },
      onPointerCancel: () => { elementResizeRef.current = null; setElementResizing(null); },
      onKeyDown: (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const pct = elementWidthPct(el, columns) + (e.key === 'ArrowRight' ? 5 : -5);
        const snapped = snapElementWidth(pct, columns);
        const patch = snapped.span
          ? { span: snapped.span, widthPct: null } : { widthPct: snapped.widthPct };
        commitElements(allElements.map((x) => (x.id === el.id ? { ...x, ...patch } : x)),
          '요소 너비를 바꿨어요.');
      },
    };
  };
  const elementDragClass = (el) => {
    if (!elementDrag) return '';
    if (elementDrag.id === el.id) return ' drag-source';
    if (elementDrag.overId === el.id) {
      return elementDrag.after ? ' drop-after' : ' drop-before';
    }
    return '';
  };
  // 요소 더블클릭 바로 편집: 기사 제목·본문과 같은 방식. 놓으면(blur)
  // elements 전체를 넘겨 저장하고, 실행 취소 범위도 elements 하나로 남는다.
  const saveElementInline = () => {
    if (!elementInline) return;
    const el = allElements.find((x) => x.id === elementInline.id);
    const limits = { title: 80, body: 1000, choices: 500, answer: 200 };
    const value = elementInline.value.slice(0, limits[elementInline.field] || 1000);
    setElementInline(null);
    if (!el || value === String(el[elementInline.field] || '')) return;
    commitElements(allElements.map((x) => (x.id === el.id
      ? { ...x, [elementInline.field]: value } : x)), '요소 내용을 고쳤어요.');
  };
  const elementInlineField = (el, field, multiline = false) => {
    if (!elementsEditable || elementInline?.id !== el.id
      || elementInline.field !== field) return null;
    const common = {
      className: `inline-edit inline-element-${field} no-print`,
      value: elementInline.value, autoFocus: true,
      'aria-label': '요소 바로 편집',
      onChange: (e) => setElementInline({ ...elementInline, value: e.target.value }),
      onBlur: saveElementInline,
      onClick: (e) => e.stopPropagation(),
      onDoubleClick: (e) => e.stopPropagation(),
      onKeyDown: (e) => {
        if (e.key === 'Escape') setElementInline(null);
        if (e.key === 'Enter' && (!multiline || e.ctrlKey)) {
          e.preventDefault(); e.currentTarget.blur();
        }
      },
    };
    return multiline
      ? <textarea {...common} rows={field === 'choices' ? 3 : 4} />
      : <input {...common} />;
  };
  const elementDoubleClick = (el, field) => (elementsEditable ? {
    onDoubleClick: (e) => {
      e.stopPropagation();
      selectElement(el.id);
      setElementInline({ id: el.id, field, value: String(el[field] || '') });
    },
  } : {});
  const renderElements = (pageIdx, side, place = 'top') => {
    const items = allElements.filter(
      (e) => e.page === pageIdx && (e.place === 'bottom') === (place === 'bottom'));
    if (items.length === 0) return null;
    const columns = side?.columns || 2;
    return (
      <section className={`sheet-elements elements-${place}`} aria-label="지면 요소">
        {items.map((el) => {
          const live = elementResizing?.id === el.id ? elementResizing : null;
          const pct = live ? live.widthPct : elementWidthPct(el, columns);
          const basis = pct >= 100 ? '100%' : `calc(${pct}% - 6px)`;
          const common = {
            'data-element-id': elementsEditable ? el.id : undefined,
            'data-element-page': elementsEditable ? pageIdx : undefined,
            'data-element-place': elementsEditable ? place : undefined,
            style: { flexBasis: basis, maxWidth: basis, ...elementCssVars(el) },
            title: elementsEditable
              ? '더블클릭해 바로 고쳐요'
              : undefined,
            onClick: elementsEditable ? (e) => {
              if (e.target.closest('button,input,textarea,select,a')) return;
              selectElement(el.id);
            } : undefined,
          };
          const selected = elementsEditable && selectedElementId === el.id;
          const handles = elementsEditable ? (
            <>
              <button type="button" className="drag-handle element-drag-handle no-print"
                title="끌어서 요소 위치를 바꾸세요. 다른 면으로 끌면 그 면으로 옮겨요 (방향키 ↑↓ 순서, ←→ 면)"
                aria-label={`'${el.title || '요소'}' 요소 이동 손잡이`}
                {...elementDragHandlers(el)}>⠿</button>
              <button type="button"
                className="photo-resize-handle element-resize-handle no-print corner-br"
                title="끌어서 요소 너비를 바꾸세요. 단 경계 근처에서는 1단·2단·전폭에 붙어요 (방향키 ←→도 돼요)"
                aria-label={`'${el.title || '요소'}' 요소 너비 조절 꼭지점`}
                {...elementResizeHandlers(el, columns)} />
              {live && (
                <span className="photo-resize-badge element-resize-badge no-print">
                  {live.span
                    ? ELEMENT_SPANS.find(([k]) => k === live.span)?.[1]
                    : `${live.widthPct}%`}
                </span>
              )}
            </>
          ) : null;
          const cls = `${selected ? ' selected-element' : ''}${elementDragClass(el)}`;
          if (el.type === 'divider') {
            return (
              <div key={el.id} {...common} className={`sheet-element-wrap${cls}`}>
                <hr className="sheet-divider" />
                {handles}
              </div>
            );
          }
          if (el.type === 'schedule') {
            const rows = el.body.split(/\n+/).filter(Boolean).map((line) => {
              const [when, ...rest] = line.split(/[|:]/);
              return [when.trim(), rest.join(' ').trim()];
            });
            return (
              <div key={el.id} {...common} className={`sheet-element schedule${cls}`}>
                {handles}
                {elementInlineField(el, 'title')
                  || <strong {...elementDoubleClick(el, 'title')}>
                    {el.title || (en ? 'Schedule' : '일정')}</strong>}
                {elementInlineField(el, 'body', true) || (
                  <table {...elementDoubleClick(el, 'body')}><tbody>
                    {rows.map(([when, what], i) => (
                      <tr key={i}><th>{when}</th><td>{what}</td></tr>
                    ))}
                  </tbody></table>
                )}
              </div>
            );
          }
          if (el.type === 'quiz') {
            const choices = String(el.choices || '').split(/\n+/).filter(Boolean);
            return (
              <div key={el.id} {...common} className={`sheet-element quiz${cls}`}>
                {handles}
                {elementInlineField(el, 'title')
                  || <strong {...elementDoubleClick(el, 'title')}>
                    {el.title || (en ? 'Quiz' : '퀴즈')}</strong>}
                {elementInlineField(el, 'body', true)
                  || el.body.split(/\n+/).map((line, i) => (
                    <p key={i} {...elementDoubleClick(el, 'body')}>{line}</p>))}
                {elementInlineField(el, 'choices', true) || (choices.length > 0 && (
                  <ol className="quiz-choices" {...elementDoubleClick(el, 'choices')}>
                    {choices.map((choice, i) => <li key={i}>{choice}</li>)}
                  </ol>
                ))}
                {elementInlineField(el, 'answer') || (el.answer && (
                  <span className="quiz-answer" {...elementDoubleClick(el, 'answer')}>
                    {en ? 'Answer' : '정답'}: {el.answer}
                  </span>
                ))}
              </div>
            );
          }
          return (
            <div key={el.id} {...common} className={`sheet-element ${el.type}${cls}`}>
              {handles}
              {elementInlineField(el, 'title')
                || <strong {...elementDoubleClick(el, 'title')}>{el.title}</strong>}
              {elementInlineField(el, 'body', true)
                || el.body.split(/\n+/).map((line, i) => (
                  <p key={i} {...elementDoubleClick(el, 'body')}>{line}</p>))}
            </div>
          );
        })}
      </section>
    );
  };
  const theme = themeOf(settings.theme);
  const sheetVars = {
    '--sheet-bg': theme.bg, '--sheet-ink': theme.ink,
    '--sheet-accent': theme.accent, '--sheet-muted': theme.muted,
    '--sheet-rule': theme.rule,
    '--masthead-scale': settings.mastheadScale / 100,
    '--masthead-color': settings.mastheadColor || theme.ink,
  };

  return (
    <div className={`issue-sheets${reorderable ? ' reorderable' : ''}`}>
      {pages.map((page, pageIdx) => {
        const side = layout.sideFor(pageIdx);
        const tpl = side.template;
        // 면 채우기: 빈 비율만큼 간격·줄 간격을 나눠 세로 맞춤한다.
        const fill = settings.pageFill ? pageFillOf(page) : null;
        const pageVars = fill ? {
          ...sheetVars,
          '--fill-gap': `${fill.gap}px`,
          '--fill-lh': fill.lineHeight,
        } : sheetVars;
        return (
        <div key={pageIdx} style={pageVars}
          data-sheet-page={elementsEditable || onSelectPage ? pageIdx : undefined}
          title={onSelectPage
            ? `${pageIdx + 1}면을 클릭하면 템플릿 적용 면으로 골라요` : undefined}
          onClick={onSelectPage ? (e) => {
            // 손잡이·입력란 클릭은 면 선택으로 보지 않는다. 기사·요소
            // 클릭은 각자 선택되면서 그 면도 템플릿 대상으로 함께 골라진다.
            if (e.target.closest('button,input,textarea,select,a')) return;
            onSelectPage(pageIdx);
          } : undefined}
          className={`sheet ${size.toLowerCase()} style-${tpl.sheetStyle || settings.sheetStyle} ${tpl.colorMode || settings.colorMode} lang-${settings.language} density-${side.density} cols-${side.columns} tpl-${tpl.id} mode-${tpl.mode} theme-${theme.id}${fill ? ' page-fill' : ''}${selectedPage === pageIdx ? ' page-target' : ''}`}>
          {selectedPage === pageIdx && (
            <span className="page-target-badge no-print" aria-hidden="true">
              {pageIdx + 1}면 템플릿 대상
            </span>
          )}
          {pageIdx === 0 ? (
            <header className="masthead">
              {settings.showHeaderFooter && (
                <div className="masthead-meta">
                  <span>{issueLabel}</span><span>{dateLabel}</span>
                  <span>{pageLabel(0)}</span>
                </div>
              )}
              <h1 className={`masthead-font-${settings.mastheadFont}`}>
                {settings.mastheadLogo && (
                  <img className="masthead-logo" src={settings.mastheadLogo} alt="" />
                )}
                <span>{paperName}</span>
              </h1>
              {(settings.publisher || settings.editorName) && (
                <p className="masthead-publisher">
                  {settings.publisher}
                  {settings.publisher && settings.editorName ? ' · ' : ''}
                  {settings.editorName
                    ? `${en ? 'Editor' : '발행인'} ${settings.editorName}` : ''}
                </p>
              )}
              <div className="masthead-rule" />
            </header>
          ) : (
            settings.showHeaderFooter ? (
              <header className="page-header">
                <strong>{paperName}</strong>
                <span>{issueLabel} · {pageLabel(pageIdx)}</span>
                <span>{dateLabel}</span>
              </header>
            ) : null
          )}

          {articles.length === 0 && (
            <p className="empty-sheet">
              {en ? 'No approved articles in this issue yet.' : '이 호에는 승인된 기사가 없어요.'}
            </p>
          )}
          {renderElements(pageIdx, side, 'top')}
          {page.lead && renderArticle(page.lead, 'lead', side, fill)}
          {page.general.length > 0 && (
            <div className="columns">
              {page.general.map((a) => renderArticle(a, 'general', side, fill))}
            </div>
          )}
          {page.album.length > 0 && (
            <section className="album-section">
              {tpl.mode === 'mix' && <h3>{en ? 'Class Album' : '학급 앨범'}</h3>}
              <div className="album-grid">
                {page.album.map((a) => renderAlbumCard(a))}
              </div>
            </section>
          )}
          {page.shorts.length > 0 && (
            <section className="shorts-strip">
              {tpl.mode !== 'briefs' && <h3>{en ? 'Briefs' : '짧은 소식'}</h3>}
              <div className="shorts-grid">
                {page.shorts.map((a) => (
                  <article key={a.id} data-drag-index={reorderable ? orderIndexOf(a) : undefined}
                    {...articleProps(a)} style={{ '--title-scale': titleScaleOf(a) / 100 }}
                    className={`${selectedClass(a)}${markPending && a.status === 'pending' ? ' pending-article' : ''}${dragClass(a)}`}>
                    {dragHandle(a)}
                    {pendingBadge(a)}
                    {inlineField(a, 'title', 'inline-title') || (
                      <strong onDoubleClick={() => onInlineEdit
                        && setInlineEdit({ id: a.id, field: 'title', value: a.title || '' })}>
                        {textOf(a.title, en ? 'Untitled' : '제목 없음')}
                      </strong>
                    )}
                    {inlineField(a, 'body', 'inline-body', true) || (
                      <p onDoubleClick={() => onInlineEdit
                        && setInlineEdit({ id: a.id, field: 'body', value: a.body || '' })}>
                        {textOf(a.body)}
                      </p>
                    )}
                    <span className="byline">{byline(textOf(a.author, en ? 'Anonymous' : '이름 없음'))}</span>
                  </article>
                ))}
              </div>
            </section>
          )}

          {renderElements(pageIdx, side, 'bottom')}
          {pageIdx === totalPages - 1 && settings.editorNote && (
            <section className="editor-note">
              <h3>{en ? "Editor's Note" : '편집장의 말'}</h3>
              {settings.editorNote.split(/\n+/).map((para, i) => <p key={i}>{para}</p>)}
              {(settings.publisher || settings.editorName) && (
                <p className="editor-note-sign">
                  {[settings.publisher, settings.editorName].filter(Boolean).join(' · ')}
                </p>
              )}
            </section>
          )}

          {settings.showHeaderFooter && (
          <footer className="sheet-footer">
            {en
              ? `${paperName} ${issueLabel} · Published ${dateLabel} · ${pageLabel(pageIdx)}`
              : `${paperName} 제${issue}호 · ${date} 발행 · ${pageLabel(pageIdx)}`}
          </footer>
          )}
        </div>
        );
      })}
    </div>
  );
}
