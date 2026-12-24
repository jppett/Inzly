/**
 * Calibration workflow.
 *
 *   review  — run the agents over a house and write a review bundle
 *             --mode per-photo     one call per photograph (fast, cheap)
 *             --mode per-category  one call per specialist (the default)
 *             --summary            also run the Summary Agent and time it
 *   score   — measure a bundle against a reviewer's recorded verdicts
 *
 * Usage:
 *   pnpm --filter @bones-report/photo-analyst review --label camden --photos photos.txt
 *   pnpm --filter @bones-report/photo-analyst score  --bundle <file> --golden <file>
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { PhotoAnalyst } from './services/analyst.js';
import { SummaryAgent } from './summary/agent.js';
import { addUsageFor, estimateCost } from './photo-pass/pricing.js';
import { createVisionProvider } from './providers/index.js';
import { loadPermits } from './services/permits.js';
import {
  toReviewBundle,
  scoreRun,
  formatReport,
  scoreAgainstExpectations,
  formatExpectationsReport,
} from './calibration/index.js';
import { EXPERT_AGENTS } from './agents/definitions.js';
import type { GoldenFile, ReviewBundle, RunMetrics } from './calibration/types.js';
import type { ExpectationsFile } from './calibration/expectations.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function review(): Promise<void> {
  const label = arg('label') ?? 'unlabelled';
  const photosFile = arg('photos');
  const out = arg('out') ?? `calibration/${label}.bundle.json`;

  const urls = photosFile
    ? readFileSync(resolve(photosFile), 'utf-8')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
    : process.argv.slice(3).filter((a) => a.startsWith('http'));

  if (urls.length === 0) {
    console.error('No photos. Pass --photos <file> or list URLs.');
    process.exit(1);
  }

  // Say what this will cost before spending it. Every run is a full pass over
  // the photos, so the call count is the number that matters.
  const mode = arg('mode') === 'per-photo' ? 'per-photo' : 'per-category';
  if (arg('mode') && arg('mode') !== mode) {
    console.error(`Unknown --mode '${arg('mode')}'. Use per-photo or per-category.`);
    process.exit(1);
  }
  const calls = EXPERT_AGENTS.reduce((n, a) => n + a.runs, 0);
  console.log(
    mode === 'per-photo'
      ? `${urls.length} photos · per-photo mode · ${urls.length} photo calls + 1 editor call`
      : `${urls.length} photos · ${EXPERT_AGENTS.length} agents · ${calls} model calls\n` +
          `Photos are sent once and cached, so only the first call pays full image cost.`,
  );

  if (process.argv.includes('--dry-run')) {
    console.log('\nDry run — nothing sent.');
    return;
  }

  const permits = await loadPermits(arg('address'));
  const num = (name: string) => {
    const v = arg(name);
    return v ? Number(v.replace(/[^0-9.]/g, '')) : undefined;
  };
  const property = {
    address: arg('address'),
    listPrice: num('price'),
    yearBuilt: num('year'),
    sqft: num('sqft'),
  };
  if (property.listPrice) {
    console.log(`List price $${property.listPrice.toLocaleString()} — cost ranges will be tiered to it.`);
  }
  if (permits.length) {
    console.log(`${permits.length} permits on record — agents will corroborate against them.`);
  }

  const provider = createVisionProvider();
  const analyst = new PhotoAnalyst(provider);

  console.log(`\nAnalysing (${mode})...`);
  const started = Date.now();
  const analyseOptions = { maxPhotos: urls.length, permits, property };
  const addressRequestId = randomUUID();
  const outcome =
    mode === 'per-photo'
      ? await analyst.analysePerPhoto(addressRequestId, urls, analyseOptions, (event) => {
          if (event.stage === 'photo') {
            const at = ((Date.now() - started) / 1000).toFixed(1).padStart(5);
            console.log(
              `  ${at}s  ${String(event.done).padStart(2)}/${event.total}  ` +
                `${(event.photo.label ?? '').padEnd(9)} ${event.scene.padEnd(24)} ${event.findings || '·'}`,
            );
          } else if (event.stage === 'editing') {
            console.log(`  editing ${event.candidates} candidate findings...`);
          }
        })
      : await analyst.analyse(addressRequestId, urls, analyseOptions);
  const analysisSeconds = (Date.now() - started) / 1000;

  const usageByModel = structuredClone(outcome.usageByModel);
  let summaryMetrics: RunMetrics['summary'];
  if (process.argv.includes('--summary')) {
    const agent = new SummaryAgent();
    console.log(`\nSummarising with ${agent.model}...`);
    const summaryStarted = Date.now();
    const { result: summary, usage } = await agent.summariseWithUsage(
      {
        ...outcome.result,
        id: randomUUID(),
        created_at: new Date().toISOString(),
        status: outcome.result.status ?? 'completed',
      },
      permits.length ? ({ permits } as never) : null,
    );
    addUsageFor(usageByModel, agent.model, usage);
    summaryMetrics = {
      model: agent.model,
      seconds: (Date.now() - summaryStarted) / 1000,
      headline: summary.headline,
      overallCondition: summary.overallCondition,
    };
  }

  const cost = estimateCost(usageByModel);
  const run: RunMetrics = {
    mode,
    analysisSeconds,
    photoPassSeconds: outcome.timings ? outcome.timings.photoPassMs / 1000 : undefined,
    editorSeconds: outcome.timings ? outcome.timings.editorMs / 1000 : undefined,
    editor: outcome.editor,
    summary: summaryMetrics,
    usageByModel,
    estimatedCostUsd: cost.totalUsd,
    unpriced: cost.unpriced,
    failures: outcome.failures.length,
  };

  // outcome.result.model reflects the models each category actually used,
  // which can differ from the provider's own static default once agents run
  // on different tiers — provider.model here would silently mislabel the bundle.
  const bundle = toReviewBundle(outcome, label, outcome.result.model ?? provider.model, run);

  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(resolve(out), JSON.stringify(bundle, null, 2));

  console.log(
    `\n${bundle.insights.length} findings across ${bundle.categories.length} categories ` +
      `in ${analysisSeconds.toFixed(1)}s`,
  );
  if (outcome.timings) {
    console.log(
      `  photo pass ${run.photoPassSeconds?.toFixed(1)}s · editor ${run.editorSeconds?.toFixed(1)}s` +
        (outcome.editor
          ? ` (${outcome.editor.removed} of ${outcome.editor.candidates} removed as repeats` +
            `${outcome.editor.failed ? ', EDITOR FAILED' : ''})`
          : ''),
    );
  }
  if (summaryMetrics) {
    console.log(`  summary ${summaryMetrics.seconds.toFixed(1)}s on ${summaryMetrics.model}`);
  }
  if (outcome.failures.length) {
    console.log(`  ${outcome.failures.length} FAILED: ${outcome.failures.map((f) => f.category).join(', ')}`);
  }
  console.log(
    `  ${bundle.summary.counts.critical} critical · ${bundle.summary.counts.warning} warning · ` +
      `${bundle.summary.counts.info} info · ${bundle.summary.counts.good} good`,
  );
  const cached = outcome.usage.cacheReadTokens;
  const total = cached + outcome.usage.inputTokens;
  if (total > 0) {
    console.log(`  ${Math.round((cached / total) * 100)}% of input tokens served from cache`);
  }
  for (const row of cost.byModel) {
    const u = row.usage;
    console.log(
      `  ${row.model}: in ${u.inputTokens.toLocaleString()} · cached ${u.cacheReadTokens.toLocaleString()} · ` +
        `cache-write ${u.cacheWriteTokens.toLocaleString()} · out ${u.outputTokens.toLocaleString()} · ` +
        (row.usd === null ? 'unpriced' : `$${row.usd.toFixed(4)}`),
    );
  }
  console.log(
    `  estimated cost $${cost.totalUsd.toFixed(4)} at list prices` +
      (cost.unpriced.length ? ` (excludes ${cost.unpriced.join(', ')})` : ''),
  );
  console.log(`\nWrote ${out}`);
  console.log('Next: publish it for review, then record verdicts as a golden file.');
}

function score(): void {
  const bundlePath = arg('bundle');
  const goldenPath = arg('golden');
  const expectationsPath = arg('expectations');

  if (!bundlePath || (!goldenPath && !expectationsPath)) {
    console.error(
      'Usage: score --bundle <file> --golden <file>\n' +
        '       score --bundle <file> --expectations <file>\n\n' +
        'A golden file holds verdicts recorded on a run; an expectations file holds\n' +
        "a reviewer's per-photo notes taken before one. Expectations also measure\n" +
        'silence, which verdicts cannot.',
    );
    process.exit(1);
  }

  const bundle: ReviewBundle = JSON.parse(readFileSync(resolve(bundlePath), 'utf-8'));

  if (expectationsPath) {
    const expectations: ExpectationsFile = JSON.parse(
      readFileSync(resolve(expectationsPath), 'utf-8'),
    );
    console.log(formatExpectationsReport(scoreAgainstExpectations(bundle, expectations)));
    if (goldenPath) console.log();
  }

  if (goldenPath) {
    const golden: GoldenFile = JSON.parse(readFileSync(resolve(goldenPath), 'utf-8'));
    console.log(formatReport(scoreRun(bundle, golden)));
  }
}

const command = process.argv[2];
if (command === 'review') {
  review().catch((error) => {
    console.error('Failed:', error);
    process.exit(1);
  });
} else if (command === 'score') {
  score();
} else {
  console.error('Usage: review | score');
  process.exit(1);
}
