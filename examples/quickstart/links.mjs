// A storefront shares product IDs across web links and app deep links.
export function productRoute(link) {
  if (!URL.canParse(link)) return null;
  const url = new URL(link);
  if (url.username || url.password) return null;
  const web = url.origin === 'https://shop.example';
  const app = url.protocol === 'store:' && url.host === 'product';
  if (!web && !app) return null;
  const match = web ? /^\/products\/(\d+)$/.exec(url.pathname) : /^\/(\d+)$/.exec(url.pathname);
  return match ? { screen: 'Product', id: match[1] } : null;
}
