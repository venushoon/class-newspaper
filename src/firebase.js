import { initializeApp, getApps } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';

// Firebase 초기화의 유일한 출처. 학급신문 전용 새 프로젝트를 쓴다
// (어린이 헤드라인 뉴스 프로젝트와 분리, 2026-12-13 김님 결정).
// 설정이 없으면 db=null, initError에 안내 문구가 들어간다. 앱은 안내 화면을 띄운다.
let db = null;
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
} catch (e) {
  initError = e.message;
}

export { db, initError };
