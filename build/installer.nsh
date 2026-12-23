; Steez installer additions (electron-builder includes build/installer.nsh automatically).
; Always install for the current Windows user: skips the "Only for me / Anyone who uses this
; computer" page, so there is never an admin prompt, and updates find the folder in HKCU.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; ─── Works with a full C: drive ───────────────────────────────────────────────────────────────
; electron-builder unpacks the whole app (~460 MB) into the Temp folder on C:, whatever drive was
; picked, and ignores errors. With a full C: that "installed" Steez without Steez.exe, and Windows
; answered "Missing Shortcut: searching for Steez.exe". Instead, Steez:
;   1. checks the free space on the drive it is installed to,
;   2. unpacks next to the install folder (same drive) and checks that every file is there,
;   3. only then removes the old version and moves the new files in.
; If 1 or 2 fails it says why, and the version that was installed is left as it was.
; This runs from customCheckAppRunning: the last hook before the old version is removed.
!include "getProcessInfo.nsh"
Var pid

!ifndef BUILD_UNINSTALLER
  !include "FileFunc.nsh"
  Var steezWork    ; <install folder>-setup-temp, removed at the end
  Var steezOldTemp ; Temp folder for the old version's uninstaller, on that version's own drive
  Var steezTmp     ; this process's own TMP / TEMP, put back afterwards
  Var steezTemp
!endif

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  !ifndef BUILD_UNINSTALLER
    !include "unpackOnInstallDrive.nsh"
    !insertmacro steezUnpack
  !endif
!macroend
