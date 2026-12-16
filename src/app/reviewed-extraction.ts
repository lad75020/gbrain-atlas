import type { MalformedReport } from './models';
import type { HealthCheck } from './operations-health';

export function reviewedExtractionChecks(
  health: HealthCheck | undefined, review: MalformedReport | 'unavailable' | null,
): HealthCheck[] {
  if (!review || (review !== 'unavailable' && health?.at && review.at && health.at > review.at)) {
    return health ? [health] : [];
  }
  const checks: HealthCheck[] = [];
  // Retain independently reported failures without repeating the stale malformed count.
  const otherFailures = (health?.count ?? 0) - (health?.counts?.['malformed'] ?? 0);
  if (otherFailures > 0) {
    checks.push({ state: 'danger', message: health?.malformedLowerBound
      ? 'Other or unclassified item-level extraction failures in the health report.'
      : 'Other item-level extraction failures in the health report.', count: otherFailures, at: health?.at });
  }
  if (review === 'unavailable') {
    checks.push({ state: 'unknown', message: 'Malformed extraction count could not be refreshed.' });
    return checks;
  }
  const malformed = review.items.length;
  checks.push({
    state: malformed > 0 ? 'danger' : review.incomplete ? 'unknown' : 'healthy',
    message: review.incomplete && malformed === 0
      ? 'No retained malformed items to display; the report is incomplete.'
      : 'Malformed extraction items in the latest review.',
    counts: { malformed }, malformedLowerBound: review.incomplete && malformed > 0,
    at: review.at ?? undefined,
  });
  return checks;
}

export function hasReviewableMalformed(
  checks: HealthCheck[], healthAfterReadFailure?: HealthCheck,
): boolean {
  const sources = healthAfterReadFailure ? [...checks, healthAfterReadFailure] : checks;
  return sources.some(check => {
    const count = check.counts?.['malformed'];
    return typeof count === 'number' && Number.isSafeInteger(count) && count > 0;
  });
}
