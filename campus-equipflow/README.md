# -
웹서비스 설계 과제

# Campus EquipFlow (학과 기자재 대여 웹서비스)

학생이 학과 기자재를 대여 신청하고 담당자가 기간 중복을 확인해 승인·거절·반납 처리하는 웹서비스입니다.

## 사용 기술
- Backend: Node.js, Express
- Database: SQLite (`better-sqlite3`)
- Auth: `bcryptjs` (비밀번호 해시), `jsonwebtoken` (서버 인증·역할 검사)
- Test: Node.js built-in test runner (`node --test`)

## 환경변수 (`.env`)
- `PORT`: 서버 포트 (기본값 `3000`)
- `DB_PATH`: SQLite DB 파일 경로 (기본값 `./data/equipflow.db`)
- `JWT_SECRET`: JWT 서명 비밀키 (저장소에 커밋 금지)

## 설치 및 실행
```bash
npm install
cp .env.example .env
npm run init-db
npm start