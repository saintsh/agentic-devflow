import { randomUUID } from 'node:crypto';
const now = () => new Date().toISOString();
export function comment(role, content) {
    const names = { ai: "ClientAgentOS AI", pm: "产品经理", designer: "UI 设计师", qa: "QA 工程师", rd: "客户端研发" };
    return { id: randomUUID(), authorRole: role, authorName: names[role], content, timestamp: now() };
}
export function seed(store) {
    const platforms = ['android', 'ios', 'harmonyos'];
    const primaryVisualPlatform = 'harmonyos';
    const primaryBugPlatform = 'android';
    const secondaryBugPlatform = 'harmonyos';
    const id = "REQ-CHECKOUT";
    store.createRequirement({
        title: "三端结算页优惠券叠加与防重提交",
        targetModule: "shared/checkout",
        platforms,
        prdMarkdown: "抵扣不能超过商品金额，切换优惠券清除历史错误，重复点击仅提交一次。适配深色和大字体。",
    }, id);
    store.confirmClarifications(id);
    store.mutate(id, rec => {
        rec.execution = "SIMULATED";
        rec.detail = "示例数据，未执行真实构建";
        rec.codeReview = {
            linkedRunId: "demo-checkout", driverUsed: "mock", passed: false,
            antiHackPassed: false, tier0GradlePassed: false, changedFiles: [], unifiedDiff: "", comments: [],
        };
        rec.candidate = {
            id: id + "-v1-rc1", revision: 1, runId: "demo-checkout", sourceHash: "", simulated: true,
            needsReview: false, createdAt: now(),
            checks: rec.platforms.map(platform => ({ platform, status: "SIMULATED", detail: rec.detail })),
        };
        rec.sequence = 1;
        const note = "鸿蒙大字体下标题超出两行，卡片圆角偏小。";
        rec.uiIssues.push({
            issueId: "UI-101", platform: primaryVisualPlatform, theme: "light", fontScale: 1.3, pinX: 48, pinY: 34,
            note, humanSummary: rec.detail, status: "ready_for_designer", iterations: 1,
            comments: [comment("designer", note), comment("ai", rec.detail)], createdAt: now(),
        });
        for (const [bugId, title, platform] of [
            ["BUG-201", "切换优惠券后旧提示仍然显示", primaryBugPlatform],
            ["BUG-202", "支付鉴权回调超时，需研发排查", secondaryBugPlatform],
        ]) {
            const blocked = bugId === "BUG-202";
            rec.qaBugs.push({
                bugId, title, description: title, platform, severity: blocked ? "P0" : "P1", iterations: 1,
                status: blocked ? "escalated_l2" : "ready_for_qa", reproTransition: "NONE",
                humanSummary: rec.detail, comments: [comment("qa", title), comment("ai", rec.detail)], createdAt: now(),
            });
        }
    });
    store.createRequirement({
        title: "会员中心积分抵扣与三端账单明细",
        targetModule: "shared/member",
        platforms,
        prdMarkdown: "展示积分余额，切换积分抵扣。账单列表支持弱网重试与空状态。",
    });
}
