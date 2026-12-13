import { initializeApp, getApps } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';
import {
  getAuth, onAuthStateChanged, signInAnonymously,
  GoogleAuthProvider, signInWithPopup, signOut,
} from 'firebase/auth';

// Firebase 초기화의 유일한 출처. 학급신문 전용 새 프로젝트를 쓴다
// (어린이 헤드라인 뉴스 프로젝트와 분리, 2026-12-13 김님 결정).
// 설정이 없으면 db=null, initError에 안내 문구가 들어간다. 앱은 안내 화면을 띄운다.
let db = null;
let auth = null;
let initError = null;

try {
  const firebaseConfig = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
    appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
  };

  if (!firebaseConfig.apiKey || !firebaseConfig.projectId) {
    throw new Error(
      'Firebase 설정이 아직 없어요. .env 파일에 VITE_FIREBASE_* 값을 넣어 주세요. (.env.example 참고)'
    );
  }

  const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
  // 새 프로젝트의 기본 데이터베이스((default))를 쓴다.
  db = getFirestore(app);
  auth = getAuth(app);
} catch (e) {
  initError = e.message;
}

// 인증 방식: 선생님은 Google 로그인(uid가 방 문서의 ownerUid),
// 학생은 익명 로그인으로 코드 입장한다. 교사 쓰기는 규칙에서
// request.auth.uid == ownerUid 일 때만 허용된다.
export function watchAuth(callback) {
  if (!auth) { callback(null); return () => {}; }
  return onAuthStateChanged(auth, (user) => {
    callback(user ? {
      uid: user.uid,
      email: user.email || '',
      displayName: user.displayName || '',
      isAnonymous: user.isAnonymous,
    } : null);
  }, () => callback(null));
}

// 학생 제출·입장용 익명 uid 확보. 이미 로그인(구글/익명) 상태면 그 uid를 쓴다.
// 콘솔에서 익명 로그인을 아직 켜지 않았으면 null을 돌려준다.
// 주의: 페이지 로드 직후에는 저장된 구글 세션 복원이 끝나기 전이라
// currentUser가 잠깐 null일 수 있다. 그때 익명 로그인을 하면 구글 세션을
// 덮어써 선생님이 로그아웃된 것처럼 보이므로, 첫 인증 상태가 확정될
// 때까지 기다린 뒤에만 익명 로그인을 한다.
let authReady = null;
function waitAuthReady() {
  if (!auth) return Promise.resolve(null);
  if (!authReady) {
    authReady = new Promise((resolve) => {
      const unsub = onAuthStateChanged(auth, (user) => { unsub(); resolve(user); },
        () => { unsub(); resolve(null); });
    });
  }
  return authReady;
}

export async function ensureAnonymousAuth() {
  if (!auth) return null;
  await waitAuthReady();
  if (auth.currentUser) return auth.currentUser.uid;
  try {
    const cred = await signInAnonymously(auth);
    return cred.user.uid;
  } catch {
    return null;
  }
}

export async function signInWithGoogle() {
  if (!auth) throw new Error('Firebase 설정이 없어요.');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function signOutTeacher() {
  if (!auth) return;
  await signOut(auth);
  // 로그아웃 후에도 학생 코드 입장이 되게 익명 세션을 다시 만든다.
  await ensureAnonymousAuth();
}

export { db, auth, initError };
