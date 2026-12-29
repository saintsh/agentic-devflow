// The checkout exercise is isolated from imported runs and never persisted.
export const tickets = [
  { id: 'BUG-201', role: ['QA', 'QA 测试'], platform: 'Android',
    title: ['Stale coupon message', '切换优惠券后旧提示仍然显示'],
    how: ['Apply an expired coupon, then a valid one. The error should disappear and the new total should remain.', '先选一张过期券，再选有效券。确认旧提示消失，新的优惠金额保持正确。'] },
  { id: 'UI-101', role: ['Design', '设计'], platform: 'HarmonyOS',
    title: ['Title wraps past two lines', '大字体下标题超出两行'],
    how: ['Compare the checkout title at 1.3× text size in light mode. Verify two lines and check the card corners.', '在浅色主题下将字号调到 1.3 倍。对照结算页标题是否超过两行，并复核卡片圆角。'] },
  { id: 'BUG-202', role: ['Engineering', '研发'], platform: 'HarmonyOS',
    title: ['Payment callback timed out', '支付鉴权回调超时'],
    how: ['Take ownership of the timeout. Deliver a simulated replacement build to see why previous approvals need a fresh review.', '接管支付超时问题。交付一份模拟的新构建，观察旧版已通过的项目如何重新进入待办。'] },
];

export function newReview() {
  return { build: 1, states: ['pending', 'pending', 'blocked'], history: [] };
}

export function actions(review, i) {
  switch (review.states[i]) {
    case 'pending': return ['approve', 'return'];
    case 'blocked': case 'returned': return ['take'];
    case 'owned': return ['replace'];
    default: return [];
  }
}

export function transition(review, i, action) {
  if (!actions(review, i).includes(action)) throw new Error('Invalid demo transition');
  const history = [{ build: review.build, ticket: tickets[i].id, action }, ...review.history];
  if (action === 'replace') {
    const states = review.states.map((s, n) => {
      if (n === 2) return n === i ? 'fixed' : s;
      return n === i || s === 'approved' ? 'pending' : s;
    });
    return { build: review.build + 1, states, history };
  }
  const states = [...review.states];
  states[i] = { approve: 'approved', return: 'returned', take: 'owned' }[action];
  return { build: review.build, states, history };
}
