; Included by electron-builder's NSIS installer (electron-builder.config.cjs, nsis.include).
;
; "Start when I sign in" (the tray menu) writes a value under the user's Run
; key, named with the app's id (appId in identity.json). Uninstalling removes it, so Windows does not
; go on looking for an app that is gone. An update also runs the old
; uninstaller, silently; the setting is kept then.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
  ${endIf}
!macroend
