; Passage de la version 1.x (Electron) à la 2.x. L'ancienne version s'installait
; dans un autre dossier et range ses réglages au même endroit que la nouvelle.
!define OLD_FOLDER "$LOCALAPPDATA\Programs\livechat"

!macro NSIS_HOOK_PREINSTALL
  ${If} ${FileExists} "${OLD_FOLDER}\Uninstall LiveChat.exe"
    ; `--updated` garde les réglages ; `_?=` attend la fin.
    ExecWait '"${OLD_FOLDER}\Uninstall LiveChat.exe" /S --updated _?=${OLD_FOLDER}'
    RMDir /r "${OLD_FOLDER}"
    RMDir /r "$LOCALAPPDATA\livechat-updater"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.LiveChat"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Demandé par la mise à jour automatique de la version 1.x.
  ClearErrors
  ${GetParameters} $R0
  ${GetOptions} $R0 "--force-run" $R1
  ${IfNot} ${Errors}
    nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "--updated"
  ${EndIf}
  ClearErrors
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    RMDir /r "$APPDATA\LiveChat"
  ${EndIf}
!macroend
