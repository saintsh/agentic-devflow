export function readiness(rec) {
    const candidate = rec.candidate;
    const current = !!candidate && candidate.revision === rec.revision;
    const live = current && !candidate.simulated && !candidate.legacy && !!candidate.manifestHash;
    const approved = !!candidate && (!candidate.needsReview || (!!candidate.reviewedAt && candidate.reviewedAttempt === candidate.attemptId));
    const checks = rec.platforms.map(p => candidate?.checks.find(c => c.platform === p));
    const rn = candidate?.origin === "signed-rn";
    const codeVerified = live && !candidate.codeCheckFailed && rec.execution === "PASSED" && !!rec.codeReview?.passed &&
        rec.codeReview.antiHackPassed && !rec.activeJob && (rn ? !!candidate.native && !!candidate.treeHash &&
        !!candidate.attemptId && !!candidate.reviewedAt && candidate.reviewedAttempt === candidate.attemptId :
        rec.codeReview.tier0GradlePassed);
    const dev = codeVerified && approved;
    const platform = candidate?.platformReview;
    const round = platform?.round;
    const device = platform?.device;
    const deviceTrusted = !device || (!!device.receiptHash && !device.problem && device.round.execution.mode === "physical" &&
        device.round.attemptId === round?.attemptId && device.round.buildReceiptHash === platform?.receiptHash);
    const trusted = round ? deviceTrusted && !!platform.receiptHash && !platform.problem && round.candidateId === candidate?.id &&
        round.manifestHash === candidate.manifestHash && round.sourceHash === candidate.sourceHash &&
        round.treeHash === candidate.treeHash && round.reqId === rec.reqId && round.revision === rec.revision &&
        round.codeReceiptHash === candidate.native?.receiptHash && round.tasks.length === checks.length :
        candidate?.origin === "signed-ci" && !candidate.native;
    const readyForQa = codeVerified && !rec.nativeRepair && trusted && !!checks.length && checks.every(c => c?.qaReady && c.build &&
        (!round || c.packageVerified && c.smokePassed && c.build.attemptId === (device?.round.deviceAttemptId ?? round.attemptId) &&
            c.build.version === candidate.id && c.build.platform === c.platform && c.build.sha256 === c.artifactSha256));
    const ui = rec.uiIssues.filter(i => i.status !== "accepted" || i.acceptedOn !== candidate?.id || i.acceptedAttempt !== candidate?.attemptId);
    const bugs = rec.qaBugs.filter(b => b.status !== "closed" || b.acceptedOn !== candidate?.id || b.acceptedAttempt !== candidate?.attemptId);
    const visual = readyForQa && checks.length > 0 && checks.every(c => c?.build && c.visualPassed);
    const tests = readyForQa && checks.length > 0 && checks.every(c => c?.status === "PASSED" && c.build) &&
        rec.testCases.length > 0 && rec.testCases.every(t => t.status === "passed");
    const pending = rec.clarifications.filter(c => c.status !== "confirmed").length;
    const uncovered = rec.testCases.filter(t => t.status === "uncovered").length;
    const gates = [
        { stage: "intake_clarify", label: "需求澄清", passed: !!rec.clarifications.length && !pending,
            detail: pending ? `还有 ${pending} 项待确认` : `需求版本 v${rec.revision}` },
        { stage: "design_contract", label: "验收契约", passed: !!rec.techDesign && !!rec.testCases.length && !uncovered,
            detail: `${rec.testCases.length} 项验收标准，${uncovered} 项缺少正式映射` +
                (candidate?.regression ? ` · ${candidate.origin === "signed-jvm" ? "独立" : "本地"} JVM 已匹配 ${candidate.regression.cases.filter(c => c.matched).length} 项` : "") },
        { stage: "kmp_dev_cr", label: "开发与代码审查", passed: dev,
            detail: rec.activeJob ? "正在执行" : candidate?.simulated ? "演示结果不计入交付" :
                !codeVerified ? rec.detail : !approved ? "等待研发审查本版代码" : rn ? "RN 复建、签名与研发批准通过" : "代码与 JVM 验证通过" },
        { stage: "ui_walkthrough", label: "视觉验收", passed: visual && !ui.length,
            detail: `${checks.filter(c => c?.visualPassed).length}/${checks.length} 端通过，${ui.length} 个走查点待处理` },
        { stage: "qa_test_bugfix", label: "构建与测试", passed: tests && !bugs.length,
            detail: `${checks.filter(c => c?.status === "PASSED").length}/${checks.length} 端通过，${bugs.length} 个缺陷待处理` },
    ];
    const rate = (success, total) => total ? Math.round(success * 100 / total) : null;
    return {
        codeVerified, readyForQa, readyForIntegration: !rec.nativeRepair && gates.every(g => g.passed),
        readyForRelease: false, released: false, gates,
        zeroDevTouchUiRatePct: live ? rate(rec.uiIssues.filter(i => i.status === "accepted" && !i.humanAssisted && i.acceptedOn === candidate.id && i.acceptedAttempt === candidate.attemptId).length, rec.uiIssues.length) : null,
        autoResolvedBugRatePct: live ? rate(rec.qaBugs.filter(b => b.status === "closed" && !b.humanAssisted && b.acceptedOn === candidate.id && b.acceptedAttempt === candidate.attemptId).length, rec.qaBugs.length) : null,
    };
}
export function workspaceOverview(requirements, role, blocker) {
    const inbox = [];
    const roleCounts = { pm: 0, designer: 0, qa: 0, rd: 0 };
    const metrics = { total: 0, ready: 0, withoutRd: 0, interventions: 0 };
    for (const r of requirements) {
        const rc = r.candidate;
        if (rc?.legacy)
            continue;
        if (r.liveStarted && !rc?.simulated) {
            metrics.total++;
            metrics.interventions += r.interventions.length;
            if (readiness(r).readyForIntegration) {
                metrics.ready++;
                if (!r.interventions.length && !r.uiIssues.some(i => i.humanAssisted) && !r.qaBugs.some(b => b.humanAssisted)) {
                    metrics.withoutRd++;
                }
            }
        }
        const add = (targetRole, kind, ref, badge, title, subtitle) => {
            roleCounts[targetRole]++;
            if (role !== "all" && role !== targetRole)
                return;
            inbox.push({
                id: [r.reqId, kind, ref].join("-"), reqId: r.reqId, reqTitle: r.title,
                targetRole, kind, itemRefId: ref, title, subtitle,
                badge: rc?.simulated ? "演示 · " + badge : badge,
                priority: targetRole === "rd" ? "high" : "normal", createdAt: r.updatedAt,
            });
        };
        for (const target of ["pm", "designer"]) {
            const pending = r.clarifications.filter(c => c.status === "pending" && (c.category === "figma_token") === (target === "designer"));
            if (pending.length)
                add(target, "clarification_needed", pending[0].id, "需求澄清", `${pending.length} 个待确认事项`, pending[0].question);
        }
        if (!r.techDesign || r.activeJob)
            continue;
        if (r.automation && !rc?.simulated && rc?.origin !== "signed-ci") {
            const reason = blocker?.(r);
            if (reason)
                add("rd", "dev_needed", r.reqId, "任务阻塞", r.title, reason);
            continue;
        }
        if (!rc) {
            add("rd", "dev_needed", r.reqId, "开发任务", r.title, r.detail);
            continue;
        }
        if (rc.needsReview && !rc.reviewedAt) {
            add("rd", "rd_pr_review", rc.id, "代码审查", "审查 " + rc.id, r.title);
        }
        if (!r.uiIssues.length && !rc.checks.every(c => c.visualPassed)) {
            add("designer", "visual_review", rc.id, "首次走查", r.title, "查看设计与视觉验证状态 · " + rc.id);
        }
        if (!r.qaBugs.length && !rc.checks.every(c => c.status === "PASSED")) {
            add("qa", "qa_review", rc.id, "平台验收", r.title, "核验候选版本的构建与测试报告 · " + rc.id);
        }
        for (const issue of r.uiIssues) {
            if (issue.status === "ready_for_designer")
                add("designer", "ui_verify_ready", issue.issueId, "视觉复核", issue.note, issue.humanSummary);
            if (issue.status === "escalated_l2")
                add("rd", "rd_ui_escalation", issue.issueId, "走查接管", issue.note, issue.humanSummary);
        }
        for (const bug of r.qaBugs) {
            if (bug.status === "ready_for_qa")
                add("qa", "bug_verify_ready", bug.bugId, "缺陷复测", bug.title, bug.humanSummary);
            if (bug.status === "escalated_l2")
                add("rd", "rd_l2_escalation", bug.bugId, "缺陷接管", bug.title, bug.humanSummary);
        }
    }
    const identify = (r) => ({ reqId: r.reqId, reqTitle: r.title });
    return {
        roleCounts, inbox, metrics,
        allUiIssues: requirements.flatMap(r => r.uiIssues.map(i => ({ ...i, ...identify(r) }))),
        allQaBugs: requirements.flatMap(r => r.qaBugs.map(b => ({ ...b, ...identify(r) }))),
        previewBuilds: requirements.flatMap(r => {
            const ready = readiness(r);
            const rc = r.candidate;
            return rc && (rc.platformReview ? ready.readyForQa : ready.codeVerified && rc.origin === "signed-ci") ?
                rc.checks.flatMap(c => c.qaReady && c.build ? [c.build] : []) : [];
        }),
    };
}
