# 새틴 글래스 diff 리포트 — ❌ FAIL

## 하드 게이트 (모두 만족해야 통과)

| 게이트 | 값 | 기준 | 결과 |
|---|---|---|---|
| pixelmatch th 0.05 불일치 % | 10.108 | <= 6 | FAIL |
| SSIM(컬러) | 0.950 | >= 0.92 | PASS |

## Informational (통과 여부 비영향)

| 메트릭 | 값 | 참고 기준 | 참고 |
|---|---|---|---|
| deltaE2000 평균 | 2.454 | <= 2 | off |
| deltaE2000 p95 | 7.983 | <= 5 | off |
| ΔRGB 16 초과 픽셀 % | 9.729 | <= 2 | off |
| 에지 IoU | 0.095 | >= 0.6 | off |
| 실루엣 Chamfer 평균(px) | 6.169 | <= 999 | ok |
| 실루엣 IoU | 0.937 | >= null | ok |
| 내부 에지 IoU | 0.354 | >= null | ok |

## 층별 결과

| 층 | 기준 대비 | 판정 | 핵심 점수 |
|---|---|---|---|
| 1. 윤곽 | 6.29x | FAIL | 에지 IoU 0.10, 재현율 0.12, 정밀도 0.29 |
| 2. 밝기 | 1.64x | FAIL | 평균 abs ΔL 1.96, 하이라이트 IoU 0.80, 그림자 IoU 0.74 |
| 3. 색조 | 1.21x | FAIL | 평균 Δab 2.32, p95 8.44 |
| 4. 선명도·질감 | 1.17x | FAIL | 라플라시안 분산비 1.87, 경계 기울기비 0.87 |
| 5. 큰 덩어리 | 1.40x | FAIL | 블러 ΔE 1.61(p95 4.92), 팔레트 비율 TV 0.004, 팔레트 ΔE 1.30 |

### 1. 윤곽 — FAIL (6.29x)

![윤곽](layers/1-edges.png)

### 2. 밝기 — FAIL (1.64x)

![밝기](layers/2-brightness.png)

### 3. 색조 — FAIL (1.21x)

![색조](layers/3-hue.png)

### 4. 선명도·질감 — FAIL (1.17x)

![선명도·질감](layers/4-sharpness.png)

### 5. 큰 덩어리 — FAIL (1.40x)

![큰 덩어리](layers/5-coarse.png)

## 10행 x 8열 구역 ΔE

![grid](layers/6-grid.png)

| 행\열 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| 1 | 2.7 | 1.3 | 0.9 | 0.8 | 0.7 | 0.8 | 1.2 | 2.2 |
| 2 | 1.3 | 0.8 | 1.7 | 1.9 | 2.4 | 2.3 | 0.8 | 1.2 |
| 3 | 0.9 | 4.2 | **7.1** | 1.9 | 3.8 | **7.6** | 5.6 | 0.8 |
| 4 | 0.8 | 6.3 | 5.5 | 2.3 | 2.5 | 4.8 | 3.7 | 0.9 |
| 5 | 0.8 | 3.9 | 3.2 | 3.3 | 3.5 | 2.2 | 3.2 | 0.9 |
| 6 | 0.8 | 3.9 | 2.9 | 5.1 | 5.4 | 1.5 | 3.5 | 1.0 |
| 7 | 0.9 | 4.3 | 1.8 | 1.9 | 1.9 | 1.0 | 3.4 | 1.0 |
| 8 | 0.8 | 4.9 | 4.8 | 1.5 | 1.4 | 2.2 | 5.4 | 0.9 |
| 9 | 0.9 | 1.0 | 3.6 | 5.9 | **6.3** | 3.8 | 1.1 | 1.0 |
| 10 | 1.6 | 0.9 | 0.7 | 0.7 | 0.7 | 0.8 | 1.0 | 1.8 |

## Silhouette / interior (informational)

| silhouette IoU | 0.937 |
| Chamfer mean px | 6.17 |
| Chamfer p95 px | 22.00 |
| interior edge IoU | 0.354 |

| sector | signed offset px | direction |
|---|---:|---|
| top | 40.111 | result-outside |
| top-right | -2.002 | result-inside |
| right | -4.044 | result-inside |
| bottom-right | 0.641 | result-outside |
| bottom | -19.031 | result-inside |
| bottom-left | -0.711 | result-inside |
| left | 0.679 | result-outside |
| top-left | 3.78 | result-outside |

## Worst regions

- **#1 silhouette** score 110.906 bbox (144,192) — #1 silhouette sil mean 5.2993 max 38.35
  ![worst 1](visual-diff/worst/region-1-silhouette.png)

- **#2 silhouette** score 85.5602 bbox (192,144) — #2 silhouette sil mean 3.088 max 36.35
  ![worst 2](visual-diff/worst/region-2-silhouette.png)

- **#3 silhouette** score 73.149 bbox (336,720) — #3 silhouette sil mean 3.8567 max 23
  ![worst 3](visual-diff/worst/region-3-silhouette.png)

- **#4 silhouette** score 67.3182 bbox (96,240) — #4 silhouette sil mean 0.9577 max 38.178
  ![worst 4](visual-diff/worst/region-4-silhouette.png)


![contact sheet](contact-sheet.png)
