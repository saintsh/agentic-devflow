// The empty cart intentionally takes the wrong route in this failure fixture.
export const checkout = items => items.length ? 'checkout' : 'checkout';
