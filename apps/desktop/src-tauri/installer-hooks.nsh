; Кастомные NSIS-хуки установщика и деинсталлятора Nodus (#1602).
; Работают строго в HKCU и профиле текущего пользователя (без прав админа).

!macro NODUS_CLEAN_ZOMBIE_STATE _PROD_NAME _UNINST_KEY _MANUPROD_KEY
  ; 1. Защита от «зомби-записи» удаления: если в реестре есть UninstallString,
  ;    но сам uninstall.exe отсутствует на диске — удаляем битую запись из HKCU,
  ;    чтобы PageReinstall не пытался запустить пропавший uninstall.exe.
  ReadRegStr $0 HKCU "${_UNINST_KEY}" "UninstallString"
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
      DeleteRegKey HKCU "${_UNINST_KEY}"
      DeleteRegKey HKCU "${_MANUPROD_KEY}"
    ${EndIf}
  ${EndIf}

  ; 2. Чистим битую запись автозапуска в HKCU\Run (формат `"<exe>" --autostart` или без кавычек),
  ;    если целевой .exe отсутствует на диске.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${_PROD_NAME}"
  ${If} $0 != ""
    StrCpy $1 ""
    StrCpy $2 $0 1
    ${If} $2 == '"'
      StrCpy $0 $0 "" 1
      StrCpy $3 0
      ${Do}
        StrCpy $4 $0 1 $3
        ${If} $4 == ""
        ${OrIf} $4 == '"'
          StrCpy $1 $0 $3
          ${ExitDo}
        ${EndIf}
        IntOp $3 $3 + 1
      ${Loop}
    ${Else}
      StrCpy $3 0
      ${Do}
        StrCpy $4 $0 1 $3
        ${If} $4 == ""
        ${OrIf} $4 == " "
          StrCpy $1 $0 $3
          ${ExitDo}
        ${EndIf}
        IntOp $3 $3 + 1
      ${Loop}
    ${EndIf}
    ${If} $1 == ""
    ${OrIfNot} ${FileExists} "$1"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${_PROD_NAME}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${_PROD_NAME}"
    ${EndIf}
  ${EndIf}
!macroend

; В интерактивном режиме выполняем очистку ДО PageReinstall (экрана «Уже установлено»).
; Подключается до !define PRODUCTNAME/UNINSTKEY в installer.nsi, поэтому передаём константы явно.
Page custom NodusPreReinstallGuard

Function NodusPreReinstallGuard
  !insertmacro NODUS_CLEAN_ZOMBIE_STATE "Nodus" "Software\Microsoft\Windows\CurrentVersion\Uninstall\Nodus" "Software\nodus\Nodus"
  Abort
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; 1. Завершаем зависший процесс оболочки и дочерние WebView2, чтобы не блокировали файлы.
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM "${MAINBINARYNAME}.exe" /T'
  Pop $0
  Pop $1
  Sleep 300

  ; 2. В тихом режиме (/S) Page custom не вызывается — повторяем очистку здесь.
  !insertmacro NODUS_CLEAN_ZOMBIE_STATE "${PRODUCTNAME}" "${UNINSTKEY}" "${MANUPRODUCTKEY}"

  ; 3. Сбрасываем старую регистрацию схемы nodus:// только для основного клиента,
  ;    чтобы бета-сборка (by.nodus.desktop.beta) не затирала схему стабильного.
  ${If} "${BUNDLEID}" == "by.nodus.desktop"
    DeleteRegKey HKCU "Software\Classes\nodus"
  ${EndIf}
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

    ${If} "${BUNDLEID}" == "by.nodus.desktop"
      DeleteRegKey HKCU "Software\Classes\nodus"
    ${EndIf}

    SetShellVarContext current
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
    RmDir /r "$APPDATA\${BUNDLEID}"
  ${EndIf}
!macroend
