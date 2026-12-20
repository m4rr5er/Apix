import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL("../" + rel, import.meta.url), "utf8");
const group = read("app/ui/src/pages/GroupSetup.tsx");
const picker = read("app/ui/src/components/controls/MemberPicker.tsx");
const select = read("app/ui/src/components/controls/SelectMenu.tsx");
const controls = read("app/ui/src/components/controls/controls.css");
const company = read("app/ui/src/pages/CompanyPage.tsx");
const folder = read("app/ui/src/pages/EmployeeDetailsFolder.tsx");
const folderCss = read("app/ui/src/pages/EmployeeDetailsFolder.css");
const details = read("app/ui/src/pages/StaffControls.tsx");
const tokens = read("app/ui/src/tokens.css");

test("group setup uses the assignee picker and standard styled selects instead of native controls", () => {
	assert.match(group, /<MemberPicker\b/);
	assert.match(group, /<SelectMenu\b/);
	assert.match(group, /<InputShell\b/);
	assert.doesNotMatch(group, /<select\b/);
	assert.match(picker, /aria-multiselectable="true"/);
	assert.match(picker, /className="mp-stack"/);
	assert.match(picker, /<Avatar avatar=\{p\.avatar\}/);
	assert.match(controls, /\.mp-face .co-av \{[^}]*border-radius: var\(--radius-avatar\)/);
	assert.match(controls, /\.mp-list \{[^}]*overflow-y: auto/);
});

test("select menu is a restrained, keyboard accessible dropdown without gimmicks", () => {
	assert.match(select, /popover="manual"/);
	assert.match(select, /role="listbox"/);
	assert.match(select, /role="option"/);
	assert.match(select, /aria-expanded=\{open\}/);
	assert.match(select, /e\.key === "ArrowDown"/);
	assert.match(select, /e\.key === "Escape"/);
	assert.match(select, /aria-activedescendant/);
	assert.doesNotMatch(select, /canvas|requestAnimationFrame|fw-rail|setPointerCapture/);
	assert.match(controls, /\.sm-trigger \{[^}]*border-radius: 12px/);
	assert.match(controls, /\.sm-menu \{[^}]*overflow-y: auto/);
	assert.match(controls, /\.sm-option\.is-selected/);
	assert.doesNotMatch(controls, /\.fw-|\.pxsel-/);
	assert.match(company, /<SelectMenu\b/);
	assert.doesNotMatch(company, /<select\b/);
});

test("employee details use a faithful folder animation and scroll-free paged subpages", () => {
	assert.match(company, /show\("details", p\)/);
	assert.match(details, /if \(!edit\) return <EmployeeDetailsFolder p=\{p\} close=\{close\} \/>;/);
	assert.match(folder, /className="file-window"/);
	assert.match(folder, /className="file-folder"/);
	assert.match(folder, /className="file-cover"/);
	assert.match(folder, /className="file-paper"/);
	assert.match(folder, /CONFIDENTIAL FILES/);
	assert.match(folder, /DO NOT OPEN/);
	assert.match(folder, /function PagedText/);
	assert.match(folder, /columnWidth: dims\.w/);
	assert.match(folder, /function PageBar/);
	assert.match(folder, /ct\("基本信息"\)/);
	assert.match(folder, /ct\("人格提示词"\)/);
	assert.match(folder, /"skills"/);
	assert.match(folder, /"models"/);
	assert.match(folderCss, /grid-template-columns: 270px minmax\(0, 1fr\)/);
	assert.match(folderCss, /@keyframes file-cover-open/);
	assert.match(folderCss, /@keyframes file-paper-out/);
	assert.match(folderCss, /calc\(50cqw - 135px\)/);
	assert.match(folderCss, /@keyframes file-cover-close/);
	assert.match(folderCss, /\.file-pager-clip \{ flex: 1; min-height: 0; position: relative; overflow: hidden; \}/);
	assert.match(folderCss, /@keyframes file-paper-out \{\s*0%, 18% \{/);
	assert.match(folderCss, /19% \{ opacity: 1; \}/);
	assert.match(folderCss, /will-change: transform, clip-path, opacity/);
	assert.match(folderCss, /\.file-window \{ position: relative; border-radius: 20px; \}/);
	assert.doesNotMatch(folderCss, /backdrop-filter/);
	assert.doesNotMatch(folderCss, /filter: drop-shadow/);
	assert.doesNotMatch(folderCss, /\.file-paper \{[^}]*overflow-y: auto/);
	assert.match(folderCss, /prefers-reduced-motion: reduce/);
	assert.match(tokens, /--folder-blue:/);
	assert.match(tokens, /--folder-paper:/);
	assert.doesNotMatch(folderCss, /https?:\/\//);
});
