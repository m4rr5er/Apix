import type { ReactNode } from "react";
import { MIcon } from "../MIcon";
import "./controls.css";

/** Unified field chrome for text inputs inside staff dialogs and forms. */
export function InputShell({ icon, children, className = "" }: { icon?: string; children: ReactNode; className?: string }) {
	return (
		<span className={`ax-input${className ? " " + className : ""}`}>
			{icon && (
				<span className="ax-input-icon">
					<MIcon name={icon} size={16} />
				</span>
			)}
			{children}
		</span>
	);
}
