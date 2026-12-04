import { useSetAtom } from "jotai";
import { NotebookPen } from "lucide-react";
import { docsOpenAtom } from "../../atoms/docs-atoms";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui-shadcn/tooltip";

export function DocsDockButton() {
	const setOpen = useSetAtom(docsOpenAtom);
	return (
		<Tooltip delayDuration={300}>
			<TooltipTrigger asChild>
				<Button type="button" variant="ghost" className="size-full rounded-full text-muted-foreground hover:bg-bg-hover hover:text-foreground" aria-label={t("docs.title")} onClick={() => setOpen(true)}>
					<NotebookPen className="size-4" />
				</Button>
			</TooltipTrigger>
			<TooltipContent side="right" sideOffset={6}>
				{t("docs.title")}
			</TooltipContent>
		</Tooltip>
	);
}
