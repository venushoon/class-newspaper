import { initializeApp, getApps } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';
import { getAuth, onAuthStateChanged, signInAnonymously } from 'firebase/auth';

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

// 익명 로그인으로 학생·교사 모두 uid를 갖는다. 교사 쓰기는 규칙에서
// 방 문서의 ownerUid와 이 uid를 비교해 허용한다(증명을 문서에 쓰지 않음).
// 콘솔에서 익명 로그인을 아직 켜지 않았으면 실패하는데, 그때는 uid 없이
// 기존 비밀번호 증명 방식으로 동작하게 null을 돌려준다(규칙 게시 전 구간 대비).
let authPromise = null;
export function ensureAnonymousAuth() {
  if (!auth) return Promise.resolve(null);
  if (!authPromise) {
    authPromise = new Promise((resolve) => {
      const unsub = onAuthStateChanged(auth, (user) => {
        if (user) { unsub(); resolve(user.uid); }
      }, () => { unsub(); resolve(null); });
      signInAnonymously(auth).catch(() => { unsub(); resolve(null); });
    });
  }
  return authPromise;
}

export { db, auth, initError };
