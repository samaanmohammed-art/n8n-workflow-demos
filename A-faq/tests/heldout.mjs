// Held-out check for the FAQ engine: phrasings written BEFORE the engine fix, not used to tune it.
// Run: node A-faq/tests/heldout.mjs   (pure Node, no n8n needed)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const eng = createRequire(import.meta.url)(join(here, '../src/engine.js'));
const faq = JSON.parse(readFileSync(join(here, '../src/faq.json'), 'utf8'));
const cases = JSON.parse(readFileSync(join(here, process.argv[2] || 'heldout.json'), 'utf8'));
const idx = eng.buildIndex(faq), byId = Object.fromEntries(faq.map((f) => [f.id, f]));
let pass = 0; const fails = []; const limits = [];
for (const c of cases) {
  if (c.known_limit) { limits.push(c.text + "  [" + c.known_limit + "]"); continue; }
  const d = eng.decide(idx, byId, c.text);
  const ok = c.faq ? (d.intent === 'faq' || d.intent === 'faq_sensitive') && d.faq_id === c.faq : d.escalate && d.escalate_reason === c.esc;
  if (ok) pass++; else fails.push(`${JSON.stringify(c.text)} want ${c.faq || c.esc} got ${d.intent}/${d.faq_id}/${d.escalate_reason} conf=${d.confidence.toFixed(2)}`);
}
console.log(`held-out: ${pass}/${cases.length - limits.length} passed (${limits.length} known limit(s) excluded and listed)`);
limits.forEach((l) => console.log("  KNOWN LIMIT " + l));
fails.forEach((f) => console.log('  FAIL ' + f));
process.exit(fails.length ? 1 : 0);
