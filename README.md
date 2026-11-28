# satin-glass

타깃 이미지(`target/target.jpg`)와 똑같이 보이는 `aurō` 새틴 글래스 카드를 HTML/CSS만으로 만드는 실험이에요.

## 루프
1. 포크에서 브랜치를 만들고 `index.html` / `style.css`를 고쳐요.
2. 로컬 확인: `npm ci && npx playwright install chromium && npm run diff`
   - `out/result.png`, `out/diff.png`가 생기고 차이 %가 나와요. 2% 이하면 통과예요.
3. PR을 올리면 CI가 자동으로 다시 돌려요. PR 댓글에 원본 / 결과 / 차이 이미지와 차이 %가 붙어요.
4. 규칙과 측정 방식은 `SPEC.md`를 봐요.

## CI 구조 (포크 PR도 동작)
- `diff` 워크플로: PR 코드를 실행하지만 권한이 읽기 전용이라 안전해요. 이미지는 artifact로만 내보내요.
- `comment` 워크플로: 기본 브랜치에서 실행(쓰기 권한). PR 코드는 실행하지 않고 artifact의 PNG만 검증해서
  `pr-previews` 브랜치에 올리고 댓글을 달아요. 비용 $0.
- 이미지는 raw.githubusercontent.com 링크라서 레포가 public이어야 댓글에 보여요.
