; Botvis Windows NSIS Installer Script
; Built with makensis (NSIS 3.x Unicode + MUI2).
;
; Branded zero-wizard progress installer:
; - Fresh install: launches embedded Botvis dark progress UI (botvis-progress-ui.exe),
;   installs directly to $LOCALAPPDATA\Programs\Botvis (or previous InstallDir),
;   auto-closes on completion, and launches Botvis.
; - In-app update (/UPDATE /NORUN /D=<dir>): shows the branded updating progress UI without
;   recreating a deleted desktop shortcut; caller relaunches the updated executable.
; - Unattended silent deployment (/S): runs silently without UI or auto-launching.

Unicode True

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!define PRODUCT_NAME "Botvis"
!define PRODUCT_PUBLISHER "Botvis"
!define PRODUCT_WEB_SITE "https://botvis.dev"
!define PRODUCT_REG_KEY "Software\Botvis"
!define PRODUCT_UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Botvis"

!ifndef PRODUCT_VERSION
  !define PRODUCT_VERSION "0.1.0"
!endif

!ifndef VI_VERSION
  !define VI_VERSION "0.1.0.0"
!endif

!ifndef SOURCE_DIR
  !define SOURCE_DIR "..\..\..\..\dist\wails\windows-amd64"
!endif

!ifndef OUT_FILE
  !define OUT_FILE "..\..\..\..\dist\wails\Botvis-${PRODUCT_VERSION}-win32-x64-setup.exe"
!endif

!ifndef ICON_FILE
  !define ICON_FILE "icon.ico"
!endif

Name "${PRODUCT_NAME}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT_NAME}"
InstallDirRegKey HKCU "${PRODUCT_REG_KEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
AutoCloseWindow true
ShowInstDetails nevershow
ShowUnInstDetails show
BrandingText "${PRODUCT_NAME} ${PRODUCT_VERSION}"

!ifdef PROGRESS_UI_EXE
  ; Place progress UI helper at the start of the solid LZMA stream for instant extraction in .onGUIInit.
  ; Must come after SetCompressor.
  ReserveFile "${PROGRESS_UI_EXE}"
!endif

; Modern UI configuration (no Welcome / Directory / Finish wizard pages)
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_CUSTOMFUNCTION_GUIINIT OnGuiInit
!define MUI_PAGE_CUSTOMFUNCTION_SHOW OnInstFilesShow

; Single-page progress installer (hidden when PROGRESS_UI_EXE renders the branded Botvis card)
!insertmacro MUI_PAGE_INSTFILES

; Uninstaller pages
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

; Languages
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

; Localized progress headers and status messages (fallback if built without PROGRESS_UI_EXE)
LangString HDR_INSTALL_TITLE ${LANG_ENGLISH} "Installing ${PRODUCT_NAME} ${PRODUCT_VERSION}"
LangString HDR_INSTALL_SUBTITLE ${LANG_ENGLISH} "Please wait while ${PRODUCT_NAME} is being installed. It will launch automatically when finished."
LangString HDR_UPDATE_TITLE ${LANG_ENGLISH} "Updating ${PRODUCT_NAME} to ${PRODUCT_VERSION}"
LangString HDR_UPDATE_SUBTITLE ${LANG_ENGLISH} "Please wait while ${PRODUCT_NAME} is being updated. It will restart automatically when finished."
LangString STATUS_STOPPING ${LANG_ENGLISH} "Stopping running ${PRODUCT_NAME} processes..."
LangString STATUS_INSTALLING ${LANG_ENGLISH} "Installing ${PRODUCT_NAME} ${PRODUCT_VERSION}..."
LangString STATUS_UPDATING ${LANG_ENGLISH} "Updating ${PRODUCT_NAME} to ${PRODUCT_VERSION}..."
LangString STATUS_FINALIZING ${LANG_ENGLISH} "Finalizing installation..."

LangString HDR_INSTALL_TITLE ${LANG_SIMPCHINESE} "正在安装 ${PRODUCT_NAME} ${PRODUCT_VERSION}"
LangString HDR_INSTALL_SUBTITLE ${LANG_SIMPCHINESE} "请稍候，安装完成后将自动启动 ${PRODUCT_NAME}。"
LangString HDR_UPDATE_TITLE ${LANG_SIMPCHINESE} "正在更新 ${PRODUCT_NAME} 至 ${PRODUCT_VERSION}"
LangString HDR_UPDATE_SUBTITLE ${LANG_SIMPCHINESE} "请稍候，更新完成后将自动重启 ${PRODUCT_NAME}。"
LangString STATUS_STOPPING ${LANG_SIMPCHINESE} "正在关闭运行中的 ${PRODUCT_NAME}..."
LangString STATUS_INSTALLING ${LANG_SIMPCHINESE} "正在安装 ${PRODUCT_NAME} ${PRODUCT_VERSION}..."
LangString STATUS_UPDATING ${LANG_SIMPCHINESE} "正在更新 ${PRODUCT_NAME} 至 ${PRODUCT_VERSION}..."
LangString STATUS_FINALIZING ${LANG_SIMPCHINESE} "正在完成配置..."

; Embedded file version metadata (must follow MUI_LANGUAGE for LANG_ENGLISH)
VIProductVersion "${VI_VERSION}"
VIFileVersion "${VI_VERSION}"
VIAddVersionKey /LANG=${LANG_ENGLISH} "ProductName" "${PRODUCT_NAME}"
VIAddVersionKey /LANG=${LANG_ENGLISH} "CompanyName" "${PRODUCT_PUBLISHER}"
VIAddVersionKey /LANG=${LANG_ENGLISH} "FileDescription" "${PRODUCT_NAME} Installer"
VIAddVersionKey /LANG=${LANG_ENGLISH} "FileVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=${LANG_ENGLISH} "ProductVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=${LANG_ENGLISH} "LegalCopyright" "Copyright (c) ${PRODUCT_PUBLISHER}"

Var IsUpdateMode
Var SkipAutoLaunch
Var CmdParams
Var ProgressStatusFile

!macro WriteProgressStatus STATUS
  !ifdef PROGRESS_UI_EXE
    ${If} $ProgressStatusFile != ""
      FileOpen $4 "$ProgressStatusFile" w
      FileWrite $4 "${STATUS}"
      FileClose $4
    ${EndIf}
  !endif
!macroend

Function .onInit
  StrCpy $IsUpdateMode "0"
  StrCpy $SkipAutoLaunch "0"
  StrCpy $ProgressStatusFile ""
  ${GetParameters} $CmdParams

  ClearErrors
  ${GetOptions} $CmdParams "/UPDATE" $0
  ${IfNot} ${Errors}
    StrCpy $IsUpdateMode "1"
  ${EndIf}

  ClearErrors
  ${GetOptions} $CmdParams "/NORUN" $0
  ${IfNot} ${Errors}
    StrCpy $SkipAutoLaunch "1"
  ${EndIf}
FunctionEnd

Function OnGuiInit
  !ifdef PROGRESS_UI_EXE
    IfSilent skip_progress_ui
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "/oname=$PLUGINSDIR\botvis-progress-ui.exe" "${PROGRESS_UI_EXE}"

    ; Hide the default Win32 NSIS dialog offscreen and remove its taskbar button
    ; before first paint; botvis-progress-ui.exe renders the Botvis dark card and
    ; tracks this hidden window's native progress bar (control 1004) in real time.
    System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -20) i .r1'
    IntOp $1 $1 & 0xFFFBFFFF
    IntOp $1 $1 | 0x00000080
    System::Call 'user32::SetWindowLongW(p $HWNDPARENT, i -20, i r1)'
    System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i -32000, i -32000, i 0, i 0, i 0x0085)'

    System::Call 'kernel32::GetCurrentProcessId() i .r3'
    StrCpy $ProgressStatusFile "$PLUGINSDIR\status.txt"
    !insertmacro WriteProgressStatus "preparing"

    ${If} $IsUpdateMode == "1"
      Exec '"$PLUGINSDIR\botvis-progress-ui.exe" --version "${PRODUCT_VERSION}" --update --nsis-hwnd $HWNDPARENT --parent-pid $3 --status-file "$ProgressStatusFile"'
    ${Else}
      Exec '"$PLUGINSDIR\botvis-progress-ui.exe" --version "${PRODUCT_VERSION}" --nsis-hwnd $HWNDPARENT --parent-pid $3 --status-file "$ProgressStatusFile"'
    ${EndIf}
    skip_progress_ui:
  !endif
FunctionEnd

Function OnInstFilesShow
  ${If} $IsUpdateMode == "1"
    !insertmacro MUI_HEADER_TEXT "$(HDR_UPDATE_TITLE)" "$(HDR_UPDATE_SUBTITLE)"
  ${Else}
    !insertmacro MUI_HEADER_TEXT "$(HDR_INSTALL_TITLE)" "$(HDR_INSTALL_SUBTITLE)"
  ${EndIf}
FunctionEnd

Section "${PRODUCT_NAME}" SecMain
  SectionIn RO

  ; Stop any running Botvis processes before overwriting files during upgrade.
  !insertmacro WriteProgressStatus "stopping"
  SetDetailsPrint textonly
  DetailPrint "$(STATUS_STOPPING)"
  SetDetailsPrint none
  nsExec::ExecToLog 'taskkill /F /IM botvis-desktop.exe /T'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM botvis-server.exe /T'
  Pop $0
  Sleep 400

  !insertmacro WriteProgressStatus "extracting"
  SetDetailsPrint textonly
  ${If} $IsUpdateMode == "1"
    DetailPrint "$(STATUS_UPDATING)"
  ${Else}
    DetailPrint "$(STATUS_INSTALLING)"
  ${EndIf}
  SetDetailsPrint none

  ; Remove previous bundled web/server trees so upgrades do not leave stale files.
  RMDir /r "$INSTDIR\web"
  RMDir /r "$INSTDIR\server"

  SetOutPath "$INSTDIR"
  File /r "${SOURCE_DIR}\*.*"

  !insertmacro WriteProgressStatus "finalizing"
  SetDetailsPrint textonly
  DetailPrint "$(STATUS_FINALIZING)"
  SetDetailsPrint none

  ; Start Menu & Desktop shortcuts
  CreateDirectory "$SMPROGRAMS\${PRODUCT_NAME}"
  CreateShortcut "$SMPROGRAMS\${PRODUCT_NAME}\${PRODUCT_NAME}.lnk" "$INSTDIR\botvis-desktop.exe" "" "$INSTDIR\icon.ico" 0
  CreateShortcut "$SMPROGRAMS\${PRODUCT_NAME}\Uninstall ${PRODUCT_NAME}.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\icon.ico" 0

  ; On upgrades (silent or /UPDATE), do not recreate a desktop shortcut the user may have removed.
  ${If} $IsUpdateMode == "1"
    IfFileExists "$INSTDIR\Uninstall.exe" skip_desktop_shortcut 0
  ${EndIf}
  IfSilent 0 create_desktop_shortcut
  IfFileExists "$INSTDIR\Uninstall.exe" skip_desktop_shortcut 0
  create_desktop_shortcut:
    CreateShortcut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\botvis-desktop.exe" "" "$INSTDIR\icon.ico" 0
  skip_desktop_shortcut:

  ; Uninstaller & Add/Remove Programs metadata (per-user HKCU)
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${PRODUCT_REG_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${PRODUCT_REG_KEY}" "Version" "${PRODUCT_VERSION}"

  WriteRegStr HKCU "${PRODUCT_UNINST_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${PRODUCT_UNINST_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKCU "${PRODUCT_UNINST_KEY}" "Publisher" "${PRODUCT_PUBLISHER}"
  WriteRegStr HKCU "${PRODUCT_UNINST_KEY}" "URLInfoAbout" "${PRODUCT_WEB_SITE}"
  WriteRegStr HKCU "${PRODUCT_UNINST_KEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${PRODUCT_UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${PRODUCT_UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${PRODUCT_UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${PRODUCT_UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${PRODUCT_UNINST_KEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K /B=0" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${PRODUCT_UNINST_KEY}" "EstimatedSize" "$0"

  !insertmacro WriteProgressStatus "done"
  !ifdef PROGRESS_UI_EXE
    IfSilent +2
    Sleep 700
  !endif
SectionEnd

Function .onInstSuccess
  IfSilent skip_autolaunch
  ${If} $SkipAutoLaunch == "1"
    Goto skip_autolaunch
  ${EndIf}
  SetOutPath "$INSTDIR"
  Exec '"$INSTDIR\botvis-desktop.exe"'
  skip_autolaunch:
FunctionEnd

Section "Uninstall"
  DetailPrint "Stopping running ${PRODUCT_NAME} processes..."
  nsExec::ExecToLog 'taskkill /F /IM botvis-desktop.exe /T'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM botvis-server.exe /T'
  Pop $0
  Sleep 500

  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${PRODUCT_NAME}"

  RMDir /r "$INSTDIR\web"
  RMDir /r "$INSTDIR\server"
  Delete "$INSTDIR\botvis-desktop.exe"
  Delete "$INSTDIR\botvis-server.exe"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\wails.exe.manifest"
  Delete "$INSTDIR\info.json"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "${PRODUCT_UNINST_KEY}"
  DeleteRegKey HKCU "${PRODUCT_REG_KEY}"
SectionEnd
