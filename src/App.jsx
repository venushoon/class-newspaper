import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, query, where, writeBatch, getCountFromServer,
  deleteField, serverTimestamp,
} from 'firebase/firestore';
import { db, initError, ensureAnonymousAuth } from './firebase.js';
import {
  teacherHash, makeRoomCode, todaySeoul, compressPhoto,
  getGeminiKey, setGeminiKey, polishWithGemini, paginateArticles,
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
const issueOf = (a, room) => String(a.issue ?? room.issue);
// 호별 쿼리는 복합 인덱스를 피하려고 orderBy 없이 읽고 여기서 정렬한다.
const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);

const session = {
  get(k) { try { return sessionStorage.getItem(`cn-${k}`) || ''; } catch { return ''; } },
  set(k, v) { try { v ? sessionStorage.setItem(`cn-${k}`, v) : sessionStorage.removeItem(`cn-${k}`); } catch {} },
};

// 선생님 방 기억: 방 목록 조회가 규칙으로 막혀 있어, 코드 없이 입장하려면
// 이 브라우저가 방 코드를 기억해야 한다. 방을 만들거나 선생님 로그인이
// 성공하면 코드와 신문 이름을 localStorage에 최근 순으로 저장한다.
const TEACHER_ROOMS_KEY = 'cn-teacher-rooms';
function loadTeacherRooms() {
  try {
    const list = JSON.parse(localStorage.getItem(TEACHER_ROOMS_KEY) || '[]');
    return Array.isArray(list)
      ? list.filter((r) => r && /^(\d{6}|\d{8})$/.test(r.code || '') && r.name)
      : [];
  } catch { return []; }
}
function rememberTeacherRoom(code, name) {
  if (!code || !name) return;
  try {
    const rest = loadTeacherRooms().filter((r) => r.code !== code);
    localStorage.setItem(TEACHER_ROOMS_KEY,
      JSON.stringify([{ code, name, lastUsed: Date.now() }, ...rest].slice(0, 10)));
  } catch {}
}
function forgetTeacherRoom(code) {
  try {
    localStorage.setItem(TEACHER_ROOMS_KEY,
      JSON.stringify(loadTeacherRooms().filter((r) => r.code !== code)));
  } catch {}
}

// 옛 방식 선생님 쓰기: 증명(비밀번호 해시)을 실어 보내고 곧바로 지운다.
// 새 규칙 게시 후에는 ownerUid가 내 uid인 방에서 증명 없이 쓰므로 이 경로는
// 규칙 게시 전 구간과, 아직 claim하지 않은 방에서만 쓰인다.
async function teacherUpdate(ref, data, proof) {
  await updateDoc(ref, { ...data, teacherProof: proof });
  await updateDoc(ref, { teacherProof: deleteField() });
}

export default function App() {
  const [view, setView] = useState('home');
  const [room, setRoom] = useState(null); // {code, name, issue, date, size, students, status}
  const [studentName, setStudentName] = useState(session.get('student'));
  const [proof, setProof] = useState(session.get('proof'));
  const [uid, setUid] = useState(null);
  const [toast, setToast] = useState('');

  // 익명 로그인으로 uid를 확보한다. 콘솔에서 아직 켜지 않았으면 null로 두고
  // 기존 비밀번호 증명 방식으로 동작한다.
  useEffect(() => { ensureAnonymousAuth().then(setUid); }, []);

  const showToast = (msg) => { setToast(msg); setTimeout(() => setToast(''), 3500); };

  // 새로고침해도 방에 남아 있게: 저장된 코드로 방 정보 복원
  useEffect(() => {
    const code = session.get('code');
    if (!db || !code) return;
    getDoc(doc(db, 'rooms', code)).then((snap) => {
      if (snap.exists()) setRoom({ code, ...snap.data() });
    }).catch(() => {});
  }, []);

  // 방 문서를 구독해 발행(호수 변경)·명단 변경이 열려 있는 화면에도 반영되게 한다.
  const roomCode = room?.code;
  useEffect(() => {
    if (!db || !roomCode) return;
    return onSnapshot(doc(db, 'rooms', roomCode), (snap) => {
      if (snap.exists()) {
        setRoom((r) => (r && r.code === roomCode ? { code: roomCode, ...snap.data() } : r));
      }
    }, () => {});
  }, [roomCode]);

  const enterRoom = (code, data) => {
    session.set('code', code);
    setRoom({ code, ...data });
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
    <div className={`page view-${view}`}>
      <header className="topbar no-print">
        <h1>우리반 신문 만들기</h1>
        <nav>
          <button className={view === 'home' ? 'on' : ''} onClick={() => setView('home')}>시작</button>
          <button className={view === 'write' ? 'on' : ''} disabled={!room} onClick={() => setView('write')}>기사 쓰기</button>
          <button className={view === 'teacher' ? 'on' : ''} onClick={() => setView('teacher')}>선생님 편집</button>
          <button className={view === 'preview' ? 'on' : ''} disabled={!room} onClick={() => setView('preview')}>지면 보기</button>
        </nav>
        {room && <span className="room-chip">{room.name} 제{room.issue}호 · 코드 {room.code}</span>}
      </header>

      {view === 'home' && (
        <Home
          uid={uid}
          onRoomReady={(code, data, isTeacher, hash) => {
            enterRoom(code, data);
            if (isTeacher) {
              rememberTeacherRoom(code, data.name);
              setProof(hash); session.set('proof', hash); setView('teacher');
            }
          }}
          onStudentReady={(code, data, name) => {
            enterRoom(code, data);
            setStudentName(name); session.set('student', name);
            setView('write');
          }}
          showToast={showToast}
        />
      )}
      {view === 'write' && room && (
        <WriteArticle room={room} studentName={studentName} showToast={showToast}
          onRoomChange={(data) => setRoom((r) => ({ ...r, ...data }))}
          onSubmitted={() => showToast('기사를 제출했어요. 선생님 확인을 기다려 주세요.')} />
      )}
      {view === 'teacher' && (
        <Teacher
          room={room} proof={proof} uid={uid}
          onLogout={() => { setProof(''); session.set('proof', ''); }}
          onLogin={(code, data, hash) => {
            rememberTeacherRoom(code, data.name);
            enterRoom(code, data); setProof(hash); session.set('proof', hash);
          }}
          onRoomChange={(data) => setRoom((r) => ({ ...r, ...data }))}
          showToast={showToast}
          goPreview={() => setView('preview')}
        />
      )}
      {view === 'preview' && room && <Preview room={room} />}

      {toast && <div className="toast no-print">{toast}</div>}
    </div>
  );
}

/* ---------------- 시작 화면 ---------------- */
function Home({ uid, onRoomReady, onStudentReady, showToast }) {
  const [form, setForm] = useState({
    name: '우리반 신문', issue: '1', date: todaySeoul(), size: 'A3', password: '',
  });
  const [joinCode, setJoinCode] = useState(session.get('code'));
  const [joinRoom, setJoinRoom] = useState(null);
  const [joinName, setJoinName] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const createRoom = async () => {
    if (!form.name.trim() || form.password.length < 8) {
      showToast('신문 이름과 8자 이상 비밀번호를 입력해 주세요.');
      return;
    }
    setBusy(true);
    try {
      const myUid = uid || await ensureAnonymousAuth();
      // 새 방 코드는 8자리. 규칙 재게시 전에는 현재 규칙(6자리)에 막히므로,
      // 그 경우에만 6자리로 대체해 앱이 깨지지 않게 하고 안내한다.
      for (const length of [8, 6]) {
        for (let attempt = 0; attempt < 5; attempt++) {
          const code = makeRoomCode(length);
          const roomRef = doc(db, 'rooms', code);
          if ((await getDoc(roomRef)).exists()) continue;
          const data = {
            name: form.name.trim(), issue: form.issue || '1', date: form.date,
            size: form.size, students: [], status: 'open', createdAt: serverTimestamp(),
            ...(myUid ? { ownerUid: myUid } : {}),
          };
          const hash = await teacherHash(form.password, code);
          const privateRef = doc(db, 'rooms', code, 'private', 'teacher');
          let denied = false;
          try {
            // 방 문서와 비밀번호 해시를 한 배치로 써서, 한쪽만 남는 방이 생기지 않게 한다.
            const batch = writeBatch(db);
            batch.set(roomRef, data);
            batch.set(privateRef, { hash });
            await batch.commit();
          } catch (batchErr) {
            if (batchErr?.code !== 'permission-denied') throw batchErr;
            if ((await getDoc(roomRef)).exists()) continue;
            // 옛 규칙 구간: 순차 쓰기로 대체한다.
            try {
              await setDoc(roomRef, data);
            } catch (e) {
              if (e?.code === 'permission-denied') { denied = true; }
              else throw e;
            }
            if (!denied) {
              let lastErr = null;
              for (let i = 0; i < 3; i++) {
                try { await setDoc(privateRef, { hash }); lastErr = null; break; }
                catch (e) {
                  lastErr = e;
                  await new Promise((r) => setTimeout(r, 600 * (i + 1)));
                }
              }
              if (lastErr) {
                try { await deleteDoc(roomRef); } catch {}
                throw new Error(
                  `선생님 비밀번호 저장에 실패했어요. 방 코드 ${code}는 쓰지 말고 다시 만들어 주세요. (${lastErr.message})`);
              }
            }
          }
          if (denied) break; // 이 길이는 현재 규칙이 막음 → 짧은 코드로 대체
          showToast(length === 8
            ? `방을 만들었어요. 참여 코드는 ${code}예요.`
            : `방을 만들었어요. 참여 코드는 ${code}예요. (보안 규칙 게시 전이라 6자리로 만들었어요)`);
          onRoomReady(code, data, true, hash);
          return;
        }
      }
      showToast('방 코드 생성에 실패했어요. 다시 시도해 주세요.');
    } catch (e) {
      showToast(`방 만들기 실패: ${e.message}`);
    } finally { setBusy(false); }
  };

  const lookupRoom = async () => {
    const code = joinCode.trim();
    if (![6, 8].includes(code.length)) { showToast('참여 코드를 입력해 주세요. (새 방 8자리, 옛 방 6자리)'); return; }
    setBusy(true);
    try {
      const snap = await getDoc(doc(db, 'rooms', code));
      if (!snap.exists()) { showToast('그 코드의 방이 없어요.'); setJoinRoom(null); return; }
      setJoinRoom({ code, ...snap.data() });
    } catch (e) { showToast(`방 찾기 실패: ${e.message}`); }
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
        <h2>신문 방 만들기</h2>
        <label>신문 이름<input value={form.name} onChange={set('name')} /></label>
        <div className="row">
          <label>호수<input value={form.issue} onChange={set('issue')} inputMode="numeric" /></label>
          <label>날짜<input type="date" value={form.date} onChange={set('date')} /></label>
          <label>지면 크기
            <select value={form.size} onChange={set('size')}>
              <option value="A3">A3 벽신문</option>
              <option value="A4">A4</option>
            </select>
          </label>
        </div>
        <label>선생님 비밀번호 (편집 화면 잠금)
          <input type="password" value={form.password} onChange={set('password')} placeholder="8자 이상" />
        </label>
        <button className="primary" disabled={busy} onClick={createRoom}>방 만들기</button>
        <p className="hint">방을 만들면 8자리 참여 코드가 생겨요. 학생들에게 코드를 알려 주세요.</p>
      </section>

      <section className="card role-student">
        <p className="role-tag">학생 기자용</p>
        <h2>기자로 참여하기</h2>
        <label>참여 코드
          <div className="row">
            <input value={joinCode} onChange={(e) => setJoinCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="참여 코드 숫자" inputMode="numeric" className="code-input" />
            <button disabled={busy} onClick={lookupRoom}>방 찾기</button>
          </div>
        </label>
        {joinRoom && (
          <>
            <p className="hint"><strong>{joinRoom.name} 제{joinRoom.issue}호</strong> 방을 찾았어요. 내 이름을 골라 주세요.</p>
            {joinRoom.students?.length > 0 ? (
              <div className="name-grid">
                {joinRoom.students.map((n) => (
                  <button key={n} className={joinName === n ? 'chip on' : 'chip'} onClick={() => setJoinName(n)}>{n}</button>
                ))}
              </div>
            ) : (
              <label>이름 (선생님이 명단을 아직 안 넣었어요)
                <input value={joinName} onChange={(e) => setJoinName(e.target.value)} placeholder="내 이름" />
              </label>
            )}
            <button className="primary" disabled={!joinName.trim()}
              onClick={() => onStudentReady(joinRoom.code, joinRoom, joinName.trim())}>
              기자로 입장하기
            </button>
          </>
        )}
      </section>
    </main>
    </>
  );
}

/* ---------------- 학생 기사 작성 ---------------- */
function WriteArticle({ room, studentName, showToast, onSubmitted, onRoomChange }) {
  const [type, setType] = useState(ARTICLE_TYPES[0]);
  const [six, setSix] = useState({});
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [body, setBody] = useState('');
  const [photo, setPhoto] = useState('');
  const [photoCaption, setPhotoCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [issueNotice, setIssueNotice] = useState('');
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
  const chars = body.replace(/\s/g, '').length;
  const gauge = Math.min(100, (chars / 400) * 100);

  const assembleDraft = () => {
    const parts = [six.when, six.where, six.who, six.what, six.how, six.why]
      .map((s) => (s || '').trim()).filter(Boolean);
    if (parts.length === 0) { showToast('육하원칙 카드를 먼저 채워 주세요.'); return; }
    let draft = parts.join(' ');
    if (!/[.!?]$/.test(draft)) draft += '.';
    setBody((b) => (b.trim() ? `${b.trim()}\n\n${draft}` : draft));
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
      showToast('표제와 본문 50자 이상을 써 주세요.');
      return;
    }
    setBusy(true);
    try {
      await ensureAnonymousAuth();
      // 제출 직전에 방을 다시 읽어, 발행으로 호수가 바뀌었으면 새 호수로 제출한다.
      const snap = await getDoc(doc(db, 'rooms', room.code));
      if (!snap.exists()) throw new Error('방을 찾을 수 없어요. 선생님께 참여 코드를 다시 확인해 주세요.');
      const fresh = snap.data();
      const freshIssue = String(fresh.issue ?? room.issue);
      if (freshIssue !== String(room.issue)) {
        onRoomChange?.(fresh);
        seenIssueRef.current = freshIssue;
        setIssueNotice(`선생님이 새 호를 시작했어요. 이 기사는 제${freshIssue}호로 제출돼요.`);
      }
      await addDoc(collection(db, 'rooms', room.code, 'articles'), {
        type, title: title.trim(), subtitle: subtitle.trim(), body: body.trim(),
        photo, photoCaption: photoCaption.trim(), author: studentName || '이름 없음',
        status: 'pending', issue: freshIssue, order: Date.now(), createdAt: serverTimestamp(),
      });
      setTitle(''); setSubtitle(''); setBody(''); setPhoto(''); setPhotoCaption(''); setSix({});
      onSubmitted();
    } catch (e) { showToast(`제출 실패: ${e.message}`); }
    finally { setBusy(false); }
  };

  return (
    <main className="write-layout">
      <div className="write-head">
        <h2>{studentName} 기자의 기사 쓰기</h2>
        {issueNotice && <p className="hint"><strong>{issueNotice}</strong></p>}
        <ol className="steps">
          <li>종류 고르기</li>
          <li>육하원칙</li>
          <li>제목과 본문</li>
          <li>사진</li>
          <li>제출</li>
        </ol>
      </div>
      <section className="card step-card">
        <h3><span className="step-num">1</span> 기사 종류 고르기</h3>
        <div className="row wrap type-row">
          {ARTICLE_TYPES.map((t) => (
            <button key={t} className={type === t ? 'chip on' : 'chip'} onClick={() => setType(t)}>{t}</button>
          ))}
        </div>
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
      </section>

      <section className="card step-card">
        <h3><span className="step-num">3</span> 제목과 본문 쓰기</h3>
        <label>표제 (제목)<input value={title} onChange={(e) => setTitle(e.target.value)}
          placeholder="눈에 띄는 제목을 써 보세요" maxLength={60} /></label>
        <label>부제<input value={subtitle} onChange={(e) => setSubtitle(e.target.value)}
          placeholder="제목을 설명하는 한 줄" maxLength={80} /></label>
        <div className="row wrap">
          <span className="hint">문장 시작 도우미:</span>
          {SENTENCE_STARTERS.map((s) => (
            <button key={s} className="chip small" onClick={() => insertStarter(s)}>{s.trim()}…</button>
          ))}
        </div>
        <label>본문
          <textarea ref={bodyRef} rows={10} className="body-input" value={body} onChange={(e) => setBody(e.target.value)}
            placeholder="기사 본문을 써 보세요. 목표는 200~400자예요." />
        </label>
        <div className="gauge"><div style={{ width: `${gauge}%` }} /></div>
        <p className="hint">{chars}자 {chars < 200 ? '· 조금 더 써 보세요' : chars <= 400 ? '· 딱 좋아요!' : '· 길어요. 줄여도 좋아요'}</p>
        <h3><span className="step-num">4</span> 사진 넣기 <span className="step-optional">안 넣어도 돼요</span></h3>
        <label>사진 올리기
          <input type="file" accept="image/*" onChange={onPhoto} />
        </label>
        {photo && (
          <>
            <img className="photo-preview" src={photo} alt="기사 사진 미리보기" />
            <label>사진 설명<input value={photoCaption} onChange={(e) => setPhotoCaption(e.target.value)}
              placeholder="사진 속 장면을 한 줄로" maxLength={60} /></label>
            <button onClick={() => { setPhoto(''); setPhotoCaption(''); }}>사진 빼기</button>
          </>
        )}
        <button className="primary big submit-btn" disabled={busy} onClick={submit}>5단계 · 기사 제출하기</button>
      </section>
    </main>
  );
}

/* ---------------- 선생님 편집 ---------------- */
function Teacher({ room, proof, uid, onLogin, onLogout, onRoomChange, showToast, goPreview }) {
  const [code, setCode] = useState(room?.code || session.get('code'));
  const [remembered, setRemembered] = useState(loadTeacherRooms);
  const [selectedCode, setSelectedCode] = useState(
    () => room?.code || loadTeacherRooms()[0]?.code || '');
  const [manualEntry, setManualEntry] = useState(
    () => !(room?.code || loadTeacherRooms().length));
  const [password, setPassword] = useState('');
  const [articles, setArticles] = useState([]);
  const [studentsText, setStudentsText] = useState('');
  const [geminiKey, setGeminiKeyState] = useState(getGeminiKey());
  const [polish, setPolish] = useState(null); // {id, before, after}
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [newStudent, setNewStudent] = useState('');
  const [editingStudent, setEditingStudent] = useState(null); // {idx, value}
  const [archive, setArchive] = useState(null); // null | 'all' | 호수 문자열
  const [archiveSize, setArchiveSize] = useState(null);
  const [includeCurrent, setIncludeCurrent] = useState(true);
  const [editIssue, setEditIssue] = useState(null); // null=현재 호, 문자열=지난호 편집 중
  const [archiveArticles, setArchiveArticles] = useState({}); // 호수 -> 승인 기사 배열
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveCounts, setArchiveCounts] = useState({}); // 호수 -> 승인 기사 수
  const loggedIn = Boolean(room && proof);

  const currentIssue = room ? String(room.issue) : null;
  const isPastEdit = editIssue !== null && editIssue !== currentIssue;
  const visibleIssue = isPastEdit ? editIssue : currentIssue;
  const publishedIssues = [...(room?.publishedIssues || [])]
    .sort((x, y) => Number(x.issue) - Number(y.issue));
  const publishedEmpty = publishedIssues.length === 0;
  const publishedKey = publishedIssues.map((r) => r.issue).join(',');

  useEffect(() => {
    if (!loggedIn) return;
    setStudentsText((room.students || []).join('\n'));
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

  // 지난 신문 보기/PDF는 열 때 필요한 호수의 승인 기사만 읽는다.
  useEffect(() => {
    if (!loggedIn || !archive) return;
    let alive = true;
    setArchiveLoading(true);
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
    })).then((entries) => {
      if (alive) { setArchiveArticles(Object.fromEntries(entries)); setArchiveLoading(false); }
    }).catch((e) => {
      if (alive) { setArchiveLoading(false); showToast(`지난 신문 불러오기 실패: ${e.message}`); }
    });
    return () => { alive = false; };
  }, [loggedIn, archive, includeCurrent, room?.code, currentIssue, publishedEmpty, publishedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 기억한 방 목록. 지금 들어와 있는 방이 목록에 없으면 후보에 얹는다.
  const candidates = room && !remembered.some((r) => r.code === room.code)
    ? [{ code: room.code, name: room.name }, ...remembered]
    : remembered;
  const selectedRoom = candidates.find((r) => r.code === selectedCode) || candidates[0];
  const forgetRoom = (codeToForget) => {
    forgetTeacherRoom(codeToForget);
    const rest = loadTeacherRooms();
    setRemembered(rest);
    const next = candidates.filter((r) => r.code !== codeToForget);
    if (next.length) setSelectedCode(next[0].code);
    else setManualEntry(true);
    showToast('이 브라우저에서 방 기억을 지웠어요.');
  };

  const login = async () => {
    const c = manualEntry ? code.trim() : (selectedRoom?.code || '');
    if (![6, 8].includes(c.length)) {
      showToast('방 코드를 입력해 주세요. (새 방 8자리, 옛 방 6자리)');
      return;
    }
    setBusy(true);
    try {
      const snap = await getDoc(doc(db, 'rooms', c));
      if (!snap.exists()) { showToast('그 코드의 방이 없어요.'); return; }
      const data = snap.data();
      const myUid = uid || await ensureAnonymousAuth();
      // 이 기기의 uid가 이미 방 주인(ownerUid)이면 비밀번호 없이 들어간다.
      // 비밀번호를 입력했으면 옛 규칙 구간 폴백용 증명 해시도 함께 챙긴다.
      if (myUid && data.ownerUid === myUid) {
        const hash = password ? await teacherHash(password, c) : '';
        onLogin(c, data, hash);
        showToast('선생님 편집 화면에 들어왔어요.');
        return;
      }
      if (!password) {
        showToast('새 기기에서는 선생님 비밀번호를 입력해 주세요.');
        return;
      }
      const hash = await teacherHash(password, c);
      if (myUid) {
        try {
          // claim: 증명은 읽기 차단된 private/claim에만 쓰고, 방 문서에는
          // ownerUid만 바꾼다. 구독 중인 학생 화면에 증명이 전달되지 않는다.
          const batch = writeBatch(db);
          batch.set(doc(db, 'rooms', c, 'private', 'claim'), { uid: myUid, proof: hash });
          batch.update(doc(db, 'rooms', c), { ownerUid: myUid });
          await batch.commit();
          onLogin(c, { ...data, ownerUid: myUid }, hash);
          showToast('선생님 편집 화면에 들어왔어요. 이 기기가 방 주인으로 등록됐어요.');
          return;
        } catch (e) {
          if (e?.code !== 'permission-denied') throw e;
          // 규칙 재게시 전이거나 비밀번호가 틀린 경우. 아래 옛 방식으로 확인한다.
        }
      }
      // 옛 방식 검증: 증명을 실은 쓰기가 규칙을 통과하는지로 확인한다.
      await teacherUpdate(doc(db, 'rooms', c), { teacherCheckAt: Date.now() }, hash);
      onLogin(c, data, hash);
      showToast('선생님 편집 화면에 들어왔어요.');
    } catch (e) {
      if (e?.code === 'permission-denied') showToast('비밀번호가 맞지 않아요.');
      else if (e?.code === 'unavailable' || e?.code === 'deadline-exceeded') {
        showToast('연결이 불안정해요. 인터넷 연결을 확인하고 다시 시도해 주세요.');
      } else showToast(`로그인 실패: ${e.message || e}`);
    } finally { setBusy(false); }
  };

  if (!loggedIn) {
    const passwordField = (label) => (
      <label>{label}<input type="password" value={password} autoFocus
        onChange={(e) => setPassword(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && login()} /></label>
    );
    return (
      <main className="card narrow teacher-login">
        <p className="role-tag">선생님용</p>
        <h2>편집실 열기</h2>
        {!manualEntry && selectedRoom ? (
          <>
            {candidates.length > 1 ? (
              <ul className="remembered-rooms">
                {candidates.map((r) => (
                  <li key={r.code} className={r.code === selectedRoom.code ? 'on' : ''}>
                    <button type="button" className="remembered-pick"
                      onClick={() => setSelectedCode(r.code)}>
                      <strong>{r.name}</strong>
                      <span>방 코드 {r.code}</span>
                    </button>
                    {remembered.some((x) => x.code === r.code) && (
                      <button type="button" className="remembered-forget"
                        onClick={() => forgetRoom(r.code)}>기억 지우기</button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="remembered-single">
                <strong>{selectedRoom.name}</strong>
                <span>방 코드 {selectedRoom.code}</span>
              </p>
            )}
            {passwordField(`${selectedRoom.name} 선생님 비밀번호`)}
            <button className="primary" disabled={busy} onClick={login}>편집 화면 열기</button>
            <p className="hint login-hint">이 기기에서 만든 방은 비밀번호 없이, 새 기기에서는 비밀번호를 입력해 들어와요.</p>
            <div className="login-alt">
              <button type="button" onClick={() => setManualEntry(true)}>다른 방 코드로 입장</button>
              {candidates.length === 1
                && remembered.some((x) => x.code === selectedRoom.code) && (
                <button type="button" onClick={() => forgetRoom(selectedRoom.code)}>기억 지우기</button>
              )}
            </div>
          </>
        ) : (
          <>
            <label>방 코드<input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
              inputMode="numeric" className="code-input" /></label>
            {passwordField('비밀번호')}
            <button className="primary" disabled={busy} onClick={login}>편집 화면 열기</button>
            <p className="hint login-hint">새 기기에서는 코드와 비밀번호를 한 번 입력하면 이 기기가 방 주인으로 등록돼요.</p>
            {candidates.length > 0 && (
              <div className="login-alt">
                <button type="button" onClick={() => setManualEntry(false)}>기억한 방으로 돌아가기</button>
              </div>
            )}
          </>
        )}
      </main>
    );
  }

  const roomRef = doc(db, 'rooms', room.code);
  const artRef = (id) => doc(db, 'rooms', room.code, 'articles', id);
  const isOwner = Boolean(uid && room.ownerUid === uid);
  // 주인 uid면 증명 없이 쓴다(새 규칙). 규칙 게시 전 구간에서는 옛 규칙이
  // 증명을 요구하므로, 거부되면 증명 방식으로 한 번 더 시도한다.
  const writeDoc = async (ref, data) => {
    if (isOwner) {
      try { await updateDoc(ref, data); return; }
      catch (e) { if (e?.code !== 'permission-denied' || !proof) throw e; }
    }
    await teacherUpdate(ref, data, proof);
  };
  const visibleArticles = articles.filter((a) => issueOf(a, room) === visibleIssue);
  const currentArticles = isPastEdit ? [] : visibleArticles;
  const counts = {
    pending: visibleArticles.filter((a) => a.status === 'pending').length,
    approved: visibleArticles.filter((a) => a.status === 'approved').length,
    rejected: visibleArticles.filter((a) => a.status === 'rejected').length,
  };
  const openIssueEdit = (issue) => {
    setEditing(null); setPolish(null); setArchive(null);
    setEditIssue(String(issue) === currentIssue ? null : String(issue));
  };
  const approvedCountOf = (issue) => archiveCounts[String(issue)] ?? '…';

  const setStatus = async (a, status) => {
    try { await writeDoc(artRef(a.id), { status }, proof); }
    catch (e) { showToast(`변경 실패: ${e.message}`); }
  };

  // 순서 변경은 같은 상태 기사끼리 자리를 바꾼다. 전체 목록에서 이웃과 바꾸면
  // 승인 기사 사이에 검토 중 기사가 끼어 있을 때 지면 순서가 안 바뀐 것처럼 보인다.
  const sameStatus = (a) => visibleArticles.filter((x) => x.status === a.status);
  const canMove = (a, dir) => {
    const same = sameStatus(a);
    return Boolean(same[same.findIndex((x) => x.id === a.id) + dir]);
  };
  const move = async (a, dir) => {
    const same = sameStatus(a);
    const other = same[same.findIndex((x) => x.id === a.id) + dir];
    if (!other) return;
    try {
      if ((a.order ?? 0) === (other.order ?? 0)) {
        await writeDoc(artRef(a.id), { order: (other.order ?? 0) + dir * 0.001 }, proof);
      } else {
        await writeDoc(artRef(a.id), { order: other.order }, proof);
        await writeDoc(artRef(other.id), { order: a.order }, proof);
      }
    } catch (e) { showToast(`순서 변경 실패: ${e.message}`); }
  };

  const remove = async (a) => {
    if (!confirm(`'${a.title}' 기사를 지울까요?`)) return;
    try {
      if (isOwner) {
        try { await deleteDoc(artRef(a.id)); return; }
        catch (e) { if (e?.code !== 'permission-denied' || !proof) throw e; }
      }
      // 옛 규칙 구간: 삭제 규칙이 문서에 실린 증명을 보므로 먼저 심고 지운다.
      await updateDoc(artRef(a.id), { teacherProof: proof });
      await deleteDoc(artRef(a.id));
    } catch (e) { showToast(`삭제 실패: ${e.message}`); }
  };

  const saveStudentsList = async (students, msg) => {
    try {
      await writeDoc(roomRef, { students }, proof);
      onRoomChange({ students });
      setStudentsText(students.join('\n'));
      showToast(msg);
      return true;
    } catch (e) { showToast(`명단 저장 실패: ${e.message}`); return false; }
  };

  const saveStudents = async () => {
    const students = [...new Set(
      studentsText.split(/[\n,]/).map((s) => s.trim()).filter(Boolean))];
    await saveStudentsList(students, `학생 명단 ${students.length}명을 저장했어요.`);
  };

  const addStudent = async () => {
    const name = newStudent.trim();
    if (!name) { showToast('추가할 학생 이름을 입력해 주세요.'); return; }
    const students = room.students || [];
    if (students.includes(name)) { showToast(`'${name}'은(는) 이미 명단에 있어요.`); return; }
    if (await saveStudentsList([...students, name], `'${name}' 학생을 명단에 추가했어요.`)) {
      setNewStudent('');
    }
  };

  const renameStudent = async () => {
    const name = editingStudent.value.trim();
    const students = room.students || [];
    if (!name) { showToast('이름을 입력해 주세요.'); return; }
    if (students.some((n, i) => n === name && i !== editingStudent.idx)) {
      showToast(`'${name}'은(는) 이미 명단에 있어요.`); return;
    }
    const next = students.map((n, i) => (i === editingStudent.idx ? name : n));
    if (await saveStudentsList(next, `이름을 '${name}'(으)로 바꿨어요.`)) {
      setEditingStudent(null);
    }
  };

  const deleteStudent = async (idx) => {
    const students = room.students || [];
    if (!confirm(`'${students[idx]}' 학생을 명단에서 지울까요?`)) return;
    await saveStudentsList(
      students.filter((_, i) => i !== idx),
      `'${students[idx]}' 학생을 명단에서 지웠어요.`);
  };

  // 현재 호를 발행 기록으로 남기고 다음 호를 시작한다. 코드·명단은 그대로.
  const publishNext = async () => {
    const nextIssue = String(Number(currentIssue) + 1);
    const currentPending = currentArticles.filter((a) => a.status === 'pending').length;
    const warn = currentPending > 0
      ? `\n검토 중 기사 ${currentPending}건은 제${currentIssue}호에 남고 다음 호 지면에는 나오지 않아요.`
      : '';
    if (!confirm(`제${currentIssue}호를 발행하고 제${nextIssue}호를 시작할까요?${warn}`)) return;
    setBusy(true);
    try {
      // issue 필드 없는 옛 기사를 현재 호로 귀속
      for (const a of articles.filter((x) => x.issue == null)) {
        await writeDoc(artRef(a.id), { issue: currentIssue }, proof);
      }
      const record = { issue: currentIssue, date: room.date };
      const nextPublished = [
        ...publishedIssues.filter((r) => String(r.issue) !== currentIssue), record,
      ];
      const data = {
        publishedIssues: nextPublished, issue: nextIssue, date: todaySeoul(),
      };
      await writeDoc(roomRef, data, proof);
      onRoomChange(data);
      showToast(`제${currentIssue}호를 발행했어요. 이제 제${nextIssue}호 기사를 받아요.`);
    } catch (e) { showToast(`발행 실패: ${e.message}`); }
    finally { setBusy(false); }
  };

  const runPolish = async (a) => {
    if (!geminiKey) { showToast('아래에 Gemini API 키를 먼저 넣어 주세요.'); return; }
    setBusy(true);
    try {
      const after = await polishWithGemini(geminiKey, a);
      setPolish({ id: a.id, before: a, after });
    } catch (e) { showToast(e.message); }
    finally { setBusy(false); }
  };

  const applyPolish = async () => {
    try {
      await writeDoc(artRef(polish.id), polish.after, proof);
      setPolish(null);
      showToast('AI 다듬기를 적용했어요.');
    } catch (e) { showToast(`적용 실패: ${e.message}`); }
  };

  const saveEdit = async () => {
    try {
      await writeDoc(artRef(editing.id), {
        title: editing.title, subtitle: editing.subtitle, body: editing.body,
        photoCaption: editing.photoCaption || '',
      }, proof);
      setEditing(null);
      showToast('수정했어요.');
    } catch (e) { showToast(`수정 실패: ${e.message}`); }
  };

  // 지난 신문 보기 (선생님 로그인 후에만)
  if (archive) {
    const size = archiveSize || room.size || 'A3';
    const sheets = archive === 'all'
      ? [
          ...publishedIssues.map((r) => ({ issue: String(r.issue), date: r.date })),
          ...(includeCurrent ? [{ issue: currentIssue, date: room.date }] : []),
        ]
      : [publishedIssues.find((r) => String(r.issue) === archive)
          || { issue: archive, date: room.date }];
    return (
      <main>
        <div className="row no-print preview-tools archive-tools">
          <button onClick={() => setArchive(null)}>편집 화면으로 돌아가기</button>
          {archive !== 'all' && (
            <button onClick={() => openIssueEdit(archive)}>제{archive}호 편집하기</button>
          )}
          <label>지면 크기
            <select value={size} onChange={(e) => setArchiveSize(e.target.value)}>
              <option value="A3">A3 벽신문</option>
              <option value="A4">A4</option>
            </select>
          </label>
          <button className="primary" onClick={() => window.print()}>
            {archive === 'all' ? '모든 신문 인쇄 · PDF 저장' : `제${archive}호 인쇄 · PDF 저장`}
          </button>
          <span className="hint">
            {archive === 'all'
              ? `제${sheets[0]?.issue}호부터 ${sheets.length}개 호를 순서대로, 호마다 새 쪽으로 인쇄해요. 인쇄 창에서 'PDF로 저장'을 고르세요.`
              : `인쇄 창에서 용지 크기를 ${size}로 맞추고 'PDF로 저장'을 고르면 돼요.`}
          </span>
        </div>
        <style>{`@media print { @page { size: ${size} portrait; margin: 10mm; } }`}</style>
        {archiveLoading && <p className="hint no-print">신문을 불러오는 중이에요…</p>}
        <div className="archive-sheets">
          {sheets.map((sh) => (
            <Sheet key={sh.issue} room={room} issue={sh.issue} date={sh.date} size={size}
              articles={archiveArticles[sh.issue] || []} />
          ))}
        </div>
      </main>
    );
  }

  return (
    <main className="teacher-layout">
      <section className="card review-card">
        {isPastEdit && (
          <div className="past-edit-banner" role="status">
            <strong>제{visibleIssue}호 편집 중 (지난호)</strong>
            <span>발행된 신문을 고치고 있어요. 학생 제출은 제{currentIssue}호로 계속 받아요.</span>
            <button onClick={() => openIssueEdit(currentIssue)}>제{currentIssue}호로 돌아가기</button>
          </div>
        )}
        <div className="review-head">
          <h2>{isPastEdit ? `제${visibleIssue}호 기사 편집` : `제${currentIssue}호 제출 기사 검토`}</h2>
          <div className="count-chips">
            <span className="count-chip pending">검토 중 <strong>{counts.pending}</strong></span>
            <span className="count-chip approved">승인 <strong>{counts.approved}</strong></span>
            <span className="count-chip rejected">반려 <strong>{counts.rejected}</strong></span>
          </div>
        </div>
        {visibleArticles.length === 0 && <p className="hint">{isPastEdit ? `제${visibleIssue}호에 기사가 없어요.` : <>제{currentIssue}호에 아직 제출된 기사가 없어요. 참여 코드 <strong>{room.code}</strong>를 학생들에게 알려 주세요.</>}</p>}
        {visibleArticles.map((a) => (
          <article key={a.id} className={`article-row ${a.status}`}>
            <div className="article-head">
              <span className={`badge ${a.status}`}>
                {a.status === 'pending' ? '검토 중' : a.status === 'approved' ? '승인' : '반려'}
              </span>
              <strong>{a.title}</strong>
              <span className="hint">{a.type} · {a.author} 기자</span>
            </div>
            {a.subtitle && <p className="subtitle">{a.subtitle}</p>}
            <p className="body-preview">{a.body}</p>
            {a.photo && <img className="photo-thumb" src={a.photo} alt={a.photoCaption || '기사 사진'} />}
            <div className="row wrap article-actions">
              {a.status !== 'approved' && <button className="approve-btn" onClick={() => setStatus(a, 'approved')}>승인 도장 찍기</button>}
              {a.status !== 'rejected' && <button className="reject-btn" onClick={() => setStatus(a, 'rejected')}>반려</button>}
              <button onClick={() => setEditing({ ...a })}>수정</button>
              <button disabled={busy} onClick={() => runPolish(a)}>AI 다듬기</button>
              <button disabled={!canMove(a, -1)} onClick={() => move(a, -1)} aria-label="위로">↑</button>
              <button disabled={!canMove(a, 1)} onClick={() => move(a, 1)} aria-label="아래로">↓</button>
              <button className="danger" onClick={() => remove(a)}>삭제</button>
            </div>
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
                <label>표제<input value={editing.title}
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })} /></label>
                <label>부제<input value={editing.subtitle || ''}
                  onChange={(e) => setEditing({ ...editing, subtitle: e.target.value })} /></label>
                <label>본문<textarea rows={6} value={editing.body}
                  onChange={(e) => setEditing({ ...editing, body: e.target.value })} /></label>
                <div className="row">
                  <button className="primary" onClick={saveEdit}>저장</button>
                  <button onClick={() => setEditing(null)}>취소</button>
                </div>
              </div>
            )}
          </article>
        ))}
        {isPastEdit
          ? <button className="primary big" onClick={() => setArchive(visibleIssue)}>제{visibleIssue}호 지면 보기 · 인쇄</button>
          : <button className="primary big" onClick={goPreview}>지면 미리보기 · 인쇄</button>}
      </section>

      <aside className="teacher-side">
        <section className="card side-card">
          <h3>학생 명단 {(room.students || []).length}명</h3>
          <div className="row roster-add">
            <input value={newStudent} placeholder="추가할 학생 이름"
              onChange={(e) => setNewStudent(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addStudent()} />
            <button className="primary" onClick={addStudent}>추가</button>
          </div>
          {(room.students || []).length === 0
            ? <p className="hint">아직 명단이 없어요. 이름을 추가하면 학생 입장 화면에서 고를 수 있어요.</p>
            : (
              <ul className="roster-list">
                {(room.students || []).map((n, i) => (
                  <li key={`${n}-${i}`}>
                    {editingStudent?.idx === i ? (
                      <>
                        <input value={editingStudent.value} autoFocus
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
        </section>
        <section className="card side-card archive-card">
          <h3>발행과 지난 신문</h3>
          <p className="hint">지금은 제{currentIssue}호를 만드는 중이에요. 발행하면 참여 코드와 명단은 그대로 두고 다음 호가 시작돼요.</p>
          <button className="primary publish-btn" disabled={busy || isPastEdit} onClick={publishNext}>
            제{currentIssue}호 발행하고 다음 호 시작
          </button>
          {isPastEdit && <p className="hint">지난호 편집 중에는 발행할 수 없어요. 제{currentIssue}호로 돌아간 뒤 발행해 주세요.</p>}
          {publishedIssues.length === 0
            ? <p className="hint">아직 발행한 신문이 없어요. 첫 호를 발행하면 여기에 지난 신문이 쌓여요.</p>
            : (
              <ul className="archive-list">
                {publishedIssues.map((r) => (
                  <li key={r.issue}>
                    <button onClick={() => setArchive(String(r.issue))}>
                      제{r.issue}호 보기
                    </button>
                    <button className={isPastEdit && visibleIssue === String(r.issue) ? 'primary' : ''}
                      onClick={() => openIssueEdit(r.issue)}>
                      {isPastEdit && visibleIssue === String(r.issue) ? '편집 중' : '편집'}
                    </button>
                    <span className="hint">{r.date} · 기사 {approvedCountOf(r.issue)}건</span>
                  </li>
                ))}
              </ul>
            )}
          <label className="check-row">
            <input type="checkbox" checked={includeCurrent}
              onChange={(e) => setIncludeCurrent(e.target.checked)} />
            만드는 중인 제{currentIssue}호도 포함
          </label>
          <button className="big archive-all-btn" onClick={() => setArchive('all')}>
            모든 신문 PDF로 보내기
          </button>
          <p className="hint">발행한 모든 호{includeCurrent ? '와 만드는 중인 호' : ''}를 순서대로 한 파일로 저장해요.</p>
        </section>
        <section className="card side-card">
          <h3>AI 다듬기 설정</h3>
          <label>Gemini API 키
            <input type="password" value={geminiKey} placeholder="AIza…"
              onChange={(e) => { setGeminiKeyState(e.target.value); setGeminiKey(e.target.value.trim()); }} />
          </label>
          <p className="hint">키는 이 브라우저에만 저장돼요. 코드나 서버에 올라가지 않아요.</p>
        </section>
        <section className="card side-card room-info">
          <h3>방 정보</h3>
          <p>{room.name} 제{room.issue}호 · {room.date} · {room.size}</p>
          <p>참여 코드 <strong className="big-code">{room.code}</strong></p>
          <button onClick={onLogout}>선생님 다시 로그인</button>
        </section>
      </aside>
    </main>
  );
}


/* ---------------- 지면 미리보기 · 인쇄 ---------------- */
function Preview({ room }) {
  const [articles, setArticles] = useState([]);
  const [size, setSize] = useState(room.size || 'A3');

  useEffect(() => {
    // 현재 호의 승인 기사만 읽는다. 발행 기록이 아직 없으면 issue 없는 옛 기사도
    // 현재 호이므로 승인 기사 전체를 읽는다(전부 현재 호 기사다).
    const col = collection(db, 'rooms', room.code, 'articles');
    const q = !(room.publishedIssues?.length)
      ? query(col, where('status', '==', 'approved'))
      : query(col, where('issue', '==', String(room.issue)),
          where('status', '==', 'approved'));
    return onSnapshot(q, (snap) =>
      setArticles(snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byOrder)));
  }, [room.code, room.issue, room.publishedIssues?.length]);

  return (
    <main>
      <div className="row no-print preview-tools">
        <label>지면 크기
          <select value={size} onChange={(e) => setSize(e.target.value)}>
            <option value="A3">A3 벽신문</option>
            <option value="A4">A4</option>
          </select>
        </label>
        <button className="primary" onClick={() => window.print()}>인쇄 · PDF 저장</button>
        <span className="hint">인쇄 창에서 용지 크기를 {size}로 맞추고 'PDF로 저장'을 고르면 돼요.</span>
      </div>
      <style>{`@media print { @page { size: ${size} portrait; margin: 10mm; } }`}</style>
      <Sheet room={room} issue={String(room.issue)} date={room.date} size={size}
        articles={articles} showCode />
    </main>
  );
}

/* 신문 한 호 지면. 현재 호 미리보기와 지난 신문 보기가 함께 쓴다.
   기사가 한 면을 넘으면 자동으로 2면, 3면으로 나뉜다. */
function Sheet({ room, issue, date, size, articles, showCode = false }) {
  const pages = useMemo(() => paginateArticles(articles, size), [articles, size]);
  const totalPages = pages.length;

  const renderArticle = (a, kind) => (
    <article key={a.id} className={kind === 'lead' ? 'lead-article' : 'general-article'}>
      <span className="kicker">{a.type}</span>
      {kind === 'lead' ? <h2>{a.title}</h2> : <h3>{a.title}</h3>}
      {a.subtitle && <p className={kind === 'lead' ? 'lead-subtitle' : 'subtitle'}>{a.subtitle}</p>}
      <p className="byline">{a.author} 기자</p>
      {a.photo && (
        <figure>
          <img src={a.photo} alt={a.photoCaption || a.title} />
          {a.photoCaption && <figcaption>{a.photoCaption}</figcaption>}
        </figure>
      )}
      {a.body.split(/\n+/).map((para, i) => <p key={i} className="body-text">{para}</p>)}
    </article>
  );

  return (
    <div className="issue-sheets">
      {pages.map((page, pageIdx) => (
        <div key={pageIdx} className={`sheet ${size.toLowerCase()}`}>
          {pageIdx === 0 ? (
            <header className="masthead">
              <div className="masthead-meta">
                <span>제{issue}호</span><span>{date}</span>
                {showCode && <span>참여 코드 {room.code}</span>}
                <span>1면{totalPages > 1 ? ` / 전체 ${totalPages}면` : ''}</span>
              </div>
              <h1>{room.name}</h1>
              <div className="masthead-rule" />
            </header>
          ) : (
            <header className="page-header">
              <strong>{room.name}</strong>
              <span>제{issue}호 {pageIdx + 1}면</span>
              <span>{date}</span>
            </header>
          )}

          {articles.length === 0 && (
            <p className="empty-sheet">이 호에는 승인된 기사가 없어요.</p>
          )}
          {page.lead && renderArticle(page.lead, 'lead')}
          {page.general.length > 0 && (
            <div className="columns">
              {page.general.map((a) => renderArticle(a, 'general'))}
            </div>
          )}
          {page.shorts.length > 0 && (
            <section className="shorts-strip">
              <h3>짧은 소식</h3>
              <div className="shorts-grid">
                {page.shorts.map((a) => (
                  <article key={a.id}>
                    <strong>{a.title}</strong>
                    <p>{a.body}</p>
                    <span className="byline">{a.author} 기자</span>
                  </article>
                ))}
              </div>
            </section>
          )}

          <footer className="sheet-footer">
            {room.name} 제{issue}호 · {date} 발행 · {pageIdx + 1}면
            {totalPages > 1 ? ` / 전체 ${totalPages}면` : ''}
          </footer>
        </div>
      ))}
    </div>
  );
}
