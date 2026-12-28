// A pure routing function suitable for a mobile app's link handler.
export function productRoute(link) {
  if (!URL.canParse(link)) return null;
  const url = new URL(link);
  if (url.protocol !== 'store:' || url.host !== 'product' || url.username || url.password) return null;
  const match = /^\/(\d+)$/.exec(url.pathname);
  return match ? { screen: 'Product', id: match[1] } : null;
}
