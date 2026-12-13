# 우리반 신문 만들기 (학급신문 웹앱)

선생님이 신문 방을 만들고, 학생이 참여 코드로 들어와 기사를 쓰면,
선생님 승인 후 지면이 자동 편집되어 A3 벽신문·A4로 인쇄할 수 있는 웹앱입니다.

- 설계안: `~/workspace/your_files/class-newspaper/class-newspaper-design-2026-12-13.md`
- 스택: React + Vite, Firebase Firestore (학급신문 전용 프로젝트)
- 배포: GitHub Pages

## 기능 (1차)

1. **시작** — 선생님 방 만들기(신문 이름·호수·날짜·A3/A4·8자 이상 비밀번호 → 6자리 참여 코드), 학생 코드+이름 입장
2. **학생 명단** — 선생님이 편집 화면에서 개별 추가·수정·삭제와 한 번에 붙여넣기, 입장 화면 이름 선택에 반영
3. **기사 작성** — 종류 선택, 육하원칙 카드로 본문 초안 조립, 표제·부제, 문장 시작 도우미, 글자수 게이지, 사진 업로드(브라우저에서 긴 변 1200px JPEG 압축 후 저장), 사진 설명
4. **선생님 편집** — 방을 만들거나 한 번 로그인하면 이 브라우저가 방을 기억해, 다음부터 코드 없이 비밀번호만으로 입장(여러 방 기억·기억 지우기·다른 방 코드 입장 가능), 비밀번호 확인, 승인/반려/수정/삭제, 순서 변경, AI 다듬기(Gemini, 키는 선생님 브라우저에만 저장, 원문·제안 비교 후 적용)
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
3. **규칙** 탭 → 이 저장소의 `firestore.rules` 내용 전체를 붙여넣기 → **게시** 클릭
   (게시 전에는 방 만들기·기사 제출에서 권한 오류가 납니다.)
4. 프로젝트 설정(톱니바퀴) → **내 앱** → 웹 앱(`</>`) 추가 → SDK 설정의 `firebaseConfig` 값 6개를 복사해 둡니다. 3번 Secrets 등록에 씁니다.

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

## 보안 메모 (간이 인증의 한계)

현재 규칙 기준의 실제 동작입니다. 과장 없이 적습니다.

- 방 코드는 2~9 숫자 6자리(262,144가지)이고 방 문서 조회(get)가 열려 있어,
  코드를 하나씩 넣어 보는 대입으로 방을 찾을 수 있습니다. 방 목록 조회(list) 차단은
  이를 막지 못합니다.
- 코드를 알면 학생 명단과 **모든 기사(검토 중·반려 포함)**를 읽을 수 있습니다.
  기사 읽기(get/list)가 열려 있기 때문입니다. 승인된 기사만 읽히는 구조가 아닙니다.
- 학생은 기사 제출(검토 중 상태)만 가능합니다. 다만 이름만으로 본인 확인이 되지 않아
  다른 학생 이름으로도 제출할 수 있고, 제출·방 생성에 횟수 제한도 없습니다.
- 승인·수정·삭제는 선생님 비밀번호 해시를 실은 쓰기만 규칙이 허용합니다. 해시 원본은
  읽기 차단된 문서에만 있지만, 앱이 쓰기 직후 증명 필드를 지우는 사이에 구독 중인
  클라이언트에 증명 값이 전달될 수 있습니다. 증명을 본 사람은 그 방의 모든
  쓰기·삭제가 가능합니다.
- 새 방 비밀번호는 8자 이상이어야 합니다(기존 방은 그대로 로그인 가능). 로그인 시도
  횟수 제한은 없습니다.
- 우리 학급 전용이라는 전제의 설계입니다. 근본 해결은 정식 인증(예: Firebase
  Anonymous Auth + 방 문서의 ownerUid 비교)으로의 전환이며, 이는 별도 결정 사항입니다.

## 데이터 구조

- `rooms/{참여코드}` — 신문 이름, 호수, 날짜, 지면 크기, 학생 명단, 상태, 발행 기록(publishedIssues)
- `rooms/{참여코드}/private/teacher` — 선생님 비밀번호 해시 (읽기 차단)
- `rooms/{참여코드}/articles/{id}` — 종류, 표제, 부제, 본문, 사진(base64 압축본), 사진 설명, 작성자, 상태, 호수(issue), 순서
