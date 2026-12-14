import { useEffect } from "react";
import { useSetAtom } from "jotai";
import { pageAtom, settingsOpenAtom } from "../atoms";

// Older navigation entries should open the same protected modal, not a second
// write-through settings form. The current project session stays mounted.
export function SettingsPage() {
	const open = useSetAtom(settingsOpenAtom);
	const navigate = useSetAtom(pageAtom);
	useEffect(() => {
		open(true);
		navigate("sessions");
	}, [open, navigate]);
	return null;
}
