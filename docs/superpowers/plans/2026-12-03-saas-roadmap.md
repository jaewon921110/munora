# SaaS 재설계 구현 로드맵 (단계별 계획 목차)

**Spec:** `docs/superpowers/specs/2026-12-03-saas-redesign-design.md` (승인됨)

설계 문서가 서로 독립적인 하위 시스템 여러 개를 다루므로 **단계마다 계획을 따로 쓴다**. 각 계획은 그 자체로 시험 가능한 결과를 낸다. 앞 단계의 완료 기준을 통과한 뒤에 다음 계획을 쓴다(앞 단계에서 배운 것을 반영하기 위해).

| 계획 | 파일 | 상태 | 선행 조건 |
|---|---|---|---|
| 0 기반 | `2026-12-03-saas-p0-foundation.md` | **작성됨** | 없음 |
| 1 카탈로그·가격 엔진 | p1a 엔진 · p1b DB · p1c 설정 화면 (설계 `specs/2026-12-07-catalog-pricing-design.md`) | 설계 승인, p1a 작성 중 | 0 완료. 견적서 샘플은 사용자 결정으로 뒤로(㎡당·구간표만 샘플 뒤) |
| 2 상담→견적→서명·3D | p2a 상담·견적·현장 서명(설계 `specs/2026-12-08-p2a-consult-quote-sign-design.md`; p2a-1 엔진·문서 `2026-12-08-p2a1-quote-engine.md` → p2a-2 DB → p2a-3 서명 Edge → p2a-4 화면 = **p2a-4a 화면**(`2026-12-10-p2a4a-screens.md`) + **p2a-4b 서명·서명본·E2E**), p2b 온라인 승인 링크, 이어서 사진·3D·합성·오프라인 | p2a-1 완료(PR #5), p2a-2 완료(로컬), p2a-3 완료(로컬), p2a-4a 로컬 브라우저 확인 완료(375·768·1024 점검: 상담 목록 담당 이름, 문 이동 시 가격 강조 해제, 옵션 5개 이상 선택 시트와 Esc 포커스 복귀, 시공팀 권한 화면, 출장 지역 합계 반영, 하단 합계 띠와 되돌리기 줄 겹침 없음, 상담 삭제 후 목록 유지; 미확인 없음 — 단 고객 보기에는 출장비 금액만 나오고 지역 이름은 나오지 않음, 상담 삭제 경쟁 타이밍은 직접 재현하지 않음), p2a-4b 로컬 브라우저 확인 완료(375·768·1024: 서명 완료 흐름, 회전 뒤 서명 유지, 다른 탭 수정 후 충돌 안내, 연결 끊김 후 재시도, 상담 종료, 권한 없는 계정, 계정 전환, 키보드 제출, 긴 문서, 하단 띠; 금액 불일치와 연결 끊김은 주입으로 시뮬, 실기기·실제 인쇄·Pages CSP 미확인; 시험 결과 verify·build·db:test·edge·e2e 통과). p2b 온라인 승인 링크: 구현 완료, 로컬 E2E 통과(`e2e/approval.e2e.ts`: 승인·수정 요청 흐름). 코드·보안 검토, `claude-security` 스캔, 375·768·1024 확인 뒤 2026-12-14 병합(PR #11), 스테이징 0021·`sign-quote` 반영과 화면 배포 완료. p2c 현장 사진: 구현 완료, 로컬 E2E(`e2e/photos.e2e.ts` 13건)와 375·768·1024 점검 통과(`specs/2026-12-14-p2c-consult-photos-design.md`). 2026-12-15 스테이징 0022 반영, PR 미리보기에서 사용자 확인 뒤 병합(PR #12)·배포(`docs/environments.md` 10절). p2d 문 합성: 구현 완료, CI의 E2E(`e2e/composite.e2e.ts`)와 pgTAP·verify·build 통과(E2E는 CI에서만 실행). 2026-12-18 스테이징 0023 반영 뒤 병합(PR #14)·배포(`specs/2026-12-15-p2d-door-composite-design.md`, `docs/environments.md` 11절). 보안 스캔의 F1(`composite_catalog`가 숨김 항목 이름·모양을 가격 권한 없는 구성원에게도 돌려줌)은 설계대로 두고 사용자 결정 대기. p2e 오프라인 초안(앱을 켠 채 끊김, `specs/2026-12-18-p2e-offline-draft-design.md`): 구현 완료, verify·build 통과, E2E(`e2e/offline.e2e.ts`)는 CI 통과, 2026-12-21 병합(PR #16). 3D 문 템플릿은 보류. 다음 후보: PWA(오프라인에서 앱 다시 열기), 새 상담 오프라인 작성, 사진의 기기 보관 | 1 완료 |
| 3 일정·대시보드 | p3a 일정(설계 `specs/2026-12-21-p3a-schedule-design.md`, 계획 `2026-12-21-p3a-schedule.md`) · p3b 대시보드 | p3a 구현 완료, CI의 E2E(`e2e/schedule.e2e.ts`) 통과. 2026-12-23 스테이징 0024·0025·`sign-quote` 반영 뒤 병합(PR #17)·배포(`docs/environments.md` 12절). p3b 대시보드(설계 `specs/2026-12-23-p3b-dashboard-design.md`, 계획 `2026-12-23-p3b-dashboard.md`) 구현 완료, CI의 E2E(`e2e/dashboard.e2e.ts`) 통과. 2026-12-23 스테이징 0026 반영 뒤 병합(PR #19)·배포(`docs/environments.md` 13절) | 2 완료 |
| 4 정산·거래처 | p4a 거래처 원장(설계 `specs/2026-12-23-p4a-ledger-design.md`) · p4b 월 정산 마감 | p4a 구현 완료(계획 `2026-12-23-p4a-ledger.md`), CI의 E2E(`e2e/ledger.e2e.ts`) 통과. 2026-12-23 스테이징 0027 반영 뒤 병합(PR #21)·배포(`docs/environments.md` 14절). p4b 구현(설계 `specs/2026-12-23-p4b-settlement-design.md`, 계획 `2026-12-23-p4b-settlement.md`), CI의 E2E(`e2e/settlement.e2e.ts`) 통과. 2026-12-23 스테이징 0028 반영 뒤 병합(PR #24)·배포(`docs/environments.md` 15절) | 2 완료(3과 병행 가능) |
| 5 온보딩·이전·검증 | 데이터 이전(설계 `specs/2026-12-23-p5-data-migration-design.md`, 체크리스트 `2026-12-23-p5-data-migration.md`) · 운영 콘솔 · 예시 시작 팩 · 보안 점검 · PWA 설치 | 데이터 이전: 설계 승인, 체크리스트 작성(실행 전). PWA 설치: 설계(`specs/2026-12-24-p5-pwa-install-design.md`) 승인, 계획(`2026-12-24-p5-pwa-install.md`) 구현 완료, 병합·실기기 확인 전. 나머지는 미작성 | 1~4 완료 |
| 6 스토어 앱 | `…-saas-p6-store-apps.md` | 미작성 | 5 진행 중(계정 준비는 사용자) |
| 7 기존 업체 전환·시험 운영 | `…-saas-p7-cutover-pilot.md` | 미작성 | 5, 6 완료 |

## 단계별 범위(설계 문서 §16과 같음)

- **1**: products·option_groups·options·price_rules·promo_rules·service_areas, 가격표 버전, `packages/pricing`(정수 연산, 골든·속성 시험), 설정 화면.
- **2**: consults·quotes·서명 불변 스냅샷·서버 재계산(Edge Function), 사진 업로드, `packages/viewer` 문 템플릿·사진 합성, 오프라인 초안.
- **3**: 일정, 담당자별 보기, 대시보드·알림(권한별).
- **4**: 정산 마감(월 잠금·스냅샷), 거래처 원장, 감사 기록 확장.
- **5**: 플랫폼 운영 콘솔, 예시 시작 팩, 기존 업체 데이터 이전 도구와 대조, 보안 점검.
- **6**: Capacitor 앱, 카메라·푸시, 스토어 자료·심사.
- **7**: 기존 업체 전환 → 안정 확인 → 외부 3곳 초대.

## 모든 계획이 지키는 공통 규칙

- 새 프로젝트는 **기존 저장소(`jungmun-studio`)와 분리된 새 저장소**에서 만든다(기존 저장소의 `main`은 푸시 즉시 운영 사이트에 배포되므로 섞지 않는다). 제품명은 MUNORA(무노라)(2026-12-03 결정, 상표·도메인 확인은 스토어 등록 전에 한다).
- 운영·스테이징 DB 반영, 병합, 배포는 **매번 사용자의 명시적 승인 뒤에만**. 계정 생성·로그인·결제는 사용자가 직접(비밀번호·인증 코드는 입력하지 않는다).
- 단계마다 독립 리뷰(코드·보안) 뒤에 병합.
