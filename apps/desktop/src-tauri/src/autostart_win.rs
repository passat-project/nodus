//! Нативный Win32-слой автозапуска Nodus (#1493):
//! - прямое чтение и запись `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`;
//! - чтение и обновление `Explorer\StartupApproved\Run` (Диспетчер задач Windows);
//! - регистрация и снятие Win32 Restart Manager (`RegisterApplicationRestart`).

#[cfg(windows)]
mod platform {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows::Win32::System::Recovery::{
        RegisterApplicationRestart, UnregisterApplicationRestart, RESTART_NO_CRASH,
        RESTART_NO_HANG, RESTART_NO_PATCH,
    };
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_QUERY_VALUE,
        KEY_SET_VALUE, REG_BINARY, REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE,
    };

    use crate::autostart::{is_startup_approved, RegistrySnapshot};

    /// Ветка автозагрузки Windows (`Run`).
    const RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// Ветка переопределений Диспетчера задач Windows (`StartupApproved\Run`).
    const STARTUP_APPROVED_SUBKEY: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    /// Канонический 12-байтовый маркер «Включено» в `StartupApproved\Run`.
    const STARTUP_APPROVED_ENABLED: [u8; 12] = [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

    /// RAII-обёртка над открытым дескриптором ключа реестра `HKEY`.
    struct RegKeyGuard(HKEY);

    impl Drop for RegKeyGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }

    /// Преобразует Rust-строку в UTF-16 с завершающим нулём для Win32 API.
    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    /// Читает тип и сырые байты значения из указанного раздела реестра.
    fn read_reg_raw(
        root: HKEY,
        subkey: &str,
        value_name: &str,
    ) -> Option<(REG_VALUE_TYPE, Vec<u8>)> {
        let subkey_w = to_wide(subkey);
        let mut hkey = HKEY::default();
        let status = unsafe {
            RegOpenKeyExW(
                root,
                PCWSTR(subkey_w.as_ptr()),
                Some(0),
                KEY_QUERY_VALUE,
                &mut hkey,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let _guard = RegKeyGuard(hkey);

        let name_w = to_wide(value_name);
        let mut val_type = REG_VALUE_TYPE::default();
        let mut byte_len: u32 = 0;
        let query_len = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut val_type),
                None,
                Some(&mut byte_len),
            )
        };
        if query_len != ERROR_SUCCESS || byte_len == 0 {
            return None;
        }

        let mut buf = vec![0u8; byte_len as usize];
        let query_data = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut val_type),
                Some(buf.as_mut_ptr()),
                Some(&mut byte_len),
            )
        };
        if query_data != ERROR_SUCCESS {
            return None;
        }
        buf.truncate(byte_len as usize);
        Some((val_type, buf))
    }

    /// Читает строковое значение (`REG_SZ` / `REG_EXPAND_SZ`) из раздела реестра.
    fn read_reg_string(root: HKEY, subkey: &str, value_name: &str) -> Option<String> {
        let (val_type, bytes) = read_reg_raw(root, subkey, value_name)?;
        if val_type != REG_SZ && val_type != REG_EXPAND_SZ {
            return None;
        }
        let mut units: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&chunk| u16::from_le_bytes(chunk))
            .collect();
        while units.last() == Some(&0) {
            units.pop();
        }
        Some(String::from_utf16_lossy(&units))
    }

    /// Читает бинарное значение (`REG_BINARY`) из `StartupApproved\Run`.
    fn read_reg_bytes(root: HKEY, subkey: &str, value_name: &str) -> Option<Vec<u8>> {
        let (val_type, bytes) = read_reg_raw(root, subkey, value_name)?;
        if val_type != REG_BINARY {
            return None;
        }
        Some(bytes)
    }

    /// Снимает текущее состояние автозапуска из `HKCU` и `HKLM`.
    pub(crate) fn read_registry_snapshot(app_name: &str) -> RegistrySnapshot {
        let hkcu_value = read_reg_string(HKEY_CURRENT_USER, RUN_SUBKEY, app_name);
        let hkcu_approved_bytes =
            read_reg_bytes(HKEY_CURRENT_USER, STARTUP_APPROVED_SUBKEY, app_name);
        let hklm_registered = read_reg_string(HKEY_LOCAL_MACHINE, RUN_SUBKEY, app_name).is_some();
        let hklm_approved_bytes =
            read_reg_bytes(HKEY_LOCAL_MACHINE, STARTUP_APPROVED_SUBKEY, app_name);

        RegistrySnapshot {
            hkcu_value,
            hkcu_approved: is_startup_approved(hkcu_approved_bytes.as_deref()),
            hklm_registered,
            hklm_approved: is_startup_approved(hklm_approved_bytes.as_deref()),
        }
    }

    /// Проверяет, активен ли автозапуск в `HKCU` или `HKLM` с учётом `StartupApproved`.
    pub(crate) fn is_enabled(app_name: &str) -> bool {
        let snap = read_registry_snapshot(app_name);
        (snap.hkcu_value.is_some() && snap.hkcu_approved)
            || (snap.hklm_registered && snap.hklm_approved)
    }

    /// Записывает строковую команду в `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
    pub(crate) fn write_hkcu_run(app_name: &str, command: &str) -> Result<(), String> {
        let subkey_w = to_wide(RUN_SUBKEY);
        let mut hkey = HKEY::default();
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_w.as_ptr()),
                Some(0),
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut hkey,
                None,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!("RegCreateKeyExW(HKCU\\Run): {status:?}"));
        }
        let _guard = RegKeyGuard(hkey);

        let name_w = to_wide(app_name);
        let cmd_w = to_wide(command);
        let bytes =
            unsafe { std::slice::from_raw_parts(cmd_w.as_ptr() as *const u8, cmd_w.len() * 2) };
        let set_status =
            unsafe { RegSetValueExW(hkey, PCWSTR(name_w.as_ptr()), Some(0), REG_SZ, Some(bytes)) };
        if set_status != ERROR_SUCCESS {
            return Err(format!("RegSetValueExW(HKCU\\Run): {set_status:?}"));
        }
        Ok(())
    }

    /// Сбрасывает блокировку Диспетчера задач (`StartupApproved\Run`) в состояние «Включено»,
    /// если раздел существует (точно как при явном включении автозапуска пользователем).
    pub(crate) fn set_hkcu_startup_approved_enabled(app_name: &str) -> Result<(), String> {
        let subkey_w = to_wide(STARTUP_APPROVED_SUBKEY);
        let mut hkey = HKEY::default();
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_w.as_ptr()),
                Some(0),
                KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(());
        }
        if status != ERROR_SUCCESS {
            return Err(format!("RegOpenKeyExW(StartupApproved): {status:?}"));
        }
        let _guard = RegKeyGuard(hkey);

        let name_w = to_wide(app_name);
        let set_status = unsafe {
            RegSetValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                Some(0),
                REG_BINARY,
                Some(&STARTUP_APPROVED_ENABLED),
            )
        };
        if set_status != ERROR_SUCCESS {
            return Err(format!("RegSetValueExW(StartupApproved): {set_status:?}"));
        }
        Ok(())
    }

    /// Удаляет запись автозапуска из `HKCU\...\Run` и (при наличии прав) из `HKLM\...\Run`.
    /// Если в `HKLM\...\Run` осталась активная запись, которую нельзя удалить без прав
    /// администратора, возвращает ошибку, чтобы вызывающий код залогировал причину.
    pub(crate) fn remove_run_entries(app_name: &str) -> Result<(), String> {
        let hklm_err = try_remove_hklm_run(app_name).err();
        let subkey_w = to_wide(RUN_SUBKEY);
        let mut hkey = HKEY::default();
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey_w.as_ptr()),
                Some(0),
                KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if status != ERROR_FILE_NOT_FOUND {
            if status != ERROR_SUCCESS {
                return Err(format!("RegOpenKeyExW(HKCU\\Run): {status:?}"));
            }
            let _guard = RegKeyGuard(hkey);

            let name_w = to_wide(app_name);
            let del_status = unsafe { RegDeleteValueW(hkey, PCWSTR(name_w.as_ptr())) };
            if del_status != ERROR_SUCCESS && del_status != ERROR_FILE_NOT_FOUND {
                return Err(format!("RegDeleteValueW(HKCU\\Run): {del_status:?}"));
            }
        }
        if let Some(err) = hklm_err {
            return Err(err);
        }
        Ok(())
    }

    /// Пытается удалить устаревшую запись `HKLM\...\Run` (наследие админ-запуска 1.0.31).
    /// Если записи нет — `Ok(())`; если запись реально есть, но не хватает прав — `Err`.
    pub(crate) fn try_remove_hklm_run(app_name: &str) -> Result<(), String> {
        if read_reg_string(HKEY_LOCAL_MACHINE, RUN_SUBKEY, app_name).is_none() {
            return Ok(());
        }
        let subkey_w = to_wide(RUN_SUBKEY);
        let mut hkey = HKEY::default();
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_LOCAL_MACHINE,
                PCWSTR(subkey_w.as_ptr()),
                Some(0),
                KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if status == ERROR_ACCESS_DENIED {
            return Err(
                "нет прав администратора для удаления устаревшей записи автозапуска в HKLM\\Run"
                    .into(),
            );
        }
        if status != ERROR_SUCCESS {
            return Err(format!("RegOpenKeyExW(HKLM\\Run): {status:?}"));
        }
        let _guard = RegKeyGuard(hkey);
        let name_w = to_wide(app_name);
        let del_status = unsafe { RegDeleteValueW(hkey, PCWSTR(name_w.as_ptr())) };
        if del_status != ERROR_SUCCESS && del_status != ERROR_FILE_NOT_FOUND {
            return Err(format!("RegDeleteValueW(HKLM\\Run): {del_status:?}"));
        }
        Ok(())
    }

    /// Регистрирует текущий процесс в Windows Restart Manager (`RegisterApplicationRestart`):
    /// при перезагрузке ОС Windows восстанавливает оболочку сразу после входа через `RunOnce`,
    /// минуя медленную очередь `HKCU\Run` (как Chromium/Electron/Bitrix24).
    /// Флаги исключают автоперезапуск при крэшах, зависаниях и патч-перезапуске апдейтера.
    pub(crate) fn register_restart_manager() {
        let flags = RESTART_NO_CRASH | RESTART_NO_HANG | RESTART_NO_PATCH;
        match unsafe { RegisterApplicationRestart(w!("--restart"), flags) } {
            Ok(()) => log::info!("автозапуск: Restart Manager зарегистрирован (--restart)"),
            Err(e) => log::warn!("автозапуск: RegisterApplicationRestart не удался: {e}"),
        }
    }

    /// Снимает регистрацию в Windows Restart Manager при выключении автозапуска.
    pub(crate) fn unregister_restart_manager() {
        if let Err(e) = unsafe { UnregisterApplicationRestart() } {
            log::debug!("автозапуск: UnregisterApplicationRestart: {e}");
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use crate::autostart::RegistrySnapshot;

    pub(crate) fn read_registry_snapshot(_app_name: &str) -> RegistrySnapshot {
        RegistrySnapshot::default()
    }

    pub(crate) fn is_enabled(_app_name: &str) -> bool {
        false
    }

    pub(crate) fn write_hkcu_run(_app_name: &str, _command: &str) -> Result<(), String> {
        Ok(())
    }

    pub(crate) fn set_hkcu_startup_approved_enabled(_app_name: &str) -> Result<(), String> {
        Ok(())
    }

    pub(crate) fn remove_run_entries(_app_name: &str) -> Result<(), String> {
        Ok(())
    }

    pub(crate) fn try_remove_hklm_run(_app_name: &str) -> Result<(), String> {
        Ok(())
    }

    pub(crate) fn register_restart_manager() {}

    pub(crate) fn unregister_restart_manager() {}
}

pub(crate) use platform::*;
