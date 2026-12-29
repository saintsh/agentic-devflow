const products = new Map([['42', { id: '42', name: 'Canvas bag' }]]);

// A small HTTP handler that can be tested without opening a port.
export function getProduct(request) {
  const route = /^\/api\/products\/(\d+)$/.exec(new URL(request.url).pathname);
  const product = route && products.get(route[1]);
  if (!product) return Response.json({ error: 'Product not found' }, { status: 404 });
  return Response.json(product);
}
