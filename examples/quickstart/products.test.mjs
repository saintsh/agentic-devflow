import assert from 'node:assert/strict';
import test from 'node:test';
import { getProduct } from './products.mjs';

test('the API returns the advertised product', async () => {
  const response = getProduct(new Request('https://shop.example/api/products/42'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: '42', name: 'Canvas bag' });
});

test('a missing product returns 404', () => {
  const response = getProduct(new Request('https://shop.example/api/products/999'));
  assert.equal(response.status, 404);
});
