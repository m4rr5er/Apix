pub mod core;
pub mod ipc;
mod extension_ipc;
mod work_ipc;
mod exit_guard;
mod outbox;

use std::path::PathBuf;

use tauri::Manager;

use crate::core::settings::import_profile;

/// Keep the installed data path independent of source and install locations.
pub fn user_data_dir() -> PathBuf {
    let appdata = std::env::var("APPDATA").unwrap_or_else(|_| ".".into());
    PathBuf::from(appdata).join("ApixData")
}

/// Panic black box — every panic anywhere in the process is appended to
/// crash-panics.log with thread, location, message and a backtrace. 0xc0000409
/// fast-fail crashes (the 2026-12-04 crash-loop incident) taught: a panic with
/// no evidence is a bug you can never fix. stderr still gets the default output.
fn install_panic_blackbox() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let thread_name = thread.name().unwrap_or("<unnamed>").to_string();
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".into());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            s.to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "<non-string payload>".into()
        };
        let backtrace = std::backtrace::Backtrace::force_capture();
        let millis = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let record = format!(
            "
=== panic ts={} thread={} at {} ===
{}
{:?}
",
            millis,
            thread_name,
            location,
            payload,
            backtrace,
        );
        let log = user_data_dir().join("crash-panics.log");
        if let Some(parent) = log.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log) {
            let _ = f.write_all(record.as_bytes());
        }
        default_hook(info);
    }));
}

/// Apply the autostart setting through the OS (registry Run key on Windows).
/// Startup is best-effort; explicit settings writes propagate failures for rollback.
pub fn apply_autostart(app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let mgr = app.autolaunch();
    if mgr.is_enabled().map_err(|e| e.to_string())? == enabled { return Ok(()); }
    (if enabled { mgr.enable() } else { mgr.disable() }).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_panic_blackbox();
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .on_window_event(|window, event| {
            // Prevent native teardown before async inspection and notebook flush.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let behavior = std::fs::read_to_string(user_data_dir().join("settings.json"))
                    .ok()
                    .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
                    .and_then(|v| v.get("close_behavior").and_then(|c| c.as_str()).map(str::to_string))
                    .unwrap_or_else(|| "quit".into());
                if window.label() != "main" {return}
                api.prevent_close();
                if behavior == "tray" {let _=window.hide();} else {exit_guard::request(window.app_handle());}
            }
        })
        .setup(|app| {
            let user_data = user_data_dir();
            std::fs::create_dir_all(&user_data).map_err(|e| format!("userData init failed: {e}"))?;

            // Migration is idempotent + non-destructive; runs every startup but only
            // copies what is missing (never clobbers existing v2 state).
            if let Some(legacy) = std::env::var_os("APIX_IMPORT_DIR").map(PathBuf::from).filter(|p| p.is_absolute() && p.is_dir() && p != &user_data) {
                match import_profile(&user_data, &legacy) {
                    Ok(report) => eprintln!("[apix] migration: copied={} skipped_missing={}", report.copied.len(), report.skipped_missing.len()),
                    Err(e) => eprintln!("[apix] migration warning: {e}"),
                }
            }

            // Assembly + bridge spawn background tasks (worker supervision, settlement
            // loop, event forwarding) — tokio::spawn needs the reactor context, which
            // setup doesn't have on the main thread. async_runtime::block_on enters it;
            // spawned tasks live on in tauri's long-lived runtime threads.
            let handle = app.handle().clone();
            let state = tauri::async_runtime::block_on(async move {
                let bridge_handle = handle.clone();
                let state = ipc::assemble(user_data, handle)?;
                ipc::start_event_bridge(bridge_handle, std::sync::Arc::clone(&state));
                Ok::<std::sync::Arc<ipc::AppState>, String>(state)
            })?;
            app.manage(state);

            // Explicit tray quit uses the same review gate regardless of the close preference.
            // The tray exists unconditionally — the close-behavior setting only
            // decides whether closing the window USES it.
            {
                use tauri::menu::{Menu, MenuItem};
                use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
                let show_item = MenuItem::with_id(app, "tray-show", "显示 Apix", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "tray-quit", "退出", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
                let mut tray = TrayIconBuilder::new().menu(&menu).tooltip("Apix");
                if let Some(icon) = app.default_window_icon() {
                    tray = tray.icon(icon.clone());
                }
                tray.on_menu_event(|app, event| match event.id.as_ref() {
                        "tray-show" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.unminimize();
                                let _ = w.set_focus();
                            }
                        }
                        "tray-quit" => exit_guard::request(app),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                            if let Some(w) = tray.app_handle().get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.unminimize();
                                let _ = w.set_focus();
                            }
                        }
                    })
                    .build(app)?;
            }


            // apply persisted autostart preference at boot
            {
                let autostart = std::fs::read_to_string(user_data_dir().join("settings.json"))
                    .ok()
                    .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
                    .and_then(|v| v.get("autostart").and_then(|c| c.as_bool()))
                    .unwrap_or(false);
                let _ = apply_autostart(&app.handle(), autostart);
            }

            // Windows 11 rounded window chrome (WeCom-style): frameless windows
            // skip DWM's automatic corner rounding, leaving square corners and a
            // broken three-sided frame line. Opting into ROUND restores uniform
            // clipping + frame + shadow on all four edges. No-op pre-Win11.
            #[cfg(target_os = "windows")]
            {
                use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
                use windows_sys::Win32::UI::WindowsAndMessaging::{
                    SetWindowLongPtrW, GetWindowLongPtrW, CallWindowProcW,
                    GetWindowLongW, SetWindowLongW, SetWindowPos,
                    GWLP_WNDPROC, GWL_EXSTYLE, WM_NCCALCSIZE,
                    SWP_FRAMECHANGED, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_NOACTIVATE,
                };
                // tao applies WS_EX_WINDOWEDGE unconditionally at creation; on
                // Win10 DWM paints it as a black 1px frame line. It must be
                // stripped AND kept stripped — the NCCALCSIZE subclass alone
                // does not suppress its painting. (Regression of ea23903.)
                const WS_EX_WINDOWEDGE: i32 = 0x00000100;
                static PREV_WNDPROC: std::sync::atomic::AtomicIsize =
                    std::sync::atomic::AtomicIsize::new(0);
                use windows_sys::Win32::Foundation::{HWND, WPARAM, LPARAM, LRESULT};
                const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
                const DWMWCP_ROUND: u32 = 2;
                const DWMWA_BORDER_COLOR: u32 = 34;
                const DWMWA_COLOR_NONE: u32 = 0xFFFFFFFF;

                unsafe extern "system" fn nc_subclass_proc(
                    hwnd: HWND,
                    msg: u32,
                    wparam: WPARAM,
                    lparam: LPARAM,
                ) -> LRESULT {
                    if msg == WM_NCCALCSIZE && wparam != 0 {
                        // Opportunistic re-strip: some window operations (resize,
                        // snap, dpi change) can reassert WINDOWEDGE. Cheap guard —
                        // only written when the bit is actually present.
                        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
                        if ex & WS_EX_WINDOWEDGE != 0 {
                            SetWindowLongW(hwnd, GWL_EXSTYLE, ex & !WS_EX_WINDOWEDGE);
                        }
                        // wparam TRUE: lparam points to NCCALCSIZE_PARAMS whose
                        // first RECT is the proposed window rect. Returning 0
                        // without shrinking it makes the client area cover the
                        // full rect incl. the invisible resize-border ring, so
                        // no transparent ring exposes the dense inner shadow.
                        return 0;
                    }
                    let prev = PREV_WNDPROC.load(std::sync::atomic::Ordering::SeqCst);
                    if prev == 0 {
                        return windows_sys::Win32::UI::WindowsAndMessaging::DefWindowProcW(hwnd, msg, wparam, lparam);
                    }
                    let f: windows_sys::Win32::UI::WindowsAndMessaging::WNDPROC = std::mem::transmute(prev);
                    CallWindowProcW(f, hwnd, msg, wparam, lparam)
                }

                if let Some(win) = app.get_webview_window("main") {
                    if let Ok(hwnd) = win.hwnd() {
                        let raw = hwnd.0 as HWND;
                        unsafe {
                            let pref: u32 = DWMWCP_ROUND;
                            let border: u32 = DWMWA_COLOR_NONE;
                            DwmSetWindowAttribute(
                                raw,
                                DWMWA_WINDOW_CORNER_PREFERENCE,
                                &pref as *const u32 as *const _,
                                std::mem::size_of::<u32>() as u32,
                            );
                            DwmSetWindowAttribute(
                                raw,
                                DWMWA_BORDER_COLOR,
                                &border as *const u32 as *const _,
                                std::mem::size_of::<u32>() as u32,
                            );
                            let prev = GetWindowLongPtrW(raw, GWLP_WNDPROC);
                            PREV_WNDPROC.store(prev, std::sync::atomic::Ordering::SeqCst);
                            SetWindowLongPtrW(raw, GWLP_WNDPROC, nc_subclass_proc as usize as isize);
                            // Initial strip + force frame recalc (must be in-process;
                            // cross-process exstyle edits are silently swallowed).
                            let ex = GetWindowLongW(raw, GWL_EXSTYLE);
                            if ex & WS_EX_WINDOWEDGE != 0 {
                                SetWindowLongW(raw, GWL_EXSTYLE, ex & !WS_EX_WINDOWEDGE);
                            }
                            SetWindowPos(
                                raw,
                                std::ptr::null_mut(),
                                0,
                                0,
                                0,
                                0,
                                SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                            );
                        }
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            core::notebook::notebook_choose,
            core::notebook::notebook_load,
            core::notebook::notebook_save,
            core::notebook::notebook_export,
            ipc::settings_get,
            ipc::settings_set,
            core::runtime_status::runtime_status,
            core::runtime_status::install::runtime_install,
            core::runtime_status::install::runtime_cancel,
            core::runtime_status::runtime_pick_node_folder,
            core::runtime_status::runtime_clear_node_override,
            core::app_update::app_version,
            core::app_update::app_update_check,
            core::app_update::app_open_release,
            ipc::projects_list,
            ipc::projects_add,
            ipc::projects_remove,
            ipc::projects_set_archived,
            ipc::projects_rename,
            ipc::projects_set_pinned,
            ipc::sessions_scan,
            ipc::sessions_rename,
            ipc::sessions_delete,
            ipc::sessions_archive,
            ipc::sessions_list_archived,
            ipc::sessions_restore_archived,
            ipc::sessions_search,
            ipc::files_list,
            ipc::files_read,
            ipc::reveal_path,
            ipc::open_path,
            ipc::thinking_durations_write,
            ipc::debug_append_ui_log,
            ipc::pick_folder,
            ipc::files_write,
            ipc::files_stat,
            ipc::files_search,
            ipc::files_mention_index,
            ipc::arsenal_scan,
            extension_ipc::skill_action,
            extension_ipc::skill_assign,
            extension_ipc::mcp_list_configs,
            extension_ipc::mcp_change,
            extension_ipc::mcp_check,
            extension_ipc::github_author_list,
            extension_ipc::github_author_lookup,
            extension_ipc::github_author_change,
            extension_ipc::channels_list,
            extension_ipc::channels_change,
            extension_ipc::channels_url,
            extension_ipc::channels_dismiss,
            ipc::providers_list,
            ipc::provider_save,
            ipc::provider_delete,
            ipc::provider_fetch_models,
            ipc::qoder_setup,
            ipc::qoder_status,
            ipc::usage_scan,
            ipc::sessions_read_history,
        ipc::sessions_scan_one,
            ipc::sessions_read_tool_image,
            ipc::paste_file_write,
            ipc::paste_file_read,
            ipc::paste_file_delete,
            ipc::debug_emit_test,
            ipc::company_list_employees,
            ipc::company_upsert_employee,
            ipc::company_leader_card,
            ipc::company_delete_employee,
            ipc::company_set_avatar,
            ipc::company_room_cover,
            ipc::company_set_room_cover,
            ipc::company_list_rooms,
            ipc::company_create_room,
            ipc::company_room_team,
            core::company::group_folder::company_pick_group_folder,
            ipc::company_update_room,
            ipc::company_archive_room,
            ipc::company_list_messages,
            ipc::company_search_messages,
            ipc::company_list_turns,
            ipc::company_list_employee_turns,
            outbox::drafts::draft_policy,
            outbox::drafts::draft_record,
            outbox::interruption::chat_interruptions,
            outbox::chat_outbox_load,
            outbox::chat_outbox_save,
            exit_guard::app_exit_inspect,
            exit_guard::app_exit_background,
            exit_guard::app_exit_finish,
            work_ipc::company_file_version,
            work_ipc::company_scene,
            work_ipc::company_project_baseline,
            work_ipc::company_picture,
            work_ipc::company_lead_preview,
            work_ipc::company_plan_preview,
            work_ipc::company_directory_status,
            work_ipc::company_text_rebuild,
            work_ipc::company_directory_review,
            work_ipc::company_attempt_evidence,
            work_ipc::company_usage,
            work_ipc::company_usage_limit,
            work_ipc::company_plans,
            work_ipc::company_plan_start,
            work_ipc::company_proposal_discard,
            work_ipc::company_help_decide,
            work_ipc::company_plan_revise,
            work_ipc::company_plan_control,
            work_ipc::company_plan_reassign,
            work_ipc::company_suggest_assignees,
            work_ipc::company_quality_rework,
            work_ipc::company_project_notes,
            work_ipc::company_knowledge,
            ipc::company_send,
            ipc::company_retry_turn,
            ipc::company_stop,
            ipc::company_mark_read,
            ipc::company_pending_memories,
            ipc::company_patch_profile,
            ipc::company_memory_counts,
            ipc::company_memory,
            ipc::company_memory_write,
            ipc::company_archive_facts,
            ipc::company_memory_delete,
            ipc::company_memory_accept,
            ipc::company_hr_ensure,
            ipc::pi_spawn_session,
            ipc::pi_prompt,
            ipc::pi_abort,
            ipc::pi_steer,
            ipc::pi_set_model,
            ipc::pi_enhance,
            ipc::pi_get_state,
            ipc::pi_rekey_session,
            ipc::pi_get_stats,
            ipc::pi_navigate_tree,
            ipc::pi_fork_session,
            ipc::pi_resolve_user_entry,
            ipc::pi_export_html,
            ipc::pi_import_scan,
            ipc::pi_import_run,
            ipc::pi_security_answer,
            ipc::security_get_level,
            ipc::security_set_level,
            ipc::pi_destroy_session,
            ipc::terminal_spawn,
            ipc::terminal_write,
            ipc::terminal_resize,
            ipc::terminal_close,
            ipc::git_is_repo,
            ipc::git_branches,
            ipc::git_status,
            ipc::git_log,
            ipc::git_diff_file,
            ipc::git_stage,
            ipc::git_unstage,
            ipc::git_push,
            ipc::git_pull,
            ipc::git_fetch,
            ipc::git_discard,
            ipc::git_commit,
            ipc::git_checkout,
            ipc::git_create_branch,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Apix")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if let Some(state) = app.try_state::<std::sync::Arc<ipc::AppState>>() {
                    if !state.exit_permit.swap(false,std::sync::atomic::Ordering::AcqRel) {
                        api.prevent_exit();
                        exit_guard::request(app);
                    }
                }
            }
        });
}
