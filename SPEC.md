# SPEC: satin glass "aurō"

Build a static page that looks like `target/target.jpg` (736x920).

## Requirements
- Files: `index.html` + CSS (`style.css` or inline). No JS needed.
- Renders at **exactly 736x920** (viewport 736x920, scale 1).
- Look: warm brown-taupe background; centered rounded-rect satin glass panel with soft glowing edges;
  panel gradient: dark brown/black upper-left, orange left edge, teal/gray upper-right, cream/peach bottom;
  fine grain over everything.
- Text "aurō" centered, white, **real editable HTML text** (not an image, not SVG paths),
  in a rounded sans font. Font: free OFL rounded sans, bundled in `fonts/` (placeholder uses Nunito, OFL).
  You may swap in a closer OFL font (add its file + OFL.txt).
- Allowed: HTML/CSS only (gradients, backdrop-filter, SVG filters such as feTurbulence for noise, blur).
- **Component form:** one reusable glass card — root `<div class="satin-glass">` with at most 2–3
  children and/or `::before` / `::after` layers. All look is driven by CSS custom properties
  (at least `--radius`, `--tint-from`, `--tint-to`, `--angle`, `--blur`, `--highlight`, `--grain`).
  Changing `--radius` must visibly change corners; changing the tint vars must change overall tone.
- **Forbidden:** per-pixel drawing; SVG rect/mesh grids of hundreds+ shapes; embedding or referencing
  the target raster (or any raster) in any form (`<img>`, `background-image` of a png, canvas,
  `data:image` URIs, SVG `feImage` / `<image>`). Sampling color *values* from the target is OK.
- **Budget:** total `index.html` + CSS (excluding the font file) must be **&lt; 20KB**.
- No network access at render time. Everything is in the repo.

## Done = 하드 게이트 통과 (AND)
`scripts/diff.mjs`가 아래 **하드** 기준을 만족하면 통과예요. `deltaE` / `bigDiff` / `edgeIoU`는
계속 측정·리포트하지만 **통과 여부에는 영향 없음** (튜닝용 informational).
기준값은 이 파일의 `thresholds` JSON 한 곳에만 있고, CI와 로컬 실행이 같은 값을 읽어요.

| 게이트 | 종류 | 기준 | 뜻 |
|---|---|---|---|
| pixelmatch (threshold 0.05) | hard | 불일치 <= 6% | 색 거리(OKLab HyAB) 0.05를 넘는 픽셀 비율 |
| SSIM (컬러) | hard | >= 0.92 | 7x7 균일 윈도우 SSIM, 3채널 평균. `params.ssimSigma`(가우시안 σ=1)로 약하게 흐린 뒤 계산 |
| deltaE2000 | informational | 평균 <= 2 그리고 p95 <= 5 | CIE Lab 기준 지각 색차 |
| 큰 오차 픽셀 | informational | max(abs ΔR, abs ΔG, abs ΔB) > 16 인 비율 <= 2% | |
| 에지 IoU | informational | >= 0.6 | Canny 방식 얇은 에지(σ=1.2, 타겟 에지 세기 상위 4%를 시드로 한 임계값을 결과에도 동일 적용), 1px 허용 오차 |

추가 CI 검사 (`scripts/budget.mjs`, `scripts/controls.mjs`):
- HTML+CSS &lt; 20KB; `<img>` / `data:image` / `feImage` / 200개 초과 `<rect>` 있으면 실패
- `--radius`·tint 변수를 바꿔 렌더했을 때 코너·색이 실제로 변하는지 검증 (변수 무효과면 실패)

> 참고: pixelmatch 8.x의 색 거리는 YIQ가 아니라 **OKLab HyAB**(검정-흰색 = 1)예요.

<!-- thresholds:begin -->
```json
{
 "gates": {
  "pixelmatch": {
   "threshold": 0.05,
   "maxPercent": 6
  },
  "ssim": {
   "min": 0.92
  }
 },
 "informational": {
  "deltaE": {
   "meanMax": 2,
   "p95Max": 5
  },
  "bigDiff": {
   "channelDelta": 16,
   "maxPercent": 2
  },
  "edgeIoU": {
   "min": 0.6
  },
  "silhouetteChamferMean": {
   "maxPx": 999
  }
 },
 "params": {
  "ssimSigma": 1.0,
  "sharpSigma": 1.0,
  "edge": {
   "sigma": 1.2,
   "hiPercentile": 96,
   "loRatio": 0.4,
   "tolerancePx": 1
  },
  "coarse": {
   "down": 8,
   "sigma": 2
  },
  "palette": {
   "k": 6,
   "stride": 3
  },
  "grid": {
   "rows": 10,
   "cols": 8
  }
 },
 "layers": {
  "edges": {
   "minIoU": 0.6,
   "cellMaxMismatch": 0.5
  },
  "brightness": {
   "maxMeanAbsL": 1.2,
   "minHighlightIoU": 0.85,
   "minShadowIoU": 0.85
  },
  "hue": {
   "maxMeanDeltaAB": 2.5,
   "maxP95DeltaAB": 7,
   "hotspotDeltaAB": 7,
   "cellMaxDeltaAB": 6
  },
  "sharpness": {
   "minLapVarRatio": 0.6,
   "maxLapVarRatio": 1.6,
   "minAcutanceRatio": 0.7,
   "cellMaxRatio": 1.6
  },
  "coarse": {
   "maxBlurDeltaE": 1.2,
   "maxBlurDeltaEP95": 3.5,
   "maxPaletteShareTV": 0.05,
   "maxPaletteMatchDE": 3,
   "missingColorDE": 8
  }
 }
}
```
<!-- thresholds:end -->

`gates`가 통과/실패를 정해요. `informational`은 리포트만. `layers`는 진단용 층별 기준이고 통과 여부에 영향 없어요.
`params`는 측정 파라미터예요.

## 측정 순서와 출력
1. Playwright Chromium으로 `index.html`을 736x920, deviceScaleFactor 1로 캡처 -> `out/result.png`.
2. `target/target.jpg`를 RGBA로 디코드 -> `out/target.png`.
3. 하드 게이트 2개를 계산하고 `out/summary.json`의 `gates`에 기록. informational 메트릭도 함께 기록. 하드 실패면 종료 코드 1.
4. 다섯 층으로 분석해서 `out/layers/*.png`와 층별 점수를 만들어요.
5. `out/summary.json`, `out/report.md`, `out/contact-sheet.png`, `out/diff.png`, `out/target.png`, `out/result.png`.
6. Silhouette verifier (`tools/visual-diff/`): `out/report.json` + `out/visual-diff/` (masks, worst-region 4× crops). `silhouetteChamferMean` is informational only (not a hard gate).

Run: `npm ci && npx playwright install chromium && npm run diff`
(옵션: `node scripts/diff.mjs --result some.png`는 렌더 없이 PNG만 비교, `--out dir`은 출력 위치 변경.)
`npm run budget` / `npm run controls` 로 사이즈·금지 패턴·CSS 변수 컨트롤 검사.

## PR rules
- Work on a fork branch, open a PR to `main`. Do not edit `target/`.
- CI (`diff` workflow) runs similarity + budget + controls, and a trusted `comment` workflow posts a
  **new** PR comment for every push (commit sha, attempt number, gate/layer score tables, contact sheet).
  Images live under `pr-previews:pr-<n>/<sha>/` and are append-only (never overwritten or deleted).
