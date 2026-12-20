<p align="center">
  <img src="docs/images/desktop.png" width="88" alt="Apix desktop icon"> &nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/apix-white.png">
    <img src="docs/images/apix-blue.png" width="250" alt="Apix">
  </picture>
</p>

<h1 align="center">Your AI team, on your desktop.</h1>
<p align="center">Give the team a brief. Follow the work. Decide what ships.</p>
<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> &nbsp; / &nbsp; <a href="#run-apix">Run Apix</a> · <a href="docs/architecture/repository.md">Architecture</a> · <a href="docs/guides/start.md">First project</a></p>

---

> **“Build a report preview that works offline. Keep it usable at 960 px. Don't publish anything yet.”**

In Apix, that brief can stay a conversation or become a plan with named owners, dependencies and acceptance criteria. Lena designs the offline state. Noah changes the data source. Mira checks the export. You can ask a question without losing the plan, open the diff without leaving the room, and reject a result even when the model says it's done.

![Atlas Studio: a designer, an engineer and a reviewer coordinate an offline preview in the same room](docs/demos/team.gif)

*Seven walkthroughs use the Apix interface with fictional teammates and simulated project data. The captions describe the workflow, not a live provider benchmark.*

## Around the workspace

Meet the team, start a hiring conversation, review requests and manage extensions from the sidebar. Open the notebook to record acceptance criteria, then return to your work. Session tabs appear only in project chats.

![Explore the directory, recruitment, approvals, extensions and notebook](docs/demos/navigation.gif)

## A teammate is more than a prompt

### 01 &nbsp; Hire for the work you actually have

Tell the recruiting assistant what you need. Refine a role card, then review the hiring message before you send it. Each employee has a stable identity, a portrait, responsibilities, skills and an ordered model list. Bring the same person into a project room or ask them something privately.

![Hiring: turn a short brief into a role card and a draft confirmation](docs/demos/hire.gif)

### 02 &nbsp; Keep the right memory in the right room

“Always test at 960 px” matters to Atlas. It shouldn't become a rule for every project Lena joins. Separate personal experience from project notes. Publish a shared reference to a specific group only when the whole team needs it. A task can point to an exact revision. When that reference changes, dependent work needs another look.

![Project memory: add the viewport rule to Lena’s Atlas notes and revisit it later](docs/demos/memory.gif)

### 03 &nbsp; Pick up at the last verified step

A long conversation can run out of context halfway through a task. For eligible work, opt in to a controlled handoff after compaction. After an interruption, inspect the checkpoint, tool receipts and unresolved actions before continuing. An eligible paused writing task can request a single text-only continuation without replaying tools.

![Continuity: inspect the handoff and prepare a tool-free continuation](docs/demos/handoff.gif)

## The workbench keeps chat honest

### 04 &nbsp; Compare the change before you keep it

Give a room its own Git worktree. Start a task from a checkpoint, inspect its candidate and compare files before bringing changes back. For supported tracked text files, restore a file or selected changes with a protective snapshot first. Chat history and external actions are not rewound. A worktree separates changes; it is not an OS sandbox.

![Versions: inspect the diff, find a checkpoint and preview a protected restore](docs/demos/git.gif)

### 05 &nbsp; Make “done” a decision

A reply is not a passing test. In this example, invalid JSON blocks the next step. A revised candidate passes the format check; a person then records what they verified. You can require a separate teammate to review the text, cap rework and limit dispatches. A dispatch limit counts assignments, not tokens or dollars.

![Quality: invalid JSON blocks progress until a revised candidate passes and a reviewer accepts it](docs/demos/review.gif)

## Built around the way projects change

| When this happens… | What you can do in Apix |
| --- | --- |
| A small request arrives in the middle of a milestone | Add a side task with its own delivery instead of rewriting the main plan. |
| The brief changes while someone is working | Revise the plan, pause affected work and keep unrelated results. |
| Two rooms need the same test device | Use the same logical device key to serialize managed work. Review the hold before releasing it. |
| A screenshot belongs to one reviewer | Choose the image reader explicitly. Keep tool details in the workbench and the conversation readable. |
| A model is unavailable | Configure an opt-in, same-provider fallback for narrowly classified failures before output or tool use. |
| You need to leave | Review active sessions, approvals and pending work. Enable draft recovery if you want drafts saved locally. |

Apix also includes a local notebook, a skills library, MCP configuration and manual checks, and webhook routes for external adapters. **Local-first describes storage, not inference.** Requests to a configured model or external tool can leave your machine. Review the recipient, project and permissions before sending sensitive material.

## Run Apix

**Windows x64** · Tauri 2 · Rust · React · TypeScript · SQLite

Install Git, Node.js 22.22.2 or a compatible release, Rust stable with the MSVC toolchain, Visual Studio C++ Build Tools and WebView2. AI sessions also need the pi coding agent and a configured model. See the [Windows setup guide](docs/guides/start.md) for runtime discovery and first-run checks.

Download `Apix_0.1.1_x64-setup.exe` from [GitHub Releases](https://github.com/m4rr5er/Apix/releases). **Share or run the installer, not a bare `apix.exe`**: it installs the bundled `pi-host` resources. Settings shows the Apix version and can check GitHub for a newer release without auto-installing or restarting.

```powershell
git clone --branch publish-clean https://github.com/m4rr5er/Apix.git
cd Apix
npm ci --prefix app/ui
npm install -g @earendil-works/pi-coding-agent@1.6.0
.\scripts\build.ps1
```

The script builds an NSIS installer in `app/src-tauri/target/release/bundle/nsis/`. It does **not** install or launch it. For development and verification, see the [repository map](docs/architecture/repository.md).

[Workbench capabilities and limits](docs/architecture/workbench.md) · [Model provider contract](docs/architecture/providers.md) · [MIT license and notices](docs/legal/LICENSE)
