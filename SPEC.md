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
- **Forbidden:** embedding or referencing the target raster (or any raster derived from it) in any form
  (img, background-image, canvas, data URI, SVG `<image>`).
- No network access at render time. Everything is in the repo.

## Done = 모든 게이트 통과 (AND)
`scripts/diff.mjs`가 아래 기준을 **모두** 만족하면 통과예요. 기준값은 이 파일의 `thresholds` JSON 한 곳에만 있고,
CI와 로컬 실행이 같은 값을 읽어요. (숫자 하나가 아니라 "어디를 어떻게 고칠지" 단서를 같이 받는 게 목적이에요.)

| 게이트 | 기준 | 뜻 |
|---|---|---|
| pixelmatch (threshold 0.05) | 불일치 <= 2% | 색 거리(OKLab HyAB) 0.05를 넘는 픽셀 비율 |
| SSIM (컬러) | >= 0.97 | 7x7 균일 윈도우 SSIM, 3채널 평균. 그레인 오차를 빼려고 `params.ssimSigma`(가우시안 σ=1)로 약하게 흐린 뒤 계산 |
| deltaE2000 | 평균 <= 2 그리고 p95 <= 5 | CIE Lab 기준 지각 색차 |
| 큰 오차 픽셀 | max(abs ΔR, abs ΔG, abs ΔB) > 16 인 비율 <= 2% | |
| 에지 IoU | >= 0.6 | Canny 방식 얇은 에지(σ=1.2, 타겟 에지 세기 상위 4%를 시드로 한 임계값을 결과에도 동일 적용), 1px 허용 오차 |

> 이전 기준(`pixelmatch threshold 0.2` <= 2%)은 부드러운 그라데이션에서 거의 다 통과해서 눈으로 다른 결과도 0.298% PASS가 나왔어요.
> 참고: pixelmatch 8.x의 색 거리는 YIQ가 아니라 **OKLab HyAB**(검정-흰색 = 1)예요. 예전 문서의 "YIQ" 표기는 틀렸어요.

<!-- thresholds:begin -->
```json
{
 "gates": {
  "pixelmatch": {
   "threshold": 0.05,
   "maxPercent": 2
  },
  "ssim": {
   "min": 0.97
  },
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

`gates`가 통과/실패를 정해요. `layers`는 진단용 층별 기준이고, 층 점수가 기준을 넘으면 그 층 힌트가 우선순위에 올라와요(통과 여부에는 영향 없음).
`params`는 측정 파라미터(블러 σ, 에지 임계값, 팔레트 수, 구역 격자 10행 x 8열)예요.

## 측정 순서와 출력
1. Playwright Chromium으로 `index.html`을 736x920, deviceScaleFactor 1로 캡처 -> `out/result.png`.
2. `target/target.jpg`를 RGBA로 디코드 -> `out/target.png`.
3. 게이트 5개를 계산하고 `out/summary.json`의 `gates`에 기록. 하나라도 실패면 종료 코드 1.
4. 다섯 층으로 분석해서 `out/layers/*.png`와 한국어 힌트를 만들어요:
   1. 윤곽: 빨강=타겟에만 있는 선, 파랑=결과에만 있는 선, 회색=일치
   2. 밝기(Lab L): 빨강=결과가 더 밝음, 파랑=더 어두움. 하이라이트 상위 10%·그림자 하위 10% 위치/IoU
   3. 색조(Lab a,b만): 핫스팟별 "타겟 크림 (r,g,b) / 결과 주황" 힌트
   4. 선명도·질감: 라플라시안 분산 비율, 경계 기울기 p99 비율. 흐리면 "블러로 뭉개지 말 것"
   5. 큰 덩어리: 강한 블러 후 ΔE + 주요 색 6개 팔레트 비율
   + 10행 x 8열 구역 ΔE 격자(`6-grid.png`), 가장 나쁜 층·구역부터 고치라는 우선순위
5. `out/summary.json`(기계용), `out/report.md`(사람·에이전트용 첨삭), `out/contact-sheet.png`(한 장 요약),
   `out/diff.png`(pixelmatch th 0.05, 빨강=불일치), `out/target.png`, `out/result.png`.

Run: `npm ci && npx playwright install chromium && npm run diff`
(옵션: `node scripts/diff.mjs --result some.png`는 렌더 없이 PNG만 비교, `--out dir`은 출력 위치 변경.)

## PR rules
- Work on a fork branch, open a PR to `main`. Do not edit `target/`, `scripts/`, `.github/`, or the metric.
- CI (`diff` workflow) runs the script and a trusted `comment` workflow posts a **new** PR comment for every push
  (commit sha, attempt number, per-layer scores, change vs previous attempt, report summary, contact sheet).
  Images live under `pr-previews:pr-<n>/<sha>/` and are append-only (never overwritten or deleted).
