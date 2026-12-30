/** A small `expect` on top of node:assert, so the tests run with `node --test` and nothing to install. */
import assert from 'node:assert/strict';
export { describe, it, before as beforeAll, after as afterAll } from 'node:test';

/** Plain copy without class prototypes and undefined fields, for structural comparison. */
const plain = (v) => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);

function matches(actual, expected) {
  if (expected && typeof expected === 'object') {
    return actual && typeof actual === 'object' && Object.keys(expected).every((k) => matches(actual[k], expected[k]));
  }
  return Object.is(actual, expected);
}

export function expect(actual) {
  return {
    toBe: (expected) => assert.equal(actual, expected),
    toEqual: (expected) => assert.deepEqual(plain(actual), plain(expected)),
    toMatchObject: (expected) => assert.ok(matches(actual, expected), `${JSON.stringify(actual)} does not match ${JSON.stringify(expected)}`),
    toBeUndefined: () => assert.equal(actual, undefined),
    toBeLessThan: (n) => assert.ok(actual < n, `${actual} is not less than ${n}`),
  };
}
