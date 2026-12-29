import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkout } from './route.mjs';

test('full cart continues to checkout', () => assert.equal(checkout(['shirt']), 'checkout'));
test('empty cart redirects to the store', () => assert.equal(checkout([]), 'store'));
