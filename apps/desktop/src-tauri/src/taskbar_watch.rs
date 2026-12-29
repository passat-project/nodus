//! Наблюдатель системных Win32-событий главного окна (#1425, #2014):
//! - `TaskbarCreated` (перезапуск `explorer.exe`) — переприменяет оверлей-бейдж
//!   панели задач (`badge::reapply`) и восстанавливает плашку таймера;
//! - `WM_POWERBROADCAST` (`PBT_APMRESUMEAUTOMATIC` / `PBT_APMRESUMESUSPEND`,
//!   а также `PBT_POWERSETTINGCHANGE` для `GUID_CONSOLE_DISPLAY_STATE` в
//!   Modern Standby S0ix) — восстанавливает плашку таймера после сна/включения экрана;
//! - `WM_DISPLAYCHANGE` — восстанавливает плашку таймера при смене дисплеев.
//!
//! Используется безопасный Win32-сабклассинг `SetWindowSubclass` на окне `"main"`
//! без подмены `GWLP_WNDPROC` и без конфликтов с `tao`/`wry`.

use tauri::AppHandle;

#[cfg(windows)]
mod win {
    use std::sync::atomic::{AtomicU32, Ordering};

    use tauri::{AppHandle, Manager};
    use windows::core::{w, GUID};
    use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Power::{
        RegisterPowerSettingNotification, UnregisterPowerSettingNotification, HPOWERNOTIFY,
        POWERBROADCAST_SETTING,
    };
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        RegisterWindowMessageW, DEVICE_NOTIFY_WINDOW_HANDLE, WM_DISPLAYCHANGE, WM_NCDESTROY,
        WM_POWERBROADCAST,
    };

    use crate::timer_widget_recovery::{
        classify_power_broadcast, PowerRecoveryTrigger, PBT_POWERSETTINGCHANGE_U32,
    };

    /// Уникальный идентификатор сабкласса Nodus (исключает коллизии с tao/плагинами).
    const SUBCLASS_ID: usize = 0x4E4F_4455;

    /// Официальный Microsoft GUID `GUID_CONSOLE_DISPLAY_STATE`
    /// (`{6FE69556-704A-47A0-8F24-C28D936FDA47}`): 0 = Off, 1 = On, 2 = Dimmed.
    /// Критичен для Modern Standby (S0ix), где классический `PBT_APMRESUMEAUTOMATIC`
    /// при гашении/включении экрана может не приходить.
    pub(super) const GUID_CONSOLE_DISPLAY_STATE: GUID =
        GUID::from_u128(0x6FE6_9556_704A_47A0_8F24_C28D_936F_DA47);

    /// Идентификатор системного сообщения `TaskbarCreated` (регистрируется один раз).
    static TASKBAR_CREATED_MSG: AtomicU32 = AtomicU32::new(0);

    /// Состояние сабкласса главного окна, освобождаемое ровно один раз в `WM_NCDESTROY`.
    struct SubclassState {
        /// Дескриптор приложения Tauri для постановки задач на главный поток.
        app: AppHandle,
        /// Регистрация `RegisterPowerSettingNotification` (освобождается при уничтожении окна).
        power_notify: Option<HPOWERNOTIFY>,
    }

    /// Подключает сабкласс к главному окну `"main"` для перехвата системных событий
    /// панели задач, питания (сон/Modern Standby) и дисплеев.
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
        } else {
            TASKBAR_CREATED_MSG.store(msg, Ordering::Relaxed);
        }

        // SAFETY: `hwnd` принадлежит главному окну процесса, `GUID_CONSOLE_DISPLAY_STATE`
        // имеет статическое время жизни; полученный `HPOWERNOTIFY` снимается в `WM_NCDESTROY`
        // или немедленно ниже при отказе `SetWindowSubclass`.
        let power_notify = match unsafe {
            RegisterPowerSettingNotification(
                HANDLE(hwnd.0),
                &GUID_CONSOLE_DISPLAY_STATE,
                DEVICE_NOTIFY_WINDOW_HANDLE,
            )
        } {
            Ok(handle) => Some(handle),
            Err(e) => {
                log::warn!("taskbar_watch: RegisterPowerSettingNotification не удалось: {e}");
                None
            }
        };

        let boxed = Box::new(SubclassState {
            app: app.clone(),
            power_notify,
        });
        let ptr = Box::into_raw(boxed);
        // SAFETY: `hwnd` принадлежит главному окну процесса, `ptr` освобождается в `WM_NCDESTROY`
        // или немедленно ниже, если `SetWindowSubclass` вернул `false`.
        let ok = unsafe { SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, ptr as usize) };
        if !ok.as_bool() {
            // SAFETY: сабкласс не установлен, указателем владеем только мы.
            let state = unsafe { Box::from_raw(ptr) };
            if let Some(handle) = state.power_notify {
                let _ = unsafe { UnregisterPowerSettingNotification(handle) };
            }
            log::warn!("taskbar_watch: SetWindowSubclass не удалось установить");
        }
    }

    /// Безопасно извлекает значение `DWORD` из `POWERBROADCAST_SETTING`,
    /// если сообщение относится к `GUID_CONSOLE_DISPLAY_STATE`.
    /// Читает поля строго через сырой указатель (без создания `&POWERBROADCAST_SETTING`
    /// поверх C-структуры с гибким массивом `Data: [u8; 1]`).
    pub(super) unsafe fn extract_console_display_state(
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> Option<u32> {
        if wparam.0 != PBT_POWERSETTINGCHANGE_U32 as usize || lparam.0 == 0 {
            return None;
        }
        let raw = lparam.0 as *const POWERBROADCAST_SETTING;
        let power_setting = std::ptr::addr_of!((*raw).PowerSetting).read_unaligned();
        let data_len = std::ptr::addr_of!((*raw).DataLength).read_unaligned();
        if power_setting != GUID_CONSOLE_DISPLAY_STATE
            || (data_len as usize) < std::mem::size_of::<u32>()
        {
            return None;
        }
        // Поле `Data` в структуре Win32 — гибкий массив `[u8; 1]`, за которым
        // гарантированно лежат `DataLength` (>= 4) байт полезной нагрузки `DWORD`.
        let data_ptr = std::ptr::addr_of!((*raw).Data).cast::<[u8; 4]>();
        let bytes = data_ptr.read_unaligned();
        Some(u32::from_le_bytes(bytes))
    }

    /// Обработчик Win32-сообщений сабкласса: реагирует на `TaskbarCreated`,
    /// `WM_POWERBROADCAST`, `WM_DISPLAYCHANGE` и освобождает ресурсы на `WM_NCDESTROY`.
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
            // `badge::reapply` и восстановление плашки выносим из синхронного `WndProc`.
            let app = unsafe { (&*(dw_ref_data as *const SubclassState)).app.clone() };
            let app_for_badge = app.clone();
            log::info!("taskbar_watch: получено TaskbarCreated — переприменяем бейдж и плашку");
            if let Err(e) = app.run_on_main_thread(move || crate::badge::reapply(&app_for_badge)) {
                log::warn!("taskbar_watch: не удалось запланировать переприменение бейджа: {e}");
            }
            crate::timer_widget::schedule_recovery(&app, "taskbar_created");
        } else if msg == WM_POWERBROADCAST && dw_ref_data != 0 {
            let display_state = unsafe { extract_console_display_state(wparam, lparam) };
            if let Some(trigger) = classify_power_broadcast(wparam.0, display_state) {
                let app = unsafe { (&*(dw_ref_data as *const SubclassState)).app.clone() };
                let reason = match trigger {
                    PowerRecoveryTrigger::Resume => "power_resume",
                    PowerRecoveryTrigger::DisplayOn => "display_on",
                };
                log::info!("taskbar_watch: системное событие питания ({reason})");
                crate::timer_widget::schedule_recovery(&app, reason);
            }
        } else if msg == WM_DISPLAYCHANGE && dw_ref_data != 0 {
            let app = unsafe { (&*(dw_ref_data as *const SubclassState)).app.clone() };
            crate::timer_widget::schedule_recovery(&app, "display_change");
        }
        if msg == WM_NCDESTROY {
            // SAFETY: освобождаем `Box<SubclassState>` и `HPOWERNOTIFY` ровно один раз
            // и только при подтверждённом снятии сабкласса.
            let removed = unsafe { RemoveWindowSubclass(hwnd, Some(subclass_proc), uid_subclass) };
            if removed.as_bool() && dw_ref_data != 0 {
                let state = unsafe { Box::from_raw(dw_ref_data as *mut SubclassState) };
                if let Some(handle) = state.power_notify {
                    let _ = unsafe { UnregisterPowerSettingNotification(handle) };
                }
            }
        }
        // SAFETY: передаём управление следующему обработчику в цепочке сабклассов.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }
}

/// Устанавливает наблюдатель системных событий Windows на главное окно (no-op вне Windows).
pub fn install(app: &AppHandle) {
    #[cfg(windows)]
    win::install(app);
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(all(test, windows))]
mod tests {
    use super::win::*;
    use windows::core::w;
    use windows::Win32::Foundation::{HANDLE, LPARAM, WPARAM};
    use windows::Win32::System::Power::{
        RegisterPowerSettingNotification, UnregisterPowerSettingNotification,
        POWERBROADCAST_SETTING,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, DEVICE_NOTIFY_WINDOW_HANDLE, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_POPUP,
    };

    /// Живой тест Win32: регистрация и снятие `GUID_CONSOLE_DISPLAY_STATE` на реальном HWND
    /// и разбор `POWERBROADCAST_SETTING` работают без ошибок и утечек.
    #[test]
    fn win32_подписка_на_состояние_дисплея_и_парсинг_пакета() {
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("STATIC"),
                w!("nodus-power-test"),
                WS_POPUP,
                0,
                0,
                16,
                16,
                None,
                None,
                None,
                None,
            )
            .expect("тестовое окно для RegisterPowerSettingNotification")
        };
        let handle = unsafe {
            RegisterPowerSettingNotification(
                HANDLE(hwnd.0),
                &GUID_CONSOLE_DISPLAY_STATE,
                DEVICE_NOTIFY_WINDOW_HANDLE,
            )
            .expect("подписка на GUID_CONSOLE_DISPLAY_STATE должна регистрироваться")
        };
        unsafe {
            UnregisterPowerSettingNotification(handle)
                .expect("снятие подписки должно проходить чисто");
            let _ = DestroyWindow(hwnd);
        }

        // Проверяем извлечение значения `PowerMonitorOn` (1) из выровненного буфера Win32.
        #[repr(C)]
        struct PbsU32 {
            header: POWERBROADCAST_SETTING,
            // `POWERBROADCAST_SETTING` содержит `Data: [u8; 1]` с 3 байтами паддинга;
            // гарантируем достаточный хвост буфера для чтения `DWORD`.
            _tail: [u8; 4],
        }
        let mut buf = PbsU32 {
            header: POWERBROADCAST_SETTING {
                PowerSetting: GUID_CONSOLE_DISPLAY_STATE,
                DataLength: 4,
                Data: [0],
            },
            _tail: [0; 4],
        };
        unsafe {
            let ptr = std::ptr::addr_of_mut!(buf.header.Data) as *mut u8;
            std::ptr::copy_nonoverlapping(1u32.to_le_bytes().as_ptr(), ptr, 4);
            let parsed = extract_console_display_state(
                WPARAM(crate::timer_widget_recovery::PBT_POWERSETTINGCHANGE_U32 as usize),
                LPARAM(std::ptr::addr_of!(buf.header) as isize),
            );
            assert_eq!(parsed, Some(1));
        }
    }
}
