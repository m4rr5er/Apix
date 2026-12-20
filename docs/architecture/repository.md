# Repository map

**Status: migrated.** One Windows desktop product, one host protocol, one set of application dependencies. The pre-migration tree is available at commit `914a386`. The application ID and Windows profile path have not changed.

| Capability | Source | Verification |
| --- | --- | --- |
| Window, room and employee UI | `app/ui/src` | TypeScript, Vite, component and policy tests |
| Desktop lifecycle, settings and IPC | `app/src-tauri/src` | Locked library tests, Windows installer build |
| Dispatch, knowledge, recovery and worktrees | `app/src-tauri/src/core/company` | SQLite, receipt, authorization and Git regression tests |
| pi sessions and tools | `app/pi-host` | Host module checks, extension and handoff contracts |
| Shared test helpers | `tests/helpers` | Load TypeScript from the UI lockfile, not a second root installation |
| Local checks and packaging | `scripts` | Run from checkout-relative paths; never install on build |
| Product walkthroughs | `docs/demos` and `docs/images` | The two READMEs share branding and use separate English and Chinese walkthroughs (`docs/demos/zh-CN/`) |

## GitHub commit authors

The GitHub card under External connections separates public commit profiles from inbound message routes. The native github_author_lookup command reads only a validated username at the fixed GitHub users API, without credentials or redirects. A profile preview is not sign-in or proof of ownership. The UI never requests access to private mail, repositories or the webhook URL. Saving consumes the latest matching native preview within five minutes without a second request, checks the public numeric ID, login and display name, derives the ID-based noreply address, and atomically updates a revisioned, bounded github-authors.json under the Apix data directory. Removing a profile does not rewrite Git configuration. See app/src-tauri/src/core/github_authors.rs and app/ui/src/extensions/GitHubAuthors.tsx.

## Staff roles and registration

The working tree adds a protected general project lead and separate dedicated leads. See app/src-tauri/src/core/company/organization.rs, organization/dialogue.rs and app/ui/src/workbench/LeaderProposal.tsx. Direct conversations use a bounded, tool-free company_leader_chat completion over the existing stdio channel. The native company_leader_card command binds an explicit user approval to the latest owner instruction, draft revision and HR registration receipt in one transaction. It grants no HTTP or agent tool capability. This is separate from the legacy room planning path below.

## Reviewed group deliveries

Group intake accepts an optional independentReview flag. The final reviewer must have a configured model, must not execute earlier steps, and cannot be a consultant. A correction still requires explicit authorization. The native work/delivery/history.rs module stores scope-bound rejection metadata in rejected_revisions in the same transaction as the correction. Historical views are not submission targets. The current delivery projection checks saved hashes and acceptance evidence on readback. Delivery.tsx uses the restricted bubble renderer for expanded excerpts without replacing the original salutation.

The offline regression in app/src-tauri/src/core/company/work_tests/joint_tests.rs uses a real scheduler and a synthetic stdio peer. Run it from the root with `cargo test --locked --lib --manifest-path app/src-tauri/Cargo.toml joint_report`. See [the acceptance matrix](team-rollout.md#s7-d) for scope and known gaps.

## Tool approvals during revisions

The desktop passes its own security-policy.json path to pi-host. The built-in tool gate reads the policy at the call and checks it again after approval. Missing, unreadable, oversized (over 1 MiB) or unrecognized snapshots block managed built-in calls. Explicitly disabled policies and the off level remain supported. This gate only covers the tools listed in security-gate.mjs in sessions that load the extension.

Session tool health (`app/pi-host/extensions/apix-tool-health.ts`) runs on session load, branch switch, before each run and at settlement. It reads pi's registered declarable tools (respecting pi's own allowlist and excluding codemode/deferred/hidden exposures), compares them with the restored active loadout, and repairs missing or stale names. This prevents transcript tool-loadout snapshots from leaving ordinary sessions with a partial toolset such as `todo` only. Apix Plan Mode announces its intentional read-only restriction on the per-session `pi.events` bus; tool health yields to that restriction and resumes normal repair after execution mode restores the write tools. The todo planning gate no longer narrows the active toolset: it keeps every tool declared and blocks premature non-todo calls in `tool_call` with a planning instruction, so `Tool bash not found` cannot be caused by the planning gate. See tests/ToolHealth.test.mjs and tests/ThoughtChainPlan.test.mjs.

security-asks.mjs binds each single-use decision to a session object. The existing stdio reader tracks the corresponding session on the current child. ipc.rs routes pi_security_answer through exit admission. Under the host write lock, a positive employee answer requires one running turn for the recorded session. Managed work also rechecks the dispatch checkpoint, current grant, dependencies and task state. Abort, teardown, rekey and settlement expire pending decisions. A late answer cannot launch a new host.

A superseded attempt with a live or held directory blocks revision reconciliation. Review outstanding actions and release the original reservation first. The revision remains paused until a separate confirmation. See tests/SecurityApproval.test.mjs and work_tests/directory_tests.rs.

## Exit and interruption handling

- Window close, tray quit and preventable Tauri exit events use exit_guard.rs. The final gate compares the approved operation identifiers, approval set and employee stage hashes while excluding new submissions. work/shutdown.rs rechecks the employee snapshot and quarantines outstanding work in one transaction. Host inspection uses an existing process only. See exit-activity.mjs for the SDK activity boundary.
- Ordinary prompt and steer attempts register an operation in chat-outbox.db before the host write. outbox/interruption.rs retains only session and operation identifiers, acknowledgement and hold flags. A host crash or restart quarantines outstanding sends. chat_interruptions reads and acknowledges the exact held set in the original conversation; it never sends a prompt. InterruptedSend.tsx is separate from durable draft and queue recovery. Operator stops and pi's internal compaction abort are known terminal outcomes and settle when tool receipts are balanced; malformed settlement or incomplete/duplicate tool boundaries remain held for review.
- A clean SDK settlement is not evidence that every external effect succeeded. System termination, abandoned writes, unknown tool outcomes, and recovery without a stable session require separate verification. The company and outbox databases are not one atomic backup.

## Continuation and manager handover

- Native dispatch snapshots seal the plan, route, directory and state transition counter. work/continuation.rs verifies the dispatch, current assignment, parent evidence and last work_handoff receipt before compression and before consuming the ticket. The resume usage scope is reserved in the consumption transaction. work-handoff.mjs checks the compacted session leaf, model identity and idle state before the single follow-up prompt.
- The runtime cache keys reuse on the directory and authorization fingerprint. employee_context_epochs records profile changes independently of work status. Old checkpoints remain readable. Recovery without a matching scope requires manual review.
- team/brief.rs stores optional grants in team_briefs when the owner confirms a transfer. work/intake.rs rechecks each original task version and reconstructs only bounded excerpts and counts. Legacy transfers do not grant access. Tests cover the native pump in work_tests/continuity_tests.rs and host behavior in tests/WorkHandoff.test.mjs.

## Room usage accounting

- company-usage.mjs observes SDK final events and isolated company completions in host.mjs. The existing stdio reader routes bounded company_usage receipts to a weak native sink before processing the following reply. No second provider client, session replay, or cache-warmer loop. The older session composition estimator and JSONL usage scan are separate views, not additional charges.
- core/company/work/usage.rs records a native UUID before each metered command. usage_scopes binds the room, employee, category, optional plan/revision/node and attempt. usage_receipts is unique by scope and sequence. Missing assistant frames stay unknown; late reports cannot change execution state. Counters and SDK price estimates are optional, never inferred from dispatches. The observer records neither prompts nor raw model IDs.
- company_usage reads aggregates; company_usage_limit checks the previous room reminder and refuses archived rooms. company://usage refreshes the visible workbench without triggering the chat router. See Usage.tsx, usagePolicy.ts, tests/CompanyUsage.test.mjs and work/usage/tests.rs. These are SDK observations, not provider reconciliation or hard limits.

## Delivery and quality controls

Managed work uses core/company/work/watch.rs for one-shot inactivity notices and repeated failure detection. The operation fingerprint is transient; work_alerts records only attempt, category and timestamp. service.rs requests a targeted abort on the third consecutive matching failure and continues to require settlement. Ordinary sessions do not use this guard.

New plans require a delivery owner at company_plan_start. work/delivery.rs builds a manifest of the revision, audience, delivery owner, attempts, output hashes, receipt hashes, candidate references and review results. company_plan_control accepts submit and accept as distinct actions with a digest; work_deliveries and the public count summary are committed together. Existing ownerless plans retain manual acceptance. work/quality.rs and work/review.rs check rejection evidence before targeted rework. See work/delivery/tests.rs, tests/Delivery.test.mjs and app/ui/src/workbench/Delivery.tsx. This workflow does not run the customer's build or certify a real environment.

## Reviewed resource transfers

Approved nodes requesting the same case-insensitive logical device key appear in the native dispatch order. work/resources.rs derives same-room choices, validates immutable inputs and dependencies and projects transfer receipts. DirectoryReview.tsx passes an optional target fingerprint through company_directory_review; it never supplies a directory or device to unlock. SharedResources.tsx and resourcePolicy.ts render the native queue and distinguish normal release from explicit transfer. service/recovery.rs reconciles the original operations and uses service/dispatch.rs::select_claim in one SQLite transaction. device_queue_epochs invalidates stale choices even after pause/resume. device_transfers records the switch, not a provider dispatch, hardware identity or successful delivery. The pump starts a claimed worker only after commit. See service/dispatch/tests.rs and tests/ResourceQueue.test.mjs.

## In-flight teammate consultations

The group lead can propose bounded assistance hints in work/intake.rs. IntakeCard.tsx keeps these outside the plan until the user selects them. ConsultationEditor.tsx supports independent per-step selection. Each execution.consults entry pins an ordinal, employee and first explicit model; the legacy execution.consult field means step zero only and cannot be combined with the array. Up to four distinct approved steps on the initial revision may each register consult_peer from app/pi-host/peer-consult.mjs. Its only argument is one public question. The tool has no file, hiring, scheduling or approval capability. It can cause one public exchange and a billable, tool-free completion. The native work/collaboration.rs ledger verifies the grant, running attempt, provider call receipt, team, project epoch and budget before recording a question and charging one dispatch. service/peers.rs reserves a shared employee slot. The existing stdio channel carries peer_question, company_peer_reply and the bound peer_answer acknowledgement. This preapproved path does not require a second approval.

For a plan with execution.help, a step without a fixed peer can instead call request_help. The shared one-use grant pins the current leader and model. service/help.rs reserves a lead slot for company_help_review; work/help.rs binds work_help to the plan, attempt, authority scope and public question. The lead can recommend one eligible specialist or decline. HelpRequest.tsx calls company_help_decide for a bounded owner decision before any peer request. The lead and peer use separate tool-free calls over the original stdio transport, checked against the live tool call and nonce. No HTTP endpoint or script execution is granted. See work_tests/help_tests.rs for the native queue and local transport tests.

Company schema 4 migrates work_consults transactionally from a plan key to (plan_id, ordinal), preserving previous receipts under ordinal zero. Recovery never replays requests. Releasing a peer slot wakes pending rooms without relinquishing the parent's workspace. Device leases expose the holder only in the owning room. The work_consults table tracks the request and response IDs; work_transfers links checked node outputs to queued consumer attempts. Workbench projections include waits and exchanges. See app/ui/src/workbench/Cooperation.tsx, service/peers/tests.rs and tests/PeerConsult.test.mjs. This is not a general inter-agent tool bus.

## Employee reply projection

Company service progress remains in the ledger rather than being broadcast as chat text. The existing tool-free host requests can return an optional bounded visual in conversational replies. core/company/communication.rs validates it alongside the short lines before recording one message. store.rs derives reply_picture only from the same turn, room and designated reader. No new IPC or database migration is required.

The employee UI uses workbench/bubblePolicy.ts for Markdown syntax and presentation sequencing, ReplyBubbles.tsx for live reveal, BubbleContent.tsx for an explicit GFM node allowlist, and reply.css for scoped layouts. Reuse MarkdownCodeBlock, DiagramBlock and MermaidBlock without inheriting session file-link permissions. The timeline retains the original permitted reply. See tests/ReplyBubbles.test.mjs and the native intake and dialogue tests.

## Visible chat projection

Managed dispatch notes are stored as system messages anchored by turns.trigger_message_id because trigger lookup and retries depend on those rows. app/ui/src/roomAppearance.ts::visibleChat removes only those anchors from the rendered conversation. Stopping notices, revision notices and failures remain visible. Paging and persistence still use the full message list; see tests/RoomAppearance.test.mjs.


## Company session visibility and room read state

Company employee sessions persist pi JSONL files under <userData>/company/workspaces and company/hr for usage accounting. sessions.rs marks those cwds as legacy_internal and navigationPolicy.ts::visibleSessions keeps them out of the ordinary session tree and active history. Usage scanning still reads raw JSONL files without changing scope. RoomPage marks a room read on entry and on messages events, then bumps companyRevisionAtom so the sidebar reloads the unread count; mark_read itself remains non-broadcasting.

## Room planning

**Next design, not yet shipped:** [Team organization and communication](team-collaboration.md) and [rollout and acceptance plan](team-rollout.md). The target replaces the optional planning mode with a persistent project lead, room-specific forms of address and a separate conversation layer. The description below is the current implementation.

GroupSetup and RoomTeam select a persistent lead separately from execution members. Since schema 3 the company database stores one room_teams row per managed group, independent revisions for forms of address and handovers, and immutable message_addresses snapshots. The native company_room_team command previews and verifies a handover before recording it in team_transfers. The manual planning sheet in app/ui/src/workbench/ProjectLead.tsx now uses only the bound lead's configured models. Ordinary group text goes through work/intake.rs and work/intake/routes.rs. The group_intake record binds the sender operation to one route. The company_group_intake stdio request cannot use tools. Clear work requests are dispatched immediately without a plan-confirmation card: the leader posts only concise @assignee task lines (no owner mention, constraint paragraph, review boilerplate or extra chatter) and the plan enters the work queue in the same transaction. Intake automatically appends the project leader as the final reviewer node; after a work node finishes in a dependency wave, the first finisher posts only a tiny @leader receipt ("做好了"; "改好了" after rework) while later finishers in the same wave add a +1 reaction that renders as a +1 bubble with accumulating avatars, and full delivery text stays in the workbench/review payload. Independent nodes of the same plan run concurrently up to the room parallel limit; different plans or overlapping rooms sharing an explicit workspace remain serialized. When all work nodes finish the leader reviews the delivered text against artifact criteria only (ignoring chat @mention/reply/report mechanics), @mentions the responsible employee with a short correction for a bounded automatic rework when rejected (up to three times; a missing node target is inferred from named files), re-reviews, and on pass posts a short @owner completion summary and automatically seals delivery evidence and marks the local task completed (no manual delivery submission or human acceptance step; external actions keep their own approvals). Only messages addressed to the owner use the @owner mention; reviewer failure messages use @employee. When the distinct assignee count is at most three, each assignee posts a short acknowledgement bubble; at four or more, assignees add emoji reactions under the leader message instead of separate replies. The leader/reviewer/worker prompts and native normalization keep chat bubbles short (1–3 short bubbles, roughly one line each) while details stay in files or the workbench; ordinary group replies without rich blocks clamp to at most three short sentence bubbles. Task revisions still use the explicit proposal/scope path; safety approvals and human sign-off remain separate. See [workbench contracts](workbench.md).

## Group workspaces

GroupSetup and RenameGroup in app/ui/src/pages use company.ts. The native company_pick_group_folder command returns a preview with a one-use ticket. The company_create_room command validates the selected folder and writes a local Git identity only for a new repository. See app/src-tauri/src/core/company/group_folder.rs and [workbench contracts](workbench.md). No new agent tool or general host channel is exposed.

## Session recency, workspace ownership and composer sizing

Recent clicked real sessions persist (max 10 visible after filtering removed/legacy entries). Workspace grouping uses only matching cwd prefixes; unmatched sessions stay in the orphan bucket instead of falling into the default workspace. Composer auto-grow measures after the restored session draft commits via a layout effect.

## Known failures versus uncertain sends

A recorded tool failure (`isError:true`), policy denial, or transient model error/retry frame settles the accepted prompt; only missing tool completion, unmatched/duplicate tool boundaries, an aborted settlement, host loss, or an unconfirmed acknowledgement leave an operation quarantined for review.

## Sidebar motion and monochrome dark accents

The sidebar keeps both expanded and 56px rail layers mounted at fixed widths; collapse hides the expanded content immediately before width transition, while expand crossfades both layers. Hidden layer View Transition names are cleared to keep the theme wipe unique. Dark settings/notebook accents use neutral gray/white; resizer highlight follows the content top-left radius.

## No tab strip and global conversation search

Session tabs were removed from the shell, atoms, menus and CSS; only the active session remains. The titlebar leading actions toggle the 56px sidebar rail or open global conversation search (Ctrl+K), which queries session JSONL content plus active company-room messages via `company_search_messages`.

## Shell view-state persistence

Page, open session/tabs, notebook overlay, active room/open-room tabs and sidebar segment are persisted in localStorage and hydrated on first paint (`uiState.ts` validates legacy/unknown values). The main-menu collapse feature and preference were removed; hiding the sidebar lives in the top-right sidebar slot, and session tabs align with the chat surface left edge.

## Exit, tray and crash recovery

The stage-two audit covered group rename/limits/archive, notebook permanent deletion, MCP config persistence and enable, local channel route persistence, and HR hire_employee. HR endpoint transactions now use BEGIN IMMEDIATE so busy_timeout waits for concurrent service writes instead of failing with a WAL busy-snapshot lock. Native file dialogs, in-room approval cards and leader transfer/cover upload remain manual verification boundaries.

The stage-one audit exercised the real tray-icon hidden window event (WM_USER_TRAYICON left click) to restore a hidden window with its draft intact, system VK_F4 key messages to trigger ExitGuard, and corrupt company.db startup refusal with byte-preserving evidence (corrupt_company_database_is_never_overwritten). Apix app update checks read fixed GitHub Releases metadata only (no automatic download, install or restart); pi runtime staging only applies on next launch.

The twelfth desktop audit exercised the real managed-tool approval path with loopback tool_calls. Strict-mode bash requests surfaced in SecurityApprovalLayer, combined with the exit guard pending-approval warning, preserved the ask across exit cancellation, executed only after Allow, left denied commands unexecuted, and rejected Allow after the policy level changed mid-ask. Denied or invalidated tool results follow the existing unverified-send review banner contract. Policy level display names come directly from security-policy.json.

The eleventh audit covered outbox corruption, recovery-time re-crash and file-level backup/restore. A corrupt outbox at startup fails closed and preserves the original bytes; runtime corruption blocks sends until the file is repaired and retried. A second forced kill while the interrupted banner is pending preserves the review hold; acknowledgement restores sending without replay. Backup and restore cover ApixData plus the pi agent directory while the app is stopped. corrupt_outbox_is_never_overwritten_or_unlocked_by_startup locks the fail-closed storage contract.

Native exit remains a single gate shared by the OS close command, titlebar close and tray quit. The tenth isolated Windows audit covered idle quit, simultaneous ordinary and employee-room activity, background/restore, close-to-tray draft retention, notebook conflict veto, forced process-tree termination and restart acknowledgement with no model replay. Tray menu activation used an isolated test hook equivalent to the production tray show/quit handlers; OS-level tray icon clicking and system shutdown remain unverified.

The Approval inbox uses the same company language switch as the roster and rooms; HR preset drafts build their separator through ct() so English uses ASCII punctuation while Chinese retains its full-width comma. No storage or IPC changes were needed for the pending-memory decision path.

The English layer covers shared chat chrome, ordinary session timeline/composer/process rows, rich diagram/Mermaid controls, avatar field labels, built-in employee labels and skill presentation while leaving SKILL.md sources and storage schemas untouched. tests/EnglishCoverage.test.mjs scans literal t()/ct() keys across formal UI sources and checks avatar labels and toolPhrase behavior so new missing translations fail regression.

UsagePage.tsx uses useT for its header, totals, model/day sections and empty states; English pluralization is handled per count. Relative activity time lives in companyTime.ts::relativeTime(ms, tr) so company pages, staff records and Sidebar share one formatter with the active translator. Directory/grid header labels stay single-line when English copy is longer. No IPC or storage schema changes are added by these presentation fixes.

The usage preview pads the last 14 UTC calendar days with zero bars and formats estimates below one cent with four decimals (components/settings/policy.ts). Welcome backdrop rotation defaults to colored variants; the binary dither variant remains available only through an explicit localStorage pin. Memory UI calls staffPolicy.memoryFactText for display while core.md keeps its prompt-ready "- fact" lines.

The sidebar opens `app/ui/src/components/SettingsModal.tsx`. Its three groups, searchable pages and typed drafts live in `components/settings/`. Settings are edited per page. The native store confirms an atomic replacement before the renderer publishes it; notebook directory grants and migration state remain native-owned. The notebook picker, chat draft policy, provider writes and archive commands retain their own confirmation and persistence boundaries. General preferences, hidden model IDs and runtime check preferences are backward-compatible additions. Unapplied settings and in-flight saves participate in the global exit check.

The archive uses the company room list, session archive scan and project store, not a second message database. Sorting uses last activity, not a fabricated archive timestamp. Message pins are a local ordered ID list independent of archive visibility. Restoring does not resubmit work. Room restores offer undo; session file moves and workspace access changes require an explicit archive operation rather than a blind rollback.

The runtime check and install contracts are documented in [provider contracts](providers.md). The product label is Apix v0.1.0, sourced from `Cargo.toml`/`tauri.conf.json` and exposed through the `app_version` command. Settings -> Updates & runtime checks the public GitHub Releases endpoint (`app_update_check`) and opens the release page with `app_open_release` after explicit user action; there is no automatic install or restart. `autoApp` is an opt-in notification-only preference stored with the other update settings. Release preparation and artifact rules are documented in [release process](../release-process.md).

## Typography and composer polish contract

- New `diagram` fences carry self-contained `diagram-design` HTML + inline SVG authored with the bundled `app/pi-host/skills/diagram-design` skill (54 visual types, AI chooses the type). `DiagramDesignBlock` renders them in an offline, scriptless sandboxed iframe after stripping active/external content and enforcing a no-network CSP; Apix aliases the skill fonts to bundled/system fonts. Legacy JSON `diagram` fences still fall back to the lazily loaded Graphviz WebAssembly renderer (`@hpcc-js/wasm-graphviz`).
- UI typography is Google Sans (bundled latin woff2 weights under app/ui/public/fonts/google-sans) for English/Latin and Noto Sans SC for Chinese across --font-ui, --font-mono, --font-code, --font-pixel, diagram SVG and Mermaid output. The MiSans stylesheet is no longer loaded.
- Chat composer presentation is local-only: ContextMeter and buildContextKinds (app/ui/src/components/ContextMeter.tsx, contextMeterModel.ts), external CardSwap deck and multi-image tray (ComposerImageDeck.tsx, MAX_DECK_IMAGES=12), LiquidThemeToggle.tsx, PromptEnhanceStage.tsx + promptEnhance.ts and BorderBeam CSS embedded in app.css. No registry/CDN asset is fetched at runtime; piEnhance remains the only model call and failures preserve the original draft.
- Context meter category shares are explicitly estimates derived from visible conversation text and baseline remainder; the total context usage, window, hit-rate snapshots, cache read/write and cost come from existing session stats. Compact continues to send the existing visible context-handoff instruction through normal send/approval paths.

## Verify from the repository root

```powershell
npm ci --prefix app/ui
npm --prefix app/ui run check:format
npm --prefix app/ui test
npm --prefix app/ui run build
node --check app/pi-host/host.mjs
cargo test --manifest-path app/src-tauri/Cargo.toml --locked --lib
```

Use `npm --prefix app/ui run format` for test and script formatting. To run the desktop in development, start `npm --prefix app/ui run dev` and run `cargo run --locked --manifest-path app/src-tauri/Cargo.toml` in a second shell. Use a disposable Windows profile for interactive testing. The release build script is `scripts/build.ps1`; add `-Offline` only if the required Rust artifacts are cached. It stops on UI errors before invoking the Tauri CLI. The desktop bundle includes the sibling `pi-host` directory and embeds the UI assets. The external SDK is not bundled. Distribute the NSIS installer (`Apix_<version>_x64-setup.exe`), which installs `pi-host` beside `apix.exe`; a raw executable copy is not a supported distribution.

## Release/update and runtime discovery

`core/pihost/locate.rs` resolves Windows installations deterministically without network calls: Node is discovered from PATH, standard nodejs.org locations, `NVM_SYMLINK`/`NVM_HOME`, fnm, Volta, Scoop and user install folders; npm is paired through `bundled_npm` (`node_modules/npm/bin/npm-cli.js`, avoiding Windows `.cmd` spawn issues); pi is matched from the Node prefix, `%APPDATA%\npm\node_modules`, or `npm root -g` invoked through Node itself. `host_script_path` requires the packaged `pi-host/host.mjs` beside the exe (or the dev sibling), and `runtime_status` reports `node`, `npm` and `host` presence to settings. `core/app_update.rs` compares the installed version with GitHub Releases metadata from a fixed public URL, ignores drafts/prereleases, validates release/download URLs and only opens the browser after explicit confirmation.

## Boundaries

React talks to native commands through the typed bridge. Rust owns application state, resource admission and persistence. The runtime host multiplexes sessions over stdio. Only the recruiting extension has the narrow hiring capability. Stored events represent observations, not approval. Verify unexpected outcomes before resuming interrupted work.

The current tests cover the shipping session view instead of a retired editor. Old editor-specific harnesses, the previous desktop implementation, its website, package manifests, generated schemas, live probes and build output are not distribution sources. See [workbench contracts](workbench.md), [provider contracts](providers.md) and [first run](../guides/start.md).


## 普通项目会话 HR 身份（2026-12-20）

`pi_spawn_session` accepts an optional `hrTool` flag preserved from the bound builtin HR identity; only those runtimes load `app/pi-host/extensions/hr/apix-hr.ts`. `hire_employee` creates a new ordinary employee or, with `employeeId`, partially updates an existing non-builtin/non-leader employee through the same loopback token endpoint (`POST /hire`). Update receipts are deduplicated in `hr_update_receipts`; HR calls still require explicit owner confirmation in chat and never accept arbitrary host control or protected employee writes.
