import assert from 'node:assert/strict';
import test from 'node:test';
import { productRoute } from './links.mjs';

test('a campaign link opens the advertised product', () => {
  assert.deepEqual(productRoute('store://product/42?source=email'), { screen: 'Product', id: '42' });
});

test('unrecognized links stay on the current screen', () => {
  for (const input of ['?', 'store://product/', 'store://product/42/delete', 'https://product/42']) {
    assert.equal(productRoute(input), null);
  }
});
