# 우리반 신문 만들기 (학급신문 웹앱)

선생님이 신문 방을 만들고, 학생이 참여 코드로 들어와 기사를 쓰면,
선생님 승인 후 지면이 자동 편집되어 A3 벽신문·A4로 인쇄할 수 있는 웹앱입니다.

- 설계안: `~/workspace/your_files/class-newspaper/class-newspaper-design-2026-12-13.md`
- 스택: React + Vite, Firebase Firestore (학급신문 전용 프로젝트)
- 배포: GitHub Pages

## 기능 (1차)

1. **시작** — 선생님 방 만들기(신문 이름·호수·날짜·A3/A4·8자 이상 비밀번호 → 8자리 참여 코드, 옛 6자리 방도 입장 가능), 학생 코드+이름 입장
2. **학생 명단** — 선생님이 편집 화면에서 개별 추가·수정·삭제와 한 번에 붙여넣기, 입장 화면 이름 선택에 반영
3. **기사 작성** — 종류 선택, 육하원칙 카드로 본문 초안 조립, 표제·부제, 문장 시작 도우미, 글자수 게이지, 사진 업로드(브라우저에서 긴 변 1200px JPEG 압축 후 저장), 사진 설명
4. **선생님 편집** — 익명 로그인 uid가 방 주인(ownerUid)으로 등록되어, 이 기기에서는 비밀번호 없이 입장. 새 기기에서는 코드+비밀번호로 주인 이전(claim). 승인/반려/수정/삭제, 순서 변경, AI 다듬기(Gemini, 키는 선생님 브라우저에만 저장, 원문·제안 비교 후 적용)
5. **지면·인쇄** — 머리기사·일반·짧은 소식 자동 배치, 기사가 많으면 2면·3면으로 자동 쪽 나눔(면마다 머리말·면 번호), A3/A4 인쇄·PDF 저장
6. **발행·지난 신문 (선생님만)** — 방 하나를 계속 쓰며 "발행하고 다음 호 시작"으로 호수를 올리고, 지난 호 지면 다시 보기·지난호 기사 편집(수정/승인/삭제/AI 다듬기/순서)과 모든 신문 한 번에 PDF 저장(호마다 새 쪽)

## 로컬 실행

```bash
npm install
cp .env.example .env   # .env에 Firebase 설정값 채우기
npm run dev
```

Firebase 설정값은 Firebase 콘솔 → 프로젝트 설정 → 내 앱(웹) → SDK 설정 및 구성에서 복사합니다.
설정이 없으면 앱이 안내 화면을 띄웁니다.

## 김님이 해야 할 일 (최초 1회)

### 1. 새 Firebase 프로젝트 만들기와 규칙 게시

학급신문은 전용 Firebase 프로젝트를 씁니다. (2026-12-13 결정)

1. [Firebase 콘솔](https://console.firebase.google.com) → **프로젝트 추가** → 이름 예: `class-newspaper` (Google 애널리틱스는 꺼도 됩니다)
2. 왼쪽 메뉴 **Firestore Database** → **데이터베이스 만들기** → 위치는 서울(`asia-northeast3`) 권장, **프로덕션 모드**로 시작
3. 왼쪽 메뉴 **Authentication** → **시작하기** → **익명** 로그인 제공업체를 **활성화**합니다.
   (규칙 게시보다 먼저 해야 합니다. 익명 로그인이 꺼진 채 규칙을 게시하면
   학생 제출과 방 만들기가 모두 막힙니다.)
4. Firestore Database **규칙** 탭 → 이 저장소의 `firestore.rules` 내용 전체를 붙여넣기 → **게시** 클릭
5. 프로젝트 설정(톱니바퀴) → **내 앱** → 웹 앱(`</>`) 추가 → SDK 설정의 `firebaseConfig` 값 6개를 복사해 둡니다. 3번 Secrets 등록에 씁니다.

### 2. GitHub 저장소 만들기와 코드 올리기

1. GitHub에서 새 저장소 **`class-newspaper`** 생성 (공개)
   - 저장소 이름을 다르게 하면 `vite.config.js`의 `base`도 그 이름으로 바꿔야 합니다.
2. 이 폴더를 푸시합니다.

```bash
cd ~/workspace/repos/class-newspaper
git init -b main
git add .
git commit -m "학급신문 웹앱 1차"
git remote add origin https://github.com/venushoon/class-newspaper.git
git push -u origin main
```

### 3. GitHub Secrets 등록

저장소 **Settings → Secrets and variables → Actions → New repository secret**에서
아래 6개를 등록합니다. 값은 1번에서 만든 **새 프로젝트**의 `firebaseConfig` 값입니다.

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`

### 4. GitHub Pages 활성화

1. 푸시하면 Actions가 빌드해 `gh-pages` 브랜치를 만듭니다.
2. 저장소 **Settings → Pages → Build and deployment**에서
   Source를 **Deploy from a branch**, Branch를 **`gh-pages` / (root)** 로 설정합니다.
3. 잠시 뒤 `https://venushoon.github.io/class-newspaper/` 에서 열립니다.

### 5. AI 다듬기 키 넣기 (선택)

선생님 편집 화면 아래 **AI 다듬기 설정**에 Gemini API 키를 넣으면 됩니다.
키는 그 브라우저에만 저장되고 코드·서버에 올라가지 않습니다.

## 보안 메모 (Anonymous Auth + ownerUid)

- 학생·교사 모두 익명 로그인 uid를 갖습니다. 방 문서의 `ownerUid`가 교사 uid이고,
  교사 쓰기(승인/수정/삭제/명단/발행)는 규칙에서 `request.auth.uid == ownerUid`일
  때만 허용됩니다. 일상 쓰기에서 비밀번호 증명을 문서에 쓰지 않으므로 구독 중인
  학생 화면에 증명이 전달되지 않습니다.
- 교사 비밀번호(새 방 8자 이상)는 새 기기 복구용입니다. 코드+비밀번호가 맞으면
  `ownerUid`가 현재 기기 uid로 이전(claim)되고, 증명은 읽기 차단된
  `private/claim` 문서에만 쓰입니다. 기존 방(ownerUid 없음)도 같은 흐름으로
  처음 로그인할 때 주인이 등록됩니다.
- 미승인(검토 중·반려) 기사는 방 주인만 읽을 수 있고, 승인 기사만 공개입니다.
- 남은 한계(솔직히 적습니다):
  - 방 코드는 2~9 숫자 8자리(16,777,216가지)지만 방 문서 조회(get)가 열려 있어
    대입으로 찾을 수 있고, 코드를 알면 학생 명단과 승인 기사를 읽을 수 있습니다.
  - 학생 이름만으로 본인 확인이 되지 않아 다른 학생 이름으로도 제출할 수 있습니다.
  - 제출·방 생성·claim 시도에 횟수 제한이 없습니다. 익명 계정은 얼마든지 만들 수
    있어 스팸 제출과 비밀번호 온라인 대입이 가능합니다. 비밀번호 해시는 SHA-256
    한 번이라 약한 비밀번호는 취약합니다. 길고 추측하기 어려운 비밀번호를 쓰세요.
  - 사진은 `data:image/`로 시작하는 값만 규칙이 허용합니다(외부 이미지 주소 차단).
- 배포 순서: ① Authentication 익명 로그인 활성화 → ② 앱 코드 배포 확인 →
  ③ 규칙 게시. 앱은 규칙 게시 전 구간에서도 기존 증명 방식으로 동작하게
  만들어져 있어(8자리 방 생성이 막히면 6자리로 대체 안내), ①만 먼저 하면
  깨지는 구간 없이 전환할 수 있습니다.

## 데이터 구조

- `rooms/{참여코드}` — 신문 이름, 호수, 날짜, 지면 크기, 학생 명단, 상태, 발행 기록(publishedIssues), 주인 uid(ownerUid)
- `rooms/{참여코드}/private/teacher` — 선생님 비밀번호 해시 (읽기 차단)
- `rooms/{참여코드}/private/claim` — 새 기기 주인 이전 증명 (읽기 차단)
- `rooms/{참여코드}/articles/{id}` — 종류, 표제, 부제, 본문, 사진(base64 압축본), 사진 설명, 작성자, 상태, 호수(issue), 순서
