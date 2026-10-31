// Runs every demo test script in order and prints one summary. n8n must be running (node lib/n8n.mjs deploy).
// Usage: node run-all.mjs
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const suites = [['D audit', 'D-audit/tests/run.mjs'], ['A FAQ agent', 'A-faq/tests/run.mjs'], ['B intake', 'B-intake/tests/run.mjs'], ['F telegram', 'F-telegram/tests/run.mjs']];
const summary = [];
for (const [name, file] of suites) {
  const r = spawnSync(process.execPath, [join(here, file)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 900000 });
  process.stdout.write(r.stdout || '');
  process.stderr.write(r.stderr || '');
  const m = /(\d+)\/(\d+) passed/.exec(r.stdout || '');
  summary.push({ name, passed: m ? Number(m[1]) : 0, total: m ? Number(m[2]) : 0, ok: r.status === 0 });
}
console.log('\n===== SUMMARY =====');
for (const s of summary) console.log(`${s.name.padEnd(14)} ${String(s.passed).padStart(3)}/${String(s.total).padEnd(3)} ${s.ok ? 'PASS' : 'FAIL'}`);
process.exit(summary.every((s) => s.ok) ? 0 : 1);
