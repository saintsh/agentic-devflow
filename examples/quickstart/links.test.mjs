import assert from 'node:assert/strict';
import test from 'node:test';
import { productRoute } from './links.mjs';

test('web and app links open the same product', () => {
  for (const link of ['https://shop.example/products/42', 'store://product/42?source=email']) {
    assert.deepEqual(productRoute(link), { screen: 'Product', id: '42' });
  }
});

test('unrecognized links stay on the current screen', () => {
  for (const input of ['?', 'store://product/', 'store://product/42/delete', 'https://product/42',
    'https://other.example/products/42', 'https://shop.example/products/42/delete']) {
    assert.equal(productRoute(input), null);
  }
});
