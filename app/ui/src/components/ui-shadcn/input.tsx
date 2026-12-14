import type { ComponentProps } from "react";

/** Shared input for v2, using the same data-slot and size contract as the desktop controls. */
export function Input({ size = "default", ...props }: Omit<ComponentProps<"input">, "size"> & { size?: "default" | "sm" }) {
	return <input data-slot="input" data-size={size} {...props} />;
}
