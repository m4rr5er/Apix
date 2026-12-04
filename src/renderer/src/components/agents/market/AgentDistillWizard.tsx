import { useState } from "react";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import type { AgentModelRef } from "../../../../../shared/types/agentProfile";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { showNotice } from "../../../utils/notice";
import { Button } from "../../ui-shadcn/button";
import { Label } from "../../ui-shadcn/label";
import { Textarea } from "../../ui-shadcn/textarea";

export type DistillDraft = { name: string; icon: string; description: string; systemPrompt: string };
type DistillResult = { ok: true; draft: DistillDraft } | { ok: false; errorKind: string; message: string };

interface AgentDistillWizardProps {
	/** 蒸馏用的模型：跟随编辑器里已选的模型；未选时按钮置灰并提示先选模型。 */
	model: AgentModelRef | undefined;
	/** 蒸馏成功回填编辑器字段。 */
	onDraft: (draft: DistillDraft) => void;
}

type I18nKey = Parameters<typeof t>[0];

const QUESTIONS: { key: "mission" | "example" | "decisionStyle" | "outputRules"; labelKey: I18nKey; hintKey: I18nKey; rows: number }[] = [
	{ key: "mission", labelKey: "agentMarket.distillMission", hintKey: "agentMarket.distillMissionHint", rows: 2 },
	{ key: "example", labelKey: "agentMarket.distillExample", hintKey: "agentMarket.distillExampleHint", rows: 2 },
	{ key: "decisionStyle", labelKey: "agentMarket.distillDecision", hintKey: "agentMarket.distillDecisionHint", rows: 2 },
	{ key: "outputRules", labelKey: "agentMarket.distillOutput", hintKey: "agentMarket.distillOutputHint", rows: 2 },
];

/**
 * 造蚁蒸馏向导（nuwa 方法论）：四个问题 → 模型蒸馏出名字/图标/简介/角色设定草稿。
 * 折叠在编辑器顶部，生成结果只是草稿——用户可在表单里继续改，保存才生效。
 */
export function AgentDistillWizard({ model, onDraft }: AgentDistillWizardProps) {
	const [open, setOpen] = useState(false);
	const [answers, setAnswers] = useState({ mission: "", example: "", decisionStyle: "", outputRules: "" });
	const [running, setRunning] = useState(false);

	const canRun = !running && model !== undefined && (answers.mission.trim().length > 0 || answers.example.trim().length > 0);

	const run = async () => {
		if (!model) {
			showNotice(t("agentMarket.distillNeedModel"), 2500, "warning");
			return;
		}
		setRunning(true);
		try {
			const result = (await desktopApi.agentProfiles.distill({ answers, model })) as DistillResult;
			if (result.ok) {
				onDraft(result.draft);
				showNotice(t("agentMarket.distillDone"), 2500, "info");
			} else {
				showNotice(t("agentMarket.distillFailed"), 3000, "error");
			}
		} catch {
			showNotice(t("agentMarket.distillFailed"), 3000, "error");
		} finally {
			setRunning(false);
		}
	};

	return (
		<div className="rounded-lg border border-purple-500/30 bg-purple-500/5">
			<button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left" onClick={() => setOpen((v) => !v)}>
				{open ? <ChevronDown className="size-3.5 text-purple-500" /> : <ChevronRight className="size-3.5 text-purple-500" />}
				<Sparkles className="size-3.5 text-purple-500" aria-hidden="true" />
				<span className="text-xs font-medium text-purple-600 dark:text-purple-400">{t("agentMarket.distillTitle")}</span>
				<span className="text-micro text-muted-foreground">{t("agentMarket.distillSubtitle")}</span>
			</button>
			{open && (
				<div className="flex flex-col gap-3 border-t border-purple-500/20 px-3 py-3">
					{QUESTIONS.map((q) => (
						<div key={q.key} className="flex flex-col gap-1">
							<Label className="text-xs font-medium">{t(q.labelKey)}</Label>
							<Textarea value={answers[q.key]} onChange={(event) => setAnswers((prev) => ({ ...prev, [q.key]: event.target.value }))} placeholder={t(q.hintKey)} rows={q.rows} maxLength={2000} className="resize-none text-xs" />
						</div>
					))}
					<div className="flex items-center justify-between gap-2">
						<p className="text-micro leading-snug text-muted-foreground">{model ? t("agentMarket.distillModelReady") : t("agentMarket.distillNeedModel")}</p>
						<Button type="button" size="sm" className="h-8 text-xs" disabled={!canRun} loading={running} onClick={() => void run()}>
							{t("agentMarket.distillRun")}
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}
