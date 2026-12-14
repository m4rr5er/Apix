import { ct } from "../companyCopy";
import { cropSquare } from "../roomAppearance";

/** Decode locally, normalize orientation and discard metadata before storing the thumbnail. */
export async function makeThumbnail(file: File, size = 256) {
	if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
		throw new Error(ct("请选择 10 MB 以内的 PNG、JPG 或 WebP 图片"));
	}
	const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
	try {
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = size;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error();
		ctx.imageSmoothingQuality = "high";
		ctx.drawImage(bitmap, ...cropSquare(bitmap.width, bitmap.height), 0, 0, size, size);
		return canvas.toDataURL("image/png");
	} finally {
		bitmap.close();
	}
}
