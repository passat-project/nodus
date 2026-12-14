//! Отслеживание восстановления панели задач Windows (`TaskbarCreated`, #1425).
//!
//! При перезапуске `explorer.exe` Windows сбрасывает оверлей-иконки панели задач
//! (`ITaskbarList3::SetOverlayIcon`) и рассылает всем окнам верхнего уровня
//! зарегистрированное сообщение `TaskbarCreated`. Безопасный Win32-сабклассинг
//! (`SetWindowSubclass`, без подмены `GWLP_WNDPROC` и конфликтов с `tao`/`wry`)
//! ловит это сообщение и переприменяет кэшированный бейдж `badge::reapply`.

use tauri::AppHandle;

#[cfg(windows)]
mod win {
    use std::sync::atomic::{AtomicU32, Ordering};

    use tauri::{AppHandle, Manager};
    use windows::core::w;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{RegisterWindowMessageW, WM_NCDESTROY};

    /// Уникальный идентификатор сабкласса Nodus (исключает коллизии с tao/плагинами).
    const SUBCLASS_ID: usize = 0x4E4F_4455;

    /// Идентификатор системного сообщения `TaskbarCreated` (регистрируется один раз).
    static TASKBAR_CREATED_MSG: AtomicU32 = AtomicU32::new(0);

    /// Подключает сабкласс к главному окну `"main"` для перехвата `TaskbarCreated`.
    pub fn install(app: &AppHandle) {
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let Ok(raw_hwnd) = win.hwnd() else {
            log::warn!("taskbar_watch: не удалось получить HWND главного окна");
            return;
        };
        let hwnd = HWND(raw_hwnd.0);
        // SAFETY: строковый литерал `w!("TaskbarCreated")` — валидный null-terminated UTF-16.
        let msg = unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) };
        if msg == 0 {
            log::warn!("taskbar_watch: RegisterWindowMessageW(TaskbarCreated) вернул 0");
            return;
        }
        TASKBAR_CREATED_MSG.store(msg, Ordering::Relaxed);

        let boxed = Box::new(app.clone());
        let ptr = Box::into_raw(boxed);
        // SAFETY: `hwnd` принадлежит главному окну процесса, `ptr` освобождается в `WM_NCDESTROY`
        // или немедленно ниже, если `SetWindowSubclass` вернул `false`.
        let ok = unsafe { SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, ptr as usize) };
        if !ok.as_bool() {
            // SAFETY: сабкласс не установлен, указателем владеем только мы.
            unsafe {
                drop(Box::from_raw(ptr));
            }
            log::warn!("taskbar_watch: SetWindowSubclass не удалось установить");
        }
    }

    /// Обработчик Win32-сообщений сабкласса: реагирует только на `TaskbarCreated` и `WM_NCDESTROY`.
    unsafe extern "system" fn subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        uid_subclass: usize,
        dw_ref_data: usize,
    ) -> LRESULT {
        let created_msg = TASKBAR_CREATED_MSG.load(Ordering::Relaxed);
        if created_msg != 0 && msg == created_msg && dw_ref_data != 0 {
            // SAFETY: клонируем `AppHandle` (инкремент `Arc` без Win32/COM вызовов),
            // чтобы ссылка на `dw_ref_data` умерла до любых внешних вызовов, а сам
            // `badge::reapply` (COM `SetOverlayIcon`/`Shell_NotifyIconW`) выносим из
            // синхронного `WndProc` в event loop — исключает UAF при реентерабельном `WM_NCDESTROY`.
            let app = unsafe { (&*(dw_ref_data as *const AppHandle)).clone() };
            let app_for_task = app.clone();
            log::info!("taskbar_watch: получено TaskbarCreated — планируем переприменение бейджа");
            if let Err(e) = app.run_on_main_thread(move || crate::badge::reapply(&app_for_task)) {
                log::warn!("taskbar_watch: не удалось запланировать переприменение бейджа: {e}");
            }
        }
        if msg == WM_NCDESTROY {
            // SAFETY: освобождаем `Box<AppHandle>` ровно один раз и только при
            // подтверждённом снятии сабкласса.
            let removed = unsafe { RemoveWindowSubclass(hwnd, Some(subclass_proc), uid_subclass) };
            if removed.as_bool() && dw_ref_data != 0 {
                unsafe {
                    drop(Box::from_raw(dw_ref_data as *mut AppHandle));
                }
            }
        }
        // SAFETY: передаём управление следующему обработчику в цепочке сабклассов.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }
}

/// Устанавливает наблюдатель `TaskbarCreated` на главное окно (no-op вне Windows).
pub fn install(app: &AppHandle) {
    #[cfg(windows)]
    win::install(app);
    #[cfg(not(windows))]
    let _ = app;
}
