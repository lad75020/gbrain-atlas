import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewedExtractionChecks } from './reviewed-extraction.ts';

const at = '2026-12-14T23:20:00.000Z';
const health = { state: 'danger', message: 'Old health snapshot', count: 1, counts: { malformed: 1 }, at };
const report = { at, incomplete: false, items: [] };

test('review replaces a stale malformed warning with the modal count, including zero', () => {
  const [check] = reviewedExtractionChecks(health, report);
  assert.equal(check.state, 'healthy');
  assert.deepEqual(check.counts, { malformed: 0 });
  assert.equal(check.count, undefined);
  const [retained] = reviewedExtractionChecks(health, { ...report, incomplete: true, items: [{ target: null }] });
  assert.deepEqual(retained.counts, { malformed: 1 });
  assert.equal(retained.malformedLowerBound, true);
});

test('incomplete or failed reviews do not assert the brain is healthy', () => {
  assert.equal(reviewedExtractionChecks(health, { ...report, at: null, incomplete: true })[0].state, 'unknown');
  const [failed] = reviewedExtractionChecks(health, 'unavailable');
  assert.equal(failed.state, 'unknown');
  assert.equal(failed.counts, undefined);
});

test('other failures remain visible and newer drain health takes precedence', () => {
  const [other, malformed] = reviewedExtractionChecks({ ...health, count: 3 }, report);
  assert.equal(other.count, 2);
  assert.equal(malformed.counts.malformed, 0);
  const newer = { ...health, at: '2026-12-15T00:00:00.000Z' };
  assert.deepEqual(reviewedExtractionChecks(newer, report), [newer]);
});
