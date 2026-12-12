import { Extension, Mark, Node, type Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";

/** Only self-contained bitmap images belong to local notebooks. */
const Picture = Node.create({
	name: "picture",
	group: "block",
	atom: true,
	draggable: true,
	addAttributes() {
		return { src: { default: "" }, alt: { default: "" }, class: { default: "" } };
	},
	parseHTML() {
		return [{ tag: "img", getAttrs: (e) => (/^data:image\/(png|jpeg|webp);base64,/.test(e.getAttribute("src") ?? "") ? {} : false) }];
	},
	renderHTML({ node }) {
		return ["img", { src: node.attrs.src, alt: node.attrs.alt, class: node.attrs.class === "cover" ? "cover" : "" }];
	},
});
function ink(name: string, property: "color" | "backgroundColor") {
	return Mark.create({
		name,
		addAttributes() {
			return { value: { default: "", parseHTML: (e: HTMLElement) => e.style[property] } };
		},
		parseHTML() {
			return [{ tag: `span[data-${name}]` }];
		},
		renderHTML({ mark }) {
			return ["span", { ["data-" + name]: "1", style: `${property === "color" ? "color" : "background-color"}:${mark.attrs.value}` }, 0];
		},
	});
}
const Align = Extension.create({
	name: "align",
	addGlobalAttributes() {
		return [
			{
				types: ["paragraph", "heading"],
				attributes: {
					textAlign: {
						default: "left",
						parseHTML: (e: HTMLElement) => e.style.textAlign || "left",
						renderHTML: (a) => (["center", "right"].includes(a.textAlign) ? { style: `text-align:${a.textAlign}` } : {}),
					},
				},
			},
		];
	},
});
export function extensions(placeholder: string) {
	return [
		StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false, defaultProtocol: "https" } }),
		TaskList,
		TaskItem.configure({ nested: true }),
		TableKit.configure({ table: { resizable: false } }),
		Picture,
		ink("ink", "color"),
		ink("tint", "backgroundColor"),
		Align,
		Placeholder.configure({ placeholder, showOnlyWhenEditable: true }),
	];
}

export async function insertPicture(editor: Editor, file: File, t: (key: string) => string) {
	if (file.size > 10 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(file.type)) throw Error(t("请选择 10 MB 以内的 PNG、JPG 或 WebP 图片"));
	const bitmap = await createImageBitmap(file);
	try {
		if (editor.isDestroyed || !editor.isEditable) return;
		const canvas = document.createElement("canvas");
		const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
		canvas.width = Math.max(1, bitmap.width * scale);
		canvas.height = Math.max(1, bitmap.height * scale);
		const ctx = canvas.getContext("2d");
		if (!ctx) throw Error(t("无法读取图片，请换一张重试"));
		ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const src = canvas.toDataURL(file.type === "image/png" ? "image/png" : "image/jpeg", 0.87);
		editor
			.chain()
			.focus()
			.insertContent({ type: "picture", attrs: { src, alt: file.name } })
			.run();
	} finally {
		bitmap.close();
	}
}

/** Serialize from the editor schema rather than interpolating stored HTML or a raw title. */
export function exportDocument(editor: Editor, title: string, ext: "html" | "txt") {
	if (ext === "txt") return title + "\n\n" + editor.getText();
	const header = document.createElement("h1");
	header.textContent = title;
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>body{max-width:840px;margin:48px auto;font:16px/1.85 system-ui;padding:20px;overflow-wrap:anywhere}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid;padding:8px}blockquote{border-left:3px solid;padding-left:16px}pre{white-space:pre-wrap}</style></head><body>${header.outerHTML}${editor.getHTML()}</body></html>`;
}
