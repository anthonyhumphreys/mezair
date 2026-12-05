import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
const output = resolve(process.argv[2] ?? 'out/dojo-screenshots');
const { captures } = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
const names = [
  'Performance overview',
  'Session drilldown',
  'Usage and roles',
  'Coaching and follow-through',
  'Crafted skill and evidence',
  'Curated skills and reusable instructions',
  'Scheduled reviews',
];
const cards = captures
  .map(
    (capture, index) =>
      `<article><a href="${capture.file}"><img src="${capture.file}" width="1600" height="1100" loading="lazy" alt="${names[index]}"/></a><div><h2><span>0${index + 1}</span> ${names[index]}</h2><p>${capture.description}</p><a class="download" href="${capture.file}" download>Download PNG ↗</a></div></article>`,
  )
  .join('\n');
writeFileSync(
  join(output, 'index.html'),
  `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mezair Dojo — screenshot gallery</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#0b1020;color:#eef2f9;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:1560px;margin:auto;padding:56px 32px}header{max-width:850px;margin-bottom:40px}small{color:#ff861c;font-weight:600;letter-spacing:.12em}h1{font-size:44px;letter-spacing:-.035em;line-height:1.1;margin:14px 0}p{color:#aebbd0}nav{display:flex;gap:24px}a{color:#70cfff;text-underline-offset:4px}section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:30px}article{border:1px solid #2b354b;border-radius:14px;overflow:hidden;background:#111929}article img{display:block;width:100%;height:auto;background:#0b1020}article>div{padding:20px 24px 24px}h2{font-size:19px;margin:0}h2 span{color:#8293ad;font-size:13px;font-weight:400;margin-right:12px}article p{font-size:14px;margin:10px 0 16px}.download{font-size:14px}a:focus-visible{outline:3px solid #ff861c;outline-offset:4px}@media(max-width:800px){main{padding:28px 18px}section{grid-template-columns:1fr}h1{font-size:34px}}footer{margin-top:36px;color:#8293ad;font-size:13px}
</style></head><body><main><header><small>MEZAIR / DOJO</small><h1>Better habits, grounded in execution.</h1><p>Seven captures of the production Dojo interface in a Mezair workspace. Synthetic scenarios draw on recent repository commits and Codex session themes. Metrics, costs and coaching are illustrative.</p><nav><a href="README.md">Source notes & reproduction</a><a href="manifest.json">Capture manifest</a></nav></header><section>${cards}</section><footer>13 November 2026 · 3200 × 2200 PNG · 2× resolution · Click an image to open the original.</footer></main></body></html>`,
);
copyFileSync(resolve('scripts/dojo-screenshots/README.md'), join(output, 'README.md'));
console.log('Wrote gallery and source notes.');
