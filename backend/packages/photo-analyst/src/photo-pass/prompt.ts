import type { PermitRecord } from '@bones-report/shared';
import { EXPERT_AGENTS } from '../agents/definitions.js';
import { SHARED_RUBRIC } from '../agents/rubric.js';

/**
 * System prompt for the per-photo pass.
 *
 * Contains nothing about any particular house, so it is byte-identical for
 * every photograph of every property — one cache entry serves all traffic.
 * Anything property-specific (price, permits, photo position) goes in the user
 * turn, after the image.
 *
 * The category notes are the specialist briefs themselves rather than a
 * rewrite, so a calibration rule fixed in `agents/definitions.ts` applies to
 * both execution paths.
 */
const PASS_FRAMING = `## How this pass works

You are shown ONE photograph from a listing. Every other photograph of the house is being examined separately, at the same time, by the same process. That changes three things in the rubric above:

- You are not assigned a category. Consider everything visible and attach to each finding the single category it belongs to.
- There is no category "rating" and no "not_visible" answer in this pass. A photograph with nothing a buyer needs to know returns an empty "insights" array, and that remains the most common correct answer.
- "Say each thing once" is enforced after you. An editor reads every photograph's findings together and removes repeats, keeping the clearest view. So do not hold a finding back because another photograph might show it better — but never report the same thing twice within this photograph.

Judge only this photograph. Do not speculate about rooms or systems outside the frame.

The limit of three findings per photograph is absolute here.`;

const CATEGORY_NOTES =
  '## Category notes\n\n' +
  'These were written for single-category specialists. Apply whichever bear on ' +
  'what this photograph shows, and use the quoted category name on the finding.\n\n' +
  EXPERT_AGENTS.map((a) => `### ${a.label} — category "${a.category}"\n\n${a.brief}`).join('\n\n');

const OUTPUT = `## Output

Return a JSON object with exactly this shape:

{
  "scene": "Two to four words naming what the photograph shows, e.g. \\"Kitchen\\", \\"Front exterior\\", \\"Primary bathroom\\".",
  "visible": ["every category you could genuinely assess in this photograph, whether or not you report anything for it"],
  "insights": [
    {
      "category": "one category name from the notes above",
      "title": "Short noun phrase, max 80 characters",
      "description": "What this means for the buyer, in plain language.",
      "severity": "critical" | "warning" | "info" | "good",
      "confidence": "low" | "medium" | "high",
      "costEstimate": { "low": 0, "high": 0, "unit": "total" | "per_sq_ft" | "per_linear_ft" | "per_unit" | "per_opening", "quantity": null, "currency": "USD", "basis": "what this assumes" } | null,
      "recommendedAction": "What the buyer should do, if anything.",
      "observed": "Only what is literally visible. No hedging.",
      "inference": "What it implies, including uncertainty.",
      "region": { "x": 0, "y": 0, "width": 0, "height": 0 } | null
    }
  ]
}

There is no photo id to cite: every finding you return belongs to this photograph.`;

export const PHOTO_PASS_SYSTEM_PROMPT = [SHARED_RUBRIC, PASS_FRAMING, CATEGORY_NOTES, OUTPUT].join('\n\n');

/**
 * Every permit on record, for the user turn of a per-photo call.
 *
 * All of them rather than a per-category slice: a single photograph can show
 * the roof, the siding and the deck at once, and the call does not know which
 * until it has looked.
 */
export function photoPermitContext(permits: PermitRecord[] | undefined): string {
  if (!permits || permits.length === 0) return '';

  const thisYear = new Date().getFullYear();
  const lines = permits.map((p) => {
    const year = p.issueDate ? new Date(p.issueDate).getFullYear() : null;
    const age = year ? ` — ${thisYear - year} years ago` : '';
    const value = p.jobValue ? `, declared value $${p.jobValue.toLocaleString()}` : '';
    return `- ${p.issueDate ?? 'date unknown'}${age}: ${p.description}${value}`;
  });

  return (
    `\n\n## Permit records for this property (${permits.length})\n\n` +
    `${lines.join('\n')}\n\n` +
    'These are facts about the house. Do not estimate the age of anything a ' +
    'permit covers. If what you see conflicts with the record, report the conflict.'
  );
}

/**
 * System prompt for the editor that runs once after the photo pass.
 *
 * Text only. Its whole job is the one rubric rule a per-photo call cannot
 * apply: say each thing once.
 */
export const EDITOR_SYSTEM_PROMPT = `You are the editor of a property report for Inzly.

The findings you are given were written one photograph at a time, by analysts who could not see each other's work. The same thing is therefore often reported from several photographs: the same granite counters from two angles, the same deck from the yard and from above, the same hardwood floor in every room it runs through.

A working real estate agent reviewing these reports is explicit about what he wants: each thing said once, on the photograph that shows it best, and silence on the other photographs of it. His notes read "no new warnings or insights — deck called out in photo 31".

Your job is to find the repeats.

- Two findings are the same thing when they describe the same physical item, surface, system or fact about the house. A material or system that continues through the house — one flooring run, one window type, one siding, one roof — is one thing however many rooms or angles show it.
- Different items of the same kind are NOT the same thing: the primary bathroom's shower and the hall bathroom's tub, the kitchen range and the basement stove, two different fences.
- Findings in different categories about the same object are not repeats when they say different things (a range's brand under appliances, the missing vent hood above it under ventilation).
- Of a set of repeats, keep one: prefer higher confidence, then the more specific observation, then the earlier photograph. List each of the others as a duplicate of the one you kept.
- Exception: a later view that CONFIRMS a defect (severity warning or critical) and shows something the first view did not is worth keeping. Leave it in.
- When unsure whether two findings are the same thing, leave both in. Removing a real finding is worse than leaving a repeat.

Return a JSON object: { "duplicates": [ { "id": "the finding to remove", "of": "the finding it repeats, which stays" } ] }. Use the ids exactly as given. An empty list is a correct answer.`;
