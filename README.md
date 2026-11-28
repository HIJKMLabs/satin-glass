# satin-glass

타깃 이미지(`target/target.jpg`)와 똑같이 보이는 `aurō` 새틴 글래스 카드를 HTML/CSS만으로 만드는 실험이에요.

## 루프
1. 포크에서 브랜치를 만들고 `index.html` / `style.css`를 고쳐요.
2. 로컬 확인: `npm ci && npx playwright install chromium && npm run diff`
   - 게이트 6개(SPEC.md의 `thresholds`)를 **모두** 만족하면 통과예요. 숫자 하나가 아니라 다섯 층(윤곽·밝기·색조·선명도·큰 덩어리)과
     10x8 구역 점수로 "어디를 어떻게 고칠지"가 나와요.
   - `out/report.md`(첨삭), `out/summary.json`(기계용), `out/contact-sheet.png`(한 장 요약), `out/layers/*.png`가 생겨요.
   - 지표 자체가 맞게 도는지 확인: `npm run selftest` (노이즈 복사본은 PASS, 블러·이동 복사본은 FAIL이어야 해요).
3. PR을 올리면 CI가 자동으로 다시 돌려요. **push마다 새 댓글**이 달려요(수정하지 않음): 커밋 sha, 시도 번호, 층별 점수,
   직전 시도 대비 변화, report 요약, contact sheet.
4. 규칙과 측정 방식은 `SPEC.md`를 봐요.

## CI 구조 (포크 PR도 동작)
- `diff` 워크플로: PR 코드를 실행하지만 권한이 읽기 전용이라 안전해요. 이미지는 artifact로만 내보내요.
- `comment` 워크플로: 기본 브랜치에서 실행(쓰기 권한). PR 코드는 실행하지 않고, 기본 브랜치의 `scripts/comment.mjs`가
  artifact의 PNG·숫자·힌트를 검증/정리해서 `pr-previews` 브랜치에 올리고 새 댓글을 달아요. 비용 $0.
- 이미지는 raw.githubusercontent.com 링크라서 레포가 public이어야 댓글에 보여요.

## pr-previews 브랜치 (삭제 금지)
- 모든 PR의 기록이 `pr-previews` 브랜치의 `pr-<번호>/<커밋 sha7>/` 아래에 **쌓여요**(target/result/diff, layers/*.png, contact-sheet.png,
  summary.json, report.md, meta.json). 머지 후에도 PR 댓글의 이미지가 계속 보이게 하려는 거예요.
- **이 브랜치를 삭제하거나 force push 하지 마세요.** 기존 폴더를 덮어쓰거나 지우는 것도 안 돼요. 워크플로는 추가만 하고,
  같은 sha 폴더가 이미 있으면 건드리지 않아요.
- 댓글의 이미지 링크는 `pr-previews`의 **커밋 sha**가 들어간 고정 URL(`raw.githubusercontent.com/<repo>/<커밋 sha>/pr-<n>/<sha7>/...`)이에요.
- 권장: GitHub Settings -> Rules -> Rulesets에서 `pr-previews`에 "Restrict deletions"와 "Block force pushes"를 걸어 두세요(설정은 레포 관리자만 가능).
