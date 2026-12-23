/**
 * Runs the M006 50-entity / 500-observation synthetic reconciliation benchmark
 * and enforces quality, temporal, idempotency, recovery, and zero-false-supersession gates.
 *
 *   npm run build && npm run eval:reconcile
 *   npm run eval:reconcile -- --out docs/reconcile-eval.md
 *   npm run eval:reconcile -- --json
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  formatBenchmarkReport,
  runReconciliationBenchmark,
} from '../packages/core/test/reconcile-eval/runner.js';

const args = process.argv.slice(2);
const jsonFlag = args.includes('--json');
const outIdx = args.indexOf('--out');
const outPath = outIdx !== -1 ? args[outIdx + 1] : undefined;

const metrics = await runReconciliationBenchmark();
const report = formatBenchmarkReport(metrics);

if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${report}\n`, 'utf8');
}

if (jsonFlag) {
  console.log(JSON.stringify(metrics, null, 2));
} else {
  console.log(report);
}

const failures: string[] = [];
if (metrics.false_supersession_rate > 0) {
  failures.push(`false_supersession_rate=${metrics.false_supersession_rate} (must be 0)`);
}
if (metrics.idempotency_accuracy < 1) {
  failures.push(`idempotency_accuracy=${metrics.idempotency_accuracy} (must be 1)`);
}
if (metrics.recovery_accuracy < 1) {
  failures.push(`recovery_accuracy=${metrics.recovery_accuracy} (must be 1)`);
}
if (metrics.entity_resolution_precision < 0.98) {
  failures.push(`entity_resolution_precision=${metrics.entity_resolution_precision} (must be >= 0.98)`);
}
if (metrics.claim_matching_precision < 0.98) {
  failures.push(`claim_matching_precision=${metrics.claim_matching_precision} (must be >= 0.98)`);
}
if (metrics.contradiction_detection_recall < 0.98) {
  failures.push(`contradiction_detection_recall=${metrics.contradiction_detection_recall} (must be >= 0.98)`);
}
if (metrics.evidence_provenance_completeness < 1) {
  failures.push(`evidence_provenance_completeness=${metrics.evidence_provenance_completeness} (must be 1)`);
}
if (metrics.temporal_accuracy < 1) {
  failures.push(`temporal_accuracy=${metrics.temporal_accuracy} (must be 1)`);
}
if (metrics.conflict_resolution_accuracy < 0.98) {
  failures.push(`conflict_resolution_accuracy=${metrics.conflict_resolution_accuracy} (must be >= 0.98)`);
}

if (failures.length > 0) {
  console.error(`\nBenchmark gate failure:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
