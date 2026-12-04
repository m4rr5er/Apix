/**
 * updateSources 更新源（GitHub 官方 + 镜像代理 + 自定义）纯函数单测。
 * 守护 URL 拼接、枚举归一化与自定义前缀校验规则；镜像清单与主进程 feedUrl
 * 生成共用一个 shared 源，此处同时验证两端入口一致。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import vm from "node:vm";

/** 用 TypeScript transpileModule 加载 TS 源码（项目测试惯例，见 updateServiceE2E.test.mjs）。 */
function loadTsModule(filePath, deps) {
	const source = readFileSync(filePath, "utf8");
	const output = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
		},
		fileName: filePath,
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(
		output,
		{
			module,
			exports: module.exports,
			require: (name) =>
				deps[name] ??
				(() => {
					throw new Error(`unexpected require: ${name}`);
				})(),
			console,
			URL, // vm 沙箱默认无 URL 全局，normalizeCustomMirrorHost 依赖它校验协议
		},
		{ filename: filePath },
	);
	return module.exports;
}

// shared/updateSources.ts 无 import，直接加载；main/update/updateSources.ts 依赖它。
const shared = loadTsModule("src/shared/updateSources.ts", {});
const mainModule = loadTsModule("src/main/update/updateSources.ts", {
	"../../shared/updateSources": shared,
	"../../shared/types/settings": { UpdateSourceId: undefined }, // 仅类型导入，运行时无碍
});

const { normalizeUpdateSource, updateSourceFeedUrl, updateSourceLatestReleaseUrl } = mainModule;
const { gitHubLatestDownloadBase, gitHubProxyFeedUrl, atomGitFeedUrl, atomGitLatestReleaseApiUrl, normalizeCustomMirrorHost } = shared;

test("normalizeUpdateSource: Apix 只有 GitHub，旧 atomgit 也收敛到 github", () => {
	assert.equal(normalizeUpdateSource("atomgit"), "github");
	assert.equal(normalizeUpdateSource("github"), "github");
	assert.equal(normalizeUpdateSource("ghfast"), "github");
	assert.equal(normalizeUpdateSource("custom"), "github");
	assert.equal(normalizeUpdateSource(undefined), "github");
	assert.equal(normalizeUpdateSource(null), "github");
	assert.equal(normalizeUpdateSource(42), "github");
	assert.equal(normalizeUpdateSource(""), "github");
});

test("updateSourceFeedUrl: github 源返回 null（走内置 app-update.yml 通道）", () => {
	assert.equal(updateSourceFeedUrl("github", null), null);
	assert.equal(updateSourceFeedUrl("github", "https://custom.example.com"), null);
});

test("updateSourceFeedUrl: Apix 没有 AtomGit 镜像，任何值都走 GitHub 原生通道", () => {
	assert.equal(updateSourceFeedUrl("atomgit"), null);
	assert.equal(updateSourceFeedUrl("github"), null);
	assert.equal(gitHubLatestDownloadBase(), "https://github.com/m4rr5er/Apix/releases/latest/download");
});

test("updateSourceLatestReleaseUrl: Apix 只用 GitHub /releases/latest", () => {
	assert.equal(updateSourceLatestReleaseUrl("atomgit"), null);
	assert.equal(updateSourceLatestReleaseUrl("github"), null);
});

test("normalizeCustomMirrorHost: trim/去尾斜杠/协议校验", () => {
	assert.equal(normalizeCustomMirrorHost("  https://a.com  "), "https://a.com");
	assert.equal(normalizeCustomMirrorHost("https://a.com///"), "https://a.com");
	assert.equal(normalizeCustomMirrorHost("https://a.com"), "https://a.com");
	assert.equal(normalizeCustomMirrorHost("http://a.com"), "http://a.com");
	assert.equal(normalizeCustomMirrorHost("a.com"), null); // 缺协议
	assert.equal(normalizeCustomMirrorHost("ftp://a.com"), null); // 非 http(s)
	assert.equal(normalizeCustomMirrorHost(""), null);
	assert.equal(normalizeCustomMirrorHost("   "), null);
	assert.equal(normalizeCustomMirrorHost(null), null);
	assert.equal(normalizeCustomMirrorHost(undefined), null);
});

test("gitHubProxyFeedUrl: 直连失败回退镜像仍指向同一 Release", () => {
	assert.equal(gitHubProxyFeedUrl(), "https://gh-proxy.com/https://github.com/m4rr5er/Apix/releases/latest/download");
	assert.equal(gitHubProxyFeedUrl("https://mirror.example.com/"), "https://mirror.example.com/https://github.com/m4rr5er/Apix/releases/latest/download");
});
