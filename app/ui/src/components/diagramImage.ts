/** Shared SVG → PNG export helpers for diagram, diagram-design and Mermaid blocks. */
function parseSize(svg: string): { w: number; h: number } {
	const width = /\bwidth="([\d.]+)(?:px)?"/.exec(svg);
	const height = /\bheight="([\d.]+)(?:px)?"/.exec(svg);
	if (width && height) return { w: Math.max(1, +width[1]), h: Math.max(1, +height[1]) };
	const box = /\bviewBox="[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)"/.exec(svg);
	if (box) return { w: Math.max(1, +box[1]), h: Math.max(1, +box[2]) };
	return { w: 800, h: 600 };
}

function standalone(svg: string): string {
	if (/<svg[^>]*\bxmlns=/.test(svg)) return svg;
	return svg.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
}

export async function svgToPngBlob(svg: string, background: string): Promise<Blob | null> {
	try {
		const markup = standalone(svg);
		const { w, h } = parseSize(markup);
		const blob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		try {
			const img = new Image();
			await new Promise<void>((resolve, reject) => {
				img.onload = () => resolve();
				img.onerror = () => reject(new Error("decode"));
				img.src = url;
			});
			const scale = 2;
			const canvas = document.createElement("canvas");
			canvas.width = Math.max(1, Math.round(w * scale));
			canvas.height = Math.max(1, Math.round(h * scale));
			const ctx = canvas.getContext("2d");
			if (!ctx) return null;
			ctx.fillStyle = background;
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
			return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
		} finally {
			URL.revokeObjectURL(url);
		}
	} catch {
		return null;
	}
}

export async function copySvgImage(svg: string, background: string): Promise<boolean> {
	const png = await svgToPngBlob(svg, background);
	if (!png) return false;
	try {
		await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
		return true;
	} catch {
		return false;
	}
}

export async function saveSvgImage(svg: string, background: string, filename = "apix-diagram.png"): Promise<boolean> {
	const png = await svgToPngBlob(svg, background);
	if (!png) return false;
	const url = URL.createObjectURL(png);
	try {
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = filename;
		anchor.rel = "noopener";
		anchor.click();
		return true;
	} finally {
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
}