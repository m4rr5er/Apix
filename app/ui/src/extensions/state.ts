import { createContext, useContext } from "react";
import type { Employee } from "../company";
import type { ArsenalSkill } from "../bridge";
import type { Channels, Service, Report } from "./api";
export interface CenterData {
	skills: ArsenalSkill[];
	people: Employee[];
	servers: Service[];
	channels: Channels;
	reports: Record<string, Report>;
	reload: () => void;
	notify: (text: string) => void;
	setReports: (value: Record<string, Report>) => void;
	errors: string[];
}
export const Center = createContext<CenterData | null>(null);
export function useCenter() {
	const ctx = useContext(Center);
	if (!ctx) throw Error("Extension center not mounted");
	return ctx;
}
