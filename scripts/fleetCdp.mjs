// 舰队 CDP 驱动（开发态专用）：经 remote-debugging-port 驱动渲染层。
// 用法: node scripts/fleetCdp.mjs <command> [args]
// 前置: dev 实例以 Apix_CDP_PORT=9222 启动（WSL 需 WSLENV=Apix_CDP_PORT 透传）。
// 分层：API 直达（desktopApi 调用，链路真实但跳过表单）+ DOM 层（真实点击，UX 验证用）。
import http from "node:http";
import { readFileSync } from "node:fs";

const PORT = process.env.CDP_PORT ?? "9222";

function httpJson(path) {
	return new Promise((resolve, reject) => {
		const req = http.request({ host: "127.0.0.1", port: PORT, path, method: "GET" }, (res) => {
			let buf = "";
			res.on("data", (c) => {
				buf += c;
			});
			res.on("end", () => {
				try {
					resolve(JSON.parse(buf));
				} catch {
					reject(new Error(`bad json: ${buf.slice(0, 120)}`));
				}
			});
		});
		req.on("error", reject);
		req.end();
	});
}

class Cdp {
	constructor(ws) {
		this.ws = ws;
		this.seq = 0;
		this.pending = new Map();
	}
	static async connect(url) {
		const ws = new WebSocket(url);
		await new Promise((res, rej) => {
			ws.onopen = res;
			ws.onerror = rej;
		});
		const cdp = new Cdp(ws);
		ws.onmessage = (ev) => {
			const msg = JSON.parse(ev.data);
			if (msg.id && cdp.pending.has(msg.id)) {
				const { res, rej } = cdp.pending.get(msg.id);
				cdp.pending.delete(msg.id);
				if (msg.error) rej(new Error(msg.error.message));
				else res(msg.result);
			}
		};
		return cdp;
	}
	send(method, params = {}) {
		const id = ++this.seq;
		return new Promise((res, rej) => {
			this.pending.set(id, { res, rej });
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}
	async eval(expression, { awaitPromise = true } = {}) {
		const r = await this.send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
		if (r.exceptionDetails) {
			const desc = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "unknown";
			throw new Error(`page exception: ${String(desc).slice(0, 300)}`);
		}
		return r.result?.value;
	}
	close() {
		try {
			this.ws.close();
		} catch {}
	}
}

async function connectPage() {
	const targets = await httpJson("/json/list");
	const page = targets.find((t) => t.type === "page" && !t.url.startsWith("devtools"));
	if (!page) {
		throw new Error(`no page target; targets=${targets.map((t) => `${t.type}:${String(t.url).slice(0, 60)}`).join(", ")}`);
	}
	return Cdp.connect(page.webSocketDebuggerUrl);
}

/** 单引号/反斜杠安全地嵌进 JS 字符串字面量 */
function jsStr(s) {
	return JSON.stringify(String(s));
}

async function main() {
	const [cmd, ...args] = process.argv.slice(2);
	const cdp = await connectPage();
	try {
		if (cmd === "probe") {
			const desktopApiType = await cdp.eval("typeof window.piDesktop");
			const fleetType = await cdp.eval("typeof window.piDesktop?.fleet");
			const url = await cdp.eval("location.href");
			const text = await cdp.eval("document.body.innerText.slice(0, 500)");
			console.log(JSON.stringify({ desktopApi: desktopApiType, fleet: fleetType, url, text }, null, 1));
		} else if (cmd === "eval") {
			const r = await cdp.eval(args.join(" "));
			console.log(JSON.stringify(r, null, 1)?.slice(0, 6000));
		} else if (cmd === "evalfile") {
			// evalfile <jsFile> —— 表达式从文件读，避开 shell 引号/中文/模板串转义地狱
			const r = await cdp.eval(readFileSync(args[0], "utf8"));
			console.log(JSON.stringify(r, null, 1)?.slice(0, 6000));
		} else if (cmd === "call") {
			// call fleet.getTask '["task-id"]' —— desktopApi 直调，参数为 JSON 数组字面量
			const method = args[0];
			const argArray = args[1] ?? "[]";
			const expr = `window.piDesktop.${method}(...${argArray})`;
			const r = await cdp.eval(expr);
			console.log(JSON.stringify(r, null, 1)?.slice(0, 6000));
		} else if (cmd === "create-task") {
			// create-task <payloadFile> —— {parentDir, subName, title, intakeText}，建目录+注册项目+建任务
			const payload = JSON.parse(readFileSync(args[0], "utf8"));
			const expr = `(async () => {
				const dir = await window.piDesktop.fleet.prepareProjectDir({ parentDir: ${jsStr(payload.parentDir)}, name: ${jsStr(payload.subName)} });
				const project = await window.piDesktop.projects.addByPath(dir);
				const task = await window.piDesktop.fleet.createTask({ projectId: project.id, title: ${jsStr(payload.title)}, intakeText: ${jsStr(payload.intakeText)}${payload.agentIds ? `, agentIds: ${JSON.stringify(payload.agentIds)}` : ""} });
				return { dir, projectId: project.id, taskId: task.id, status: task.status };
			})()`;
			console.log(JSON.stringify(await cdp.eval(expr)));
		} else if (cmd === "click-text") {
			// click-text <tag> <text> —— 点击首个文本匹配的可见元素（真实 DOM 点击）
			const [tag, ...rest] = args;
			const text = rest.join(" ");
			const expr = `(() => {
				const els = [...document.querySelectorAll(${jsStr(tag)})];
				const el = els.find((e) => e.offsetParent !== null && e.innerText?.includes(${jsStr(text)}));
				if (!el) return { clicked: false, candidates: els.length };
				el.click();
				return { clicked: true, label: el.innerText?.slice(0, 60) };
			})()`;
			console.log(JSON.stringify(await cdp.eval(expr)));
		} else if (cmd === "shot") {
			// shot <outFile> —— 视口截图落盘（视觉验收用）
			const { writeFileSync } = await import("node:fs");
			const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
			writeFileSync(args[0], Buffer.from(shot.data, "base64"));
			console.log(JSON.stringify({ written: args[0] }));
		} else {
			throw new Error(`unknown command: ${cmd} —— probe|eval|call|click-text|shot`);
		}
	} finally {
		cdp.close();
	}
	process.exit(0);
}

main().catch((e) => {
	console.error("ERR:", e.message);
	process.exit(1);
});
