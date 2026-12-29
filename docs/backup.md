# 백업과 복원

백업 파일에는 고객 이름·연락처·주소·서명·현장 사진과 로그인 계정이 들어 있다. 저장소(공개)에 넣지 않고, 다른 사람이 못 보는 곳에 둔다.

## 백업

Docker Desktop이 켜져 있어야 한다. 처음 한 번 `pnpm exec supabase link --project-ref <ref>`를 한다.

```powershell
pnpm backup C:\Users\<이름>\munora-backup
```

실행한 시각의 폴더에 `roles.sql`, `schema.sql`, `data.sql`, `consult-photos/`가 생긴다. 저장소와 같은 드라이브여야 한다.

- 주기: 실제 업무를 넣기 시작하면 하루 한 번. 자동 실행은 아직 등록하지 않았다.
- PC 한 대에만 두면 PC가 고장 날 때 함께 사라진다. 다른 저장 장치에도 복사한다.

## 복원

빈 Supabase 프로젝트(또는 빈 로컬 스택)에만 한다. 운영 중인 DB에 덮어쓰지 않는다. 구조는 저장소의 마이그레이션으로 만들고 백업에서는 데이터만 넣는다. `schema.sql`만으로 복원하면 사진 저장소의 접근 정책이 빠진다(덤프가 `storage` 쪽 정책을 담지 않는다). `roles.sql`과 `schema.sql`은 비교·참고용이다.

```sh
pnpm exec supabase link --project-ref <새 프로젝트 ref>
pnpm exec supabase db push --remote
(echo "SET session_replication_role = replica; DELETE FROM storage.buckets;"; cat data.sql) \
  | psql "<새 프로젝트의 연결 문자열>" --single-transaction -v ON_ERROR_STOP=1
pnpm exec supabase storage cp -r <백업 폴더의 consult-photos 상대 경로> ss:///consult-photos --remote --experimental
```

DB 덤프에는 사진 파일이 들어 있지 않아 따로 올려야 한다. Edge Function(`sign-quote`)과 인증 설정도 새로 해야 한다.

## 확인 기록

| 날짜 | 대상 | 확인한 것 |
|---|---|---|
| 2026-12-27 | 로컬 시험 DB | 백업 → 빈 DB에 마이그레이션 + data.sql 복원 → 계정 104, 견적 43, 서명본 23, 사진 기록 84, 저장소 정책 3개 일치. 사진 파일 84개 내려받음. 사진 파일 다시 올리기와 원격 DB 백업은 해 보지 않음 |
| 2026-12-29 | 스테이징 `munora` | 원격 백업(`pnpm backup`) 성공 → `data.sql`에 계정 1, 업체 1, 상담 5, 견적 4, 서명본 0, 감사 10, 사진 기록 1. 사진 파일 2개(원본·미리보기) 내려받음. 이 백업의 복원은 해 보지 않음 |
