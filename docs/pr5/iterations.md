# Silhouette-first iterations (verifier-guided)

Working rule each iter: `npm run diff` → open contact sheet + worst crops → log region/direction/number → change → remeasure.

Baseline (HEAD `d3576d9` / verifier after Task A): pixel 10.11%, SSIM 0.9497, Chamfer mean 6.17px, IoU 0.937. Worst #1 TL corner (144,192) sil mean 5.3. Sweep (Chamfer): best `superellipse(1.25)` + `--radius:165px` (5.73). Note: `round`≡`se(1)`; `se(2)` less round — avoid se2 for rounder bias.

| iter | wrong (region / dir / num) | change | result |
|---:|---|---|---|
| 0 | baseline Chamfer 6.17; worst#1 TL sil mean 5.3; se2/R240 | — | pm 10.11 / SSIM 0.950 / Chamfer 6.17 |
| 1 | TL/TR corners result-inside on se2 (sweep: se2 Chamfer worse) | `--squircle-n:1.25; --radius:165px` (sweep min Chamfer) | pm 9.951 / SSIM 0.952 / Chamfer **5.73** / TL sil 4.64 |
| 2 | Fine grid: still TR result-inside ~-4; Chamfer floor ~5.7 | `--squircle-n:1.3; --radius:168px` | pm **9.943** / Chamfer **5.72** / TR -4.2 |
| 3 | TR still result-inside; box geom mismatch (result mask narrower/shorter) | probe card x/y/w/h; pick pm-min `x134 y166 w476 h590` | pm **9.560** / Chamfer **5.39** / IoU 0.944 |
| 4 | (stop for gate check) silhouette improved but pixel still ≫6% — interior/color dominate remaining error | keep best silhouette state; no content push | **diff FAIL 9.56%** (SSIM 0.951 PASS; budget/controls/selftest PASS); Chamfer 5.39 |

