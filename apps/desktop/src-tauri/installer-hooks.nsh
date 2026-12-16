; Кастомные NSIS-хуки установщика и деинсталлятора Nodus (#1602).
; Работают строго в HKCU и профиле текущего пользователя (без прав админа).

!macro NSIS_HOOK_PREINSTALL
  ; 1. Завершаем зависший процесс оболочки и дочерние WebView2, чтобы не блокировали файлы.
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM "${MAINBINARYNAME}.exe" /T'
  Pop $0
  Pop $1
  Sleep 300

  ; 2. Защита от «зомби-записи» удаления: если в реестре есть UninstallString,
  ;    но сам uninstall.exe отсутствует на диске — удаляем битую запись из HKCU,
  ;    чтобы новая установка прошла начисто и восстановила удаление в Windows.
  ReadRegStr $0 HKCU "${UNINSTKEY}" "UninstallString"
  ${If} $0 != ""
    StrCpy $1 $0 1
    ${If} $1 == '"'
      StrCpy $0 $0 "" 1
      StrLen $2 $0
      ${If} $2 > 0
        IntOp $2 $2 - 1
        StrCpy $0 $0 $2
      ${EndIf}
    ${EndIf}
    ${IfNot} ${FileExists} "$0"
      DeleteRegKey HKCU "${UNINSTKEY}"
      DeleteRegKey HKCU "${MANUPRODUCTKEY}"
    ${EndIf}
  ${EndIf}

  ; 3. Сбрасываем старую регистрацию схемы nodus://, чтобы установщик прописал актуальную.
  DeleteRegKey HKCU "Software\Classes\nodus"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Завершаем запущенную оболочку и её WebView2 до удаления файлов и профиля.
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM "${MAINBINARYNAME}.exe" /T'
  Pop $0
  Pop $1
  Sleep 300
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; При полном удалении (не при автообновлении) вычищаем все хвосты в HKCU и AppData.
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${PRODUCTNAME}"
    DeleteRegKey HKCU "Software\Classes\nodus"

    SetShellVarContext current
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
    RmDir /r "$APPDATA\${BUNDLEID}"
  ${EndIf}
!macroend
