import { z } from 'zod';
import {
  INSIGHT_CATEGORIES,
  ConfidenceSchema,
  CostEstimateSchema,
  EvidenceRegionSchema,
  InsightCategorySchema,
  InsightSeveritySchema,
} from '@bones-report/shared';

/** One finding as the per-photo pass returns it: flat, because the photo is known. */
export const PhotoPassFindingSchema = z.object({
  category: InsightCategorySchema,
  title: z.string().min(1).max(80),
  description: z.string().min(1),
  severity: InsightSeveritySchema,
  confidence: ConfidenceSchema,
  costEstimate: CostEstimateSchema.nullish(),
  recommendedAction: z.string().optional(),
  observed: z.string().min(1),
  inference: z.string().optional(),
  region: EvidenceRegionSchema.nullish(),
});

export type PhotoPassFinding = z.infer<typeof PhotoPassFindingSchema>;

export interface PhotoPassResult {
  scene: string;
  visible: Array<(typeof INSIGHT_CATEGORIES)[number]>;
  insights: PhotoPassFinding[];
  /** Findings the model returned that failed validation and were discarded. */
  discarded: number;
}

/**
 * Validate finding by finding rather than all-or-nothing.
 *
 * One malformed cost on one finding should cost that finding its cost, not
 * cost the photograph its other two findings — a cheaper model makes small
 * shape errors more often, and a whole-photo rejection turns each into a
 * missing marker in the app.
 */
export function parsePhotoPassResult(raw: unknown): PhotoPassResult {
  const top = z
    .object({
      scene: z.string().catch(''),
      visible: z.array(z.unknown()).catch([]),
      insights: z.array(z.unknown()).catch([]),
    })
    .parse(raw);

  const insights: PhotoPassFinding[] = [];
  let discarded = 0;

  for (const candidate of top.insights) {
    const tidied = tidy(candidate);
    const parsed = PhotoPassFindingSchema.safeParse(tidied);
    if (parsed.success) {
      insights.push(parsed.data);
      continue;
    }
    const withoutExtras = PhotoPassFindingSchema.safeParse({
      ...(tidied as object),
      costEstimate: null,
      region: null,
    });
    if (withoutExtras.success) insights.push(withoutExtras.data);
    else discarded += 1;
  }

  return {
    scene: top.scene.trim().slice(0, 60),
    visible: top.visible.filter((c): c is PhotoPassResult['visible'][number] =>
      (INSIGHT_CATEGORIES as readonly unknown[]).includes(c),
    ),
    insights,
    discarded,
  };
}

function tidy(candidate: unknown): unknown {
  if (!candidate || typeof candidate !== 'object') return candidate;
  const finding = { ...(candidate as Record<string, unknown>) };
  if (typeof finding.title === 'string' && finding.title.length > 80) {
    finding.title = `${finding.title.slice(0, 79).trimEnd()}…`;
  }
  return finding;
}

/** JSON Schema handed to the model. Keep aligned with PhotoPassFindingSchema. */
export const PHOTO_PASS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scene', 'visible', 'insights'],
  properties: {
    scene: { type: 'string' },
    visible: { type: 'array', items: { type: 'string', enum: [...INSIGHT_CATEGORIES] } },
    insights: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['category', 'title', 'description', 'severity', 'confidence', 'observed'],
        properties: {
          category: { type: 'string', enum: [...INSIGHT_CATEGORIES] },
          title: { type: 'string' },
          description: { type: 'string' },
          severity: { type: 'string', enum: ['critical', 'warning', 'info', 'good'] },
          confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
          costEstimate: {
            type: ['object', 'null'],
            additionalProperties: false,
            required: ['low', 'high', 'unit'],
            properties: {
              low: { type: 'number' },
              high: { type: 'number' },
              unit: {
                type: 'string',
                enum: ['total', 'per_sq_ft', 'per_linear_ft', 'per_unit', 'per_opening'],
              },
              quantity: { type: ['number', 'null'] },
              currency: { type: 'string' },
              basis: { type: 'string' },
            },
          },
          recommendedAction: { type: 'string' },
          observed: { type: 'string' },
          inference: { type: 'string' },
          region: {
            type: ['object', 'null'],
            additionalProperties: false,
            required: ['x', 'y', 'width', 'height'],
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
            },
          },
        },
      },
    },
  },
} as const;

export const EditorResponseSchema = z.object({
  duplicates: z.array(z.object({ id: z.string(), of: z.string() })).catch([]),
});

export const EDITOR_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['duplicates'],
  properties: {
    duplicates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'of'],
        properties: { id: { type: 'string' }, of: { type: 'string' } },
      },
    },
  },
} as const;
