// Trusted helper for .github/workflows/comment.yml. Runs from the DEFAULT branch, never executes PR code.
// Treats the PR artifact as untrusted data: validates PNGs, re-reads numbers, sanitizes hint text.
//   node scripts/comment.mjs stage --art art --pv pv --pr 12 --sha 1234567abcdef
//        copies the validated artifact to pv/pr-<n>/<sha7>/ (append-only: refuses to touch an existing dir)
//   node scripts/comment.mjs body  --pv pv --pr 12 --sha 1234567abcdef --repo o/r --pvsha <pr-previews commit> --out comment.md
import fs from 'node:fs';
import path from 'node:path';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : null; };
const PR = String(opt('pr') || '').replace(/\D/g, '');
const SHA = String(opt('sha') || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
if (!PR || SHA.length < 7) { console.error('bad --pr/--sha'); process.exit(2); }
const SHA7 = SHA.slice(0, 7);
const pv = path.resolve(opt('pv') || 'pv');
const dir = path.join(pv, `pr-${PR}`, SHA7);
const LAYER_FILES = ['1-edges', '2-brightness', '3-hue', '4-sharpness', '5-coarse', '6-grid'];
const LAYER_NAME = { edges: '윤곽', brightness: '밝기', hue: '색조', sharpness: '선명도·질감', coarse: '큰 덩어리' };
const LAYER_IDS = Object.keys(LAYER_NAME);
const MAX = 3 * 1024 * 1024;
const GATE_LABEL = { pixelmatch: 'pixelmatch th 0.05 불일치 %', ssim: 'SSIM(컬러)', deltaEMean: 'deltaE2000 평균', deltaEP95: 'deltaE2000 p95', bigDiff: 'ΔRGB 16 초과 픽셀 %', edgeIoU: '에지 IoU' };

function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.length > MAX || b.length < 33 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a || b.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clean = (s) => String(s ?? '').replace(/[^가-힣ㄱ-ㅎA-Za-z0-9\s.,:;()%/·—\-+=~'"→×ΔσE*?!_]/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);

function readSummary(file) {
  let j; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  const gates = (Array.isArray(j.gates) ? j.gates : []).slice(0, 12).map((g) => ({
    id: clean(g.id).slice(0, 24), label: GATE_LABEL[g.id] || clean(g.id).slice(0, 24), value: num(g.value), op: g.op === '>=' ? '>=' : '<=', limit: num(g.limit), pass: g.pass === true,
  }));
  const layers = LAYER_IDS.map((id) => {
    const l = (Array.isArray(j.layers) ? j.layers : []).find((x) => x && x.id === id); if (!l) return null;
    return { id, name: LAYER_NAME[id], severity: num(l.severity), pass: l.pass === true, hints: (Array.isArray(l.hints) ? l.hints : []).slice(0, 6).map(clean).filter(Boolean) };
  }).filter(Boolean);
  const priorities = (Array.isArray(j.priorities) ? j.priorities : []).slice(0, 10).map(clean).filter(Boolean);
  const worst = ((j.grid && Array.isArray(j.grid.worst)) ? j.grid.worst : []).slice(0, 3).map((w) => ({ row: num(w.row), col: num(w.col), deltaE: num(w.deltaE) }));
  return { pass: j.pass === true, gates, layers, priorities, worst };
}

if (cmd === 'stage') {
  const art = path.resolve(opt('art') || 'art');
  if (fs.existsSync(dir)) { console.log('exists'); process.exit(3); }
  const optional = ['diff.png', 'contact-sheet.png', ...LAYER_FILES.map((n) => `layers/${n}.png`)];
  const files = [];
  for (const f of ['target.png', 'result.png', ...optional]) {
    const p = path.join(art, f);
    if (!fs.existsSync(p)) { if (!optional.includes(f)) { console.error(`missing ${f}`); process.exit(4); } continue; }
    const sz = pngSize(p);
    if (!sz || sz.w < 100 || sz.h < 100 || sz.w > 4000 || sz.h > 4000) { console.error(`bad png ${f}`); process.exit(4); }
    files.push(f);
  }
  const summaryOk = fs.existsSync(path.join(art, 'summary.json')) && readSummary(path.join(art, 'summary.json'));
  fs.mkdirSync(path.join(dir, 'layers'), { recursive: true });
  for (const f of files) fs.copyFileSync(path.join(art, f), path.join(dir, f));
  if (summaryOk) fs.copyFileSync(path.join(art, 'summary.json'), path.join(dir, 'summary.json'));
  const rp = path.join(art, 'report.md');
  if (fs.existsSync(rp) && fs.statSync(rp).size < 300 * 1024) fs.copyFileSync(rp, path.join(dir, 'report.md'));
  // attempt number = number of earlier dirs for this PR + 1 (dirs are never deleted)
  const prDir = path.join(pv, `pr-${PR}`);
  const attempt = fs.readdirSync(prDir).filter((d) => d !== SHA7 && fs.statSync(path.join(prDir, d)).isDirectory()).length + 1;
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ pr: +PR, sha: SHA, attempt, stagedAt: new Date().toISOString() }, null, 2));
  console.log(`staged attempt ${attempt}`);
  process.exit(0);
}

if (cmd === 'body') {
  const repo = String(opt('repo') || '').replace(/[^A-Za-z0-9_.\/-]/g, '');
  const pvsha = String(opt('pvsha') || '').replace(/[^0-9a-f]/gi, '');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const cur = fs.existsSync(path.join(dir, 'summary.json')) ? readSummary(path.join(dir, 'summary.json')) : null;
  // previous attempt = highest attempt number below this one
  const prDir = path.join(pv, `pr-${PR}`);
  let prev = null, prevMeta = null;
  for (const d of fs.readdirSync(prDir)) {
    const mp = path.join(prDir, d, 'meta.json'); if (!fs.existsSync(mp)) continue;
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    if (m.attempt < meta.attempt && (!prevMeta || m.attempt > prevMeta.attempt) && fs.existsSync(path.join(prDir, d, 'summary.json'))) { prevMeta = { ...m, dir: d }; }
  }
  if (prevMeta) prev = readSummary(path.join(prDir, prevMeta.dir, 'summary.json'));
  const base = `https://raw.githubusercontent.com/${repo}/${pvsha}/pr-${PR}/${SHA7}`;
  const tree = `https://github.com/${repo}/tree/${pvsha}/pr-${PR}/${SHA7}`;
  const f = (v, d = 2) => (v === null ? '-' : v.toFixed(d));
  const L = [`<!-- satin-glass-diff sha=${SHA7} -->`];
  if (!cur) {
    L.push(`### 새틴 글래스 diff — 시도 #${meta.attempt} · \`${SHA7}\` · ⚠️ 결과 없음`, '', 'diff 스크립트가 `summary.json`을 만들지 못했어요. Actions 로그를 확인해요.', '');
    L.push(`이미지 보관 위치(고정): ${tree}`);
    fs.writeFileSync(opt('out') || 'comment.md', L.join('\n') + '\n'); process.exit(0);
  }
  L.push(`### 새틴 글래스 diff — 시도 #${meta.attempt} · \`${SHA7}\` · ${cur.pass ? '✅ PASS' : '❌ FAIL'}`, '');
  const delta = (c, p, goodUp) => { if (c === null || p === null) return '-'; const d = c - p; if (Math.abs(d) < 0.005) return '→ 변화 없음'; const better = goodUp ? d > 0 : d < 0; return `${better ? '⬆️ 좋아짐' : '⬇️ 나빠짐'} (${d > 0 ? '+' : ''}${d.toFixed(3)})`; };
  L.push(`**게이트** (모두 만족해야 통과)${prevMeta ? ` — 직전 시도 #${prevMeta.attempt} 대비` : ''}`, '', '| 게이트 | 값 | 기준 | 결과 | 직전 대비 |', '|---|---|---|---|---|');
  for (const g of cur.gates) {
    const pg = prev && prev.gates.find((x) => x.id === g.id);
    L.push(`| ${g.label} | ${f(g.value, 3)} | ${g.op} ${g.limit} | ${g.pass ? '✅' : '❌'} | ${prev ? delta(g.value, pg ? pg.value : null, g.op === '>=') : '첫 시도'} |`);
  }
  L.push('', '**층별 점수** (기준 대비 1.0 이하면 층 통과, 작을수록 좋아요)', '', '| 층 | 기준 대비 | 판정 | 직전 대비 |', '|---|---|---|---|');
  for (const l of cur.layers) {
    const pl = prev && prev.layers.find((x) => x.id === l.id);
    L.push(`| ${l.name} | ${f(l.severity)}x | ${l.pass ? '✅' : '❌'} | ${prev ? delta(l.severity, pl ? pl.severity : null, false) : '첫 시도'} |`);
  }
  L.push('');
  if (!cur.pass && cur.priorities.length) { L.push('**고칠 순서** (가장 나쁜 층·구역부터)', ''); cur.priorities.slice(0, 6).forEach((p) => L.push(`- ${p}`)); L.push(''); }
  const failing = cur.layers.filter((l) => !l.pass).sort((a, b) => (b.severity ?? 0) - (a.severity ?? 0));
  if (failing.length) {
    L.push('<details><summary>층별 힌트 (report 요약)</summary>', '');
    failing.forEach((l) => { L.push(`**${l.name}**`); l.hints.forEach((h) => L.push(`- ${h}`)); L.push(''); });
    L.push('</details>', '');
  }
  L.push(`![contact sheet](${base}/contact-sheet.png)`, '');
  L.push(`전체 report: [report.md](${base}/report.md) · [summary.json](${base}/summary.json) · [이 시도의 모든 이미지](${tree})`);
  L.push('', `<sub>이미지는 \`pr-previews\` 브랜치에 커밋 \`${pvsha.slice(0, 7)}\` 기준 고정 링크로 쌓여요(덮어쓰기·삭제 없음). 이 댓글은 수정하지 않고 push마다 새로 달려요.</sub>`);
  fs.writeFileSync(opt('out') || 'comment.md', L.join('\n') + '\n');
  process.exit(0);
}
console.error('usage: comment.mjs stage|body'); process.exit(2);
