/** Run with: npm test */
import assert from 'node:assert/strict';
import { BUILD_EPOCH, OLD_AFTER_DAYS, copyAge } from '../src/age.js';

const built = Date.UTC(2027, 0, 2) / 1000;
const after = (days: number) => built * 1000 + days * 86_400_000;

assert.deepEqual(copyAge(built, after(0)), { old: false, builtAt: '2027-01-02T00:00:00.000Z' });
assert.equal(copyAge(built, after(OLD_AFTER_DAYS)).old, false);
assert.equal(copyAge(built, after(OLD_AFTER_DAYS) + 1).old, true);
// A computer clock set before the build is not a reason to warn.
assert.equal(copyAge(built, after(-400)).old, false);
// Development builds carry no date and never warn.
assert.deepEqual(copyAge(null, after(9999)), { old: false, builtAt: null });
assert.equal(BUILD_EPOCH, null);
console.log('age tests passed');
