import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL("../" + rel, import.meta.url), "utf8");
const cargo = read("app/src-tauri/Cargo.toml");
const tauri = read("app/src-tauri/tauri.conf.json");
const pkg = read("app/ui/package.json");
const appUpdate = read("app/src-tauri/src/core/app_update.rs");
const runtime = read("app/ui/src/components/settings/Runtime.tsx");
const about = read("app/ui/src/components/settings/Preferences.tsx");
const policy = read("app/ui/src/components/settings/policy.ts");
const bridge = read("app/ui/src/bridge.ts");
const locate = read("app/src-tauri/src/core/pihost/locate.rs");
const runtimeStatus = read("app/src-tauri/src/core/runtime_status.rs");
const install = read("app/src-tauri/src/core/runtime_status/install.rs");
const ipc = read("app/src-tauri/src/ipc.rs");

test("release manifests consistently identify Apix 0.1.1", () => {
	assert.match(cargo, /^version\s*=\s*"0\.1\.1"/m);
	assert.equal(JSON.parse(tauri).version, "0.1.1");
	assert.equal(JSON.parse(pkg).version, "0.1.1");
	assert.match(read("app/src-tauri/tauri.conf.json"), /"\.\.\/pi-host":\s*"pi-host"/);
});

test("settings expose version and check GitHub Releases without auto-installing", () => {
	assert.match(appUpdate, /const RELEASES_PAGE: &str = "https:\/\/github\.com\/m4rr5er\/Apix\/releases"/);
	assert.match(appUpdate, /api\.github\.com\/repos\/m4rr5er\/Apix\/releases\/latest/);
	assert.match(appUpdate, /pub fn app_version\(\) -> String/);
	assert.match(appUpdate, /pub async fn app_update_check\(route: String, online: bool\)/);
	assert.match(appUpdate, /pub fn app_open_release\(url: String\)/);
	assert.match(appUpdate, /valid_download_url/);
	assert.match(appUpdate, /prerelease/);
	assert.match(appUpdate, /cmp_precedence\(current\)\.is_gt\(\)/);
	assert.match(bridge, /appVersion:\(\)=>invoke<string>\('app_version'\)/);
	assert.match(bridge, /appUpdateCheck:\(route:string,online:boolean\)=>invoke<AppUpdateReport>\('app_update_check'/);
	assert.match(bridge, /appOpenRelease:\(url:string\)=>invoke<void>\('app_open_release'/);
	assert.match(runtime, /v\{appVersion\}/);
	assert.match(runtime, /appUpdateCheck\(policy, true\)/);
	assert.match(runtime, /appOpenRelease\(appReleaseUrl\)/);
	assert.match(runtime, /自动检查 Apix 更新/);
	assert.match(about, /Apix <span className="pill">v\{appVersion\}<\/span>/);
	assert.match(policy, /"autoPi", "autoApp"/);
});

test("runtime discovery finds PATH/nvm/global npm installs instead of hardcoded folders only", () => {
	assert.match(locate, /env_path_dirs\(\)/);
	assert.match(locate, /NVM_SYMLINK/);
	assert.match(locate, /NVM_HOME/);
	assert.match(locate, /APPDATA/);
	assert.match(locate, /npm"\)\.join\("node_modules"\)/);
	assert.match(locate, /node_modules", "npm", "bin", "npm-cli\.js"/);
	assert.match(locate, /fn npm_global_root/);
	assert.match(locate, /fn bundled_npm/);
	assert.match(locate, /fn host_script_path\(\) -> Option<PathBuf>/);
	assert.match(locate, /pairs_node_install_with_global_npm_prefix_elsewhere/);
	assert.match(locate, /registry::path_entries/);
	assert.match(locate, /registry::env_value/);
	assert.match(locate, /fallback_node_dirs/);
	assert.match(locate, /set_node_override/);
	assert.match(read("app/src-tauri/src/core/pihost/locate/registry.rs"), /App Paths\\node\.exe/);
	assert.match(read("app/src-tauri/src/core/pihost/locate/registry.rs"), /Uninstall/);
	assert.match(read("app/src-tauri/src/core/pihost/locate/discover.rs"), /fallback_search/);
	assert.match(runtimeStatus, /node: bool,\s*npm: bool,\s*host: bool/);
	assert.match(install, /let npm_cli = bundled_npm\(&node\)/);
	assert.match(ipc, /crate::core::pihost::locate::host_script_path\(\)\?/);
	assert.doesNotMatch(ipc, /fn host_script_path\(\) -> PathBuf/);
	assert.match(runtime, /用于运行 pi 运行时。自动查找 PATH、标准目录、nvm 与全局 npm。/);
	assert.match(runtime, /应用安装资源缺失，请使用完整安装包重新安装。/);
	assert.match(runtime, /runtimePickNodeFolder/);
});
