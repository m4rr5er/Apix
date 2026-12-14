# First launch on Windows

1. Build with the [README commands](../../README.md#run-apix). Use the x64 MSVC Rust toolchain, Visual Studio Build Tools with Desktop development with C++, Windows SDK, WebView2 and Git. Open PowerShell at the repository root. First builds require network access to package registries and Tauri tooling.
2. Check Node and pi in the same shell: `node --version`, `npm root -g` and `pi --version`. The desktop host locates the global SDK beside Node or under the global npm root. If the UI opens but sessions don't start, check that the installed Node version and the global package location agree. Node 22.22.2 and the 1.6.0 SDK are the reference environment.
3. Run the installer only when ready. Choose a model and configure its provider before asking an employee to work. Remote inference can incur charges.
4. Register a disposable, clean Git project. Open Recruiting, describe a role, review the message and only send it when ready to create a real employee. In the directory, start a private chat or add teammates to a group.
5. Try a non-destructive first task: ask for a report outline without file writes. Set an explicit owner and criteria before dispatch. Inspect messages, receipts and the candidate in the workbench. Accepting a task does not commit, push or publish it.

## Existing installations

The application identifier is `com.apix.app`. The Windows data directory remains `%APPDATA%\ApixData`. Moving the checkout does not move projects or user data. Do not point a test run at your everyday profile. The repository contains no account configuration.

For an explicit one-time settings import, `APIX_IMPORT_DIR` must name an absolute directory containing a compatible export. The import uses a migration marker and preserves existing destination files. Leave it unset for normal starts. Historical session entry types are recognized on read without editing the original JSONL. Use `apix-vision.json` for optional vision settings; custom launchers should use the `APIX_` environment namespace for the bundled extensions. Check existing overrides before upgrading. Do not copy provider credentials into the repository.
