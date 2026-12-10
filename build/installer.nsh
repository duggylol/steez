; Steez installer additions (electron-builder includes build/installer.nsh automatically).
; Always install for the current Windows user: skips the "Only for me / Anyone who uses this
; computer" page, so there is never an admin prompt, and updates find the folder in HKCU.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend
