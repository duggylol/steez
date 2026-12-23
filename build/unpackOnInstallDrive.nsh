; Used by build/installer.nsh, which explains why. Included from inside the install section, after
; electron-builder's own macros are defined, so the two that use Temp on C: can be replaced here.
; (If an electron-builder update renames them, !macroundef stops the build instead of silently
; going back to the old behavior.)
!ifndef APP_64
  !error "Steez's installer expects the x64 app package (APP_64)"
!endif

; Free space needed besides the unpacked app: the packed app (~200 MB) plus some room.
!define /ifndef STEEZ_EXTRA_MB 300
!define /math STEEZ_NEED_MB ${APP_64_UNPACKED_SIZE} / 1024
!define /redef /math STEEZ_NEED_MB ${STEEZ_NEED_MB} + ${STEEZ_EXTRA_MB}

; Stop before anything was changed. The old version, if there is one, still works.
!macro steezStop TEXT
  SetOutPath "$PLUGINSDIR"
  RMDir /r "$steezWork"
  MessageBox MB_OK|MB_ICONEXCLAMATION "${TEXT}" /SD IDOK
  SetErrorLevel 2
  Quit
!macroend

!macro steezUnpack
  ; "D:\Steez\" → "D:\Steez"
  StrCpy $0 $INSTDIR 1 -1
  ${if} $0 == "\"
    StrCpy $INSTDIR $INSTDIR -1
  ${endIf}
  StrCpy $steezWork "$INSTDIR-setup-temp"
  RMDir /r "$steezWork" ; left over from an interrupted setup

  ; 1. Enough room on the drive Steez goes to? (No answer, e.g. a network folder: just try.)
  ${GetRoot} "$INSTDIR" $1
  ClearErrors
  ${DriveSpace} "$1\" "/D=F /S=M" $2
  ${ifNot} ${Errors}
  ${andIf} $2 != ""
  ${andIf} $2 < ${STEEZ_NEED_MB}
    !insertmacro steezStop "There isn't enough free space on $1 to install Steez.$\r$\n$\r$\nIt needs ${STEEZ_NEED_MB} MB, and only $2 MB is free. Free up some space or pick another drive, then run this setup again."
  ${endIf}

  ; 2. Unpack on that drive, and check it before touching the old version.
  ClearErrors
  CreateDirectory "$steezWork\files"
  ${if} ${Errors}
    !insertmacro steezStop "Steez can't create files in this folder:$\r$\n$INSTDIR$\r$\n$\r$\nRun this setup again and pick another folder."
  ${endIf}
  !ifdef COMPRESS
    SetCompress off
  !endif
  File "/oname=$steezWork\app.7z" "${APP_64}"
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
  SetOutPath "$steezWork\files"
  Nsis7z::Extract "$steezWork\app.7z"
  SetOutPath "$PLUGINSDIR"
  Delete "$steezWork\app.7z"

  ${GetSize} "$steezWork\files" "/S=0K" $2 $3 $4
  IntOp $2 $2 + 64 ; rounding
  ${if} $2 < ${APP_64_UNPACKED_SIZE}
  ${orIfNot} ${FileExists} "$steezWork\files\${APP_EXECUTABLE_FILENAME}"
  ${orIfNot} ${FileExists} "$steezWork\files\resources\app.asar"
    !insertmacro steezStop "Steez couldn't be unpacked completely, so nothing was installed.$\r$\n$\r$\nThis happens when $1 runs out of space or an antivirus blocks the files. Free up some space and run this setup again."
  ${endIf}

  ; 3. The old version's uninstaller first moves its files to Temp: give it one on the same drive.
  ReadEnvStr $steezTmp "TMP"
  ReadEnvStr $steezTemp "TEMP"
  StrCpy $steezOldTemp ""
  ${if} $perUserInstallationFolder != ""
  ${andIf} ${FileExists} "$perUserInstallationFolder\*.*"
    StrCpy $steezOldTemp "$perUserInstallationFolder-setup-old"
    ClearErrors
    CreateDirectory "$steezOldTemp"
    ${if} ${Errors}
      StrCpy $steezOldTemp ""
    ${else}
      System::Call 'kernel32::SetEnvironmentVariable(t "TMP", t "$steezOldTemp")'
      System::Call 'kernel32::SetEnvironmentVariable(t "TEMP", t "$steezOldTemp")'
    ${endIf}
  ${endIf}
  ClearErrors
!macroend

; The app is unpacked already (steezUnpack): nothing to put in Temp.
!macroundef x64_app_files
!macro x64_app_files
!macroend

; Move the unpacked, checked files into the install folder.
!macroundef decompress
!macro decompress
  ${if} $steezOldTemp != ""
    System::Call 'kernel32::SetEnvironmentVariable(t "TMP", t "$steezTmp")'
    System::Call 'kernel32::SetEnvironmentVariable(t "TEMP", t "$steezTemp")'
    RMDir /r "$steezOldTemp"
  ${endIf}

  steezMove:
  nsExec::Exec `"$SYSDIR\robocopy.exe" "$steezWork\files" "$INSTDIR" /E /MOVE /R:5 /W:1 /NFL /NDL /NJH /NJS /NP`
  Pop $0 ; 0-7 = fine, 8 and up (or "error") = some files could not be moved
  ${if} $0 == "error"
  ${orIf} $0 >= 8
  ${orIfNot} ${FileExists} "$appExe"
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Some Steez files couldn't be put in place:$\r$\n$INSTDIR$\r$\n$\r$\nClose Steez if it is open, then click Retry. If you cancel, run this setup again to finish." /SD IDCANCEL IDRETRY steezMove
    SetOutPath "$PLUGINSDIR"
    RMDir /r "$steezWork"
    SetErrorLevel 2
    Quit
  ${endIf}
  RMDir /r "$steezWork"
  SetOutPath $INSTDIR ; the uninstaller is written next
  ClearErrors
!macroend
