import {
  EventEnvelope,
  MLSListingResult,
  getPropertyInsightsResultRepository,
  getMLSListingRequestRepository,
  getAddressRequestRepository,
  getPermitHistoryResultRepository,
  getBonesReportResultRepository,
} from '@bones-report/shared';
import { PhotoAnalyst } from '../services/analyst.js';
import { createVisionProvider } from '../providers/index.js';

/**
 * Photos arrive with the MLS listing result, so that is what triggers analysis.
 */
export class MLSListingResultHandler {
  private readonly analyst: PhotoAnalyst;

  constructor() {
    this.analyst = new PhotoAnalyst(createVisionProvider());
  }

  async handleCreate(envelope: EventEnvelope): Promise<void> {
    const result = envelope.data as MLSListingResult;

    if (result.status !== 'completed') {
      console.log(`ℹ️ [photo-analyst] Skipping ${result.id} — status is '${result.status}'`);
      return;
    }

    const photoUrls = result.listing_data?.photo_urls ?? [];
    if (photoUrls.length === 0) {
      console.log(`ℹ️ [photo-analyst] Skipping ${result.id} — no photos in listing`);
      return;
    }

    const addressRequestId = await this.resolveAddressRequestId(result);
    if (!addressRequestId) {
      console.warn(
        `⚠️ [photo-analyst] No address request matches listing ${result.id}; cannot attach insights`,
      );
      return;
    }

    const repo = getPropertyInsightsResultRepository();

    // Events redeliver. Analysis is the most expensive thing in the pipeline,
    // so check before spending.
    const existing = await repo.findByAddressRequestId(addressRequestId);
    if (existing.some((r: { status: string }) => r.status !== 'failed')) {
      console.log(
        `ℹ️ [photo-analyst] Insights already exist for address request ${addressRequestId}, skipping`,
      );
      return;
    }

    // Permits are an optional enrichment: they sharpen findings where they
    // exist, and their absence must not block analysis.
    const permitHistory = await getPermitHistoryResultRepository()
      .getLatestForAddressRequest(addressRequestId)
      .catch(() => null);
    const permits = permitHistory?.permits ?? [];

    // Price tier drives cost ranges, so pull what the pipeline already knows
    // about the house. Optional: without it agents fall back to generic ranges.
    const report = await getBonesReportResultRepository()
      .getLatestForAddressRequest(addressRequestId)
      .catch(() => null);
    const data = (report?.report_data ?? {}) as Record<string, unknown>;
    const property = {
      address: result.listing_data.address,
      listPrice:
        typeof result.listing_data.price === 'number'
          ? result.listing_data.price
          : typeof data.estimatedValue === 'number'
            ? data.estimatedValue
            : undefined,
      yearBuilt: typeof data.yearBuilt === 'number' ? data.yearBuilt : undefined,
      beds:
        typeof data.bedrooms === 'number'
          ? data.bedrooms
          : typeof result.listing_data.bedrooms === 'number'
            ? result.listing_data.bedrooms
            : undefined,
      baths: typeof data.bathrooms === 'number' ? data.bathrooms : undefined,
      sqft: typeof data.squareFootage === 'number' ? data.squareFootage : undefined,
    };

    console.log(
      `📸 [photo-analyst] Analysing ${photoUrls.length} photos for ${result.listing_data.address}` +
        (permits.length ? ` with ${permits.length} permits on record` : ' (no permits on record)'),
    );

    try {
      // per-category is the calibrated default. per-photo is far cheaper and
      // faster but has not yet been scored against the reviewer's notes — see
      // docs/SPEED_AND_COST.md before switching it on for real traffic.
      const perPhoto = process.env.PHOTO_ANALYSIS_MODE === 'per-photo';
      const { result: insights, usage, failures } = perPhoto
        ? await this.analyst.analysePerPhoto(addressRequestId, photoUrls, { permits, property })
        : await this.analyst.analyse(addressRequestId, photoUrls, { permits, property });

      const stored = await repo.create(insights);

      const cacheRate =
        usage.cacheReadTokens + usage.inputTokens > 0
          ? Math.round(
              (usage.cacheReadTokens / (usage.cacheReadTokens + usage.inputTokens)) * 100,
            )
          : 0;

      console.log(
        `✅ [photo-analyst] ${stored.id}: ${insights.insights.length} insights across ` +
          `${insights.categories.length} categories (${insights.summary.overallCondition})`,
      );
      console.log(
        `📊 [photo-analyst] tokens in=${usage.inputTokens} out=${usage.outputTokens} ` +
          `cached=${usage.cacheReadTokens} (${cacheRate}% of input served from cache)`,
      );
      if (failures.length > 0) {
        console.warn(
          `⚠️ [photo-analyst] ${failures.length} ${perPhoto ? 'photographs' : 'categories'} failed: ${failures
            .map((f) => f.category)
            .join(', ')}`,
        );
      }
    } catch (error) {
      console.error('❌ [photo-analyst] Analysis failed:', error);
      await repo
        .create({
          address_request_id: addressRequestId,
          status: 'failed',
          photos: [],
          categories: [],
          insights: [],
          summary: {
            overallCondition: 'fair',
            headline: 'Photo analysis could not be completed.',
            counts: { critical: 0, warning: 0, info: 0, good: 0 },
            estimatedCostRange: null,
          },
          error: error instanceof Error ? error.message : 'Unknown error',
        })
        .catch((e: unknown) => console.error('❌ [photo-analyst] Could not record failure:', e));
    }
  }

  /**
   * MLS listings and address requests are joined by address today. That is
   * fragile and documented as an open question in docs/INTEGRATION.md.
   */
  private async resolveAddressRequestId(result: MLSListingResult): Promise<string | null> {
    const listingRequest = await getMLSListingRequestRepository()
      .findById(result.mls_listing_request_id)
      .catch(() => null);

    const address = listingRequest?.address ?? result.listing_data?.address;
    if (!address) return null;

    const normalised = normalise(address);
    const requests = await getAddressRequestRepository().findAll();
    const match = requests.find((r) => normalise(r.address) === normalised);

    return match?.id ?? null;
  }
}

function normalise(address: string): string {
  return address.toLowerCase().replace(/\s+/g, ' ').trim();
}
