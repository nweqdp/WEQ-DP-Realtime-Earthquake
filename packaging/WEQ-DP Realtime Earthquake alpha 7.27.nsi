; GitHub-ready NSIS installer script for alpha 7.27.
; Build the Wails app first, then compile this script with NSIS.
!cd "${__FILEDIR__}"
Unicode true
!include "MUI2.nsh"

!define APP_NAME "WEQ-DP Realtime Earthquake"
!define APP_VERSION "7.27"
!define APP_PUBLISHER "WEQ-DP"
!define APP_EXE "WEQ-DP Realtime Earthquake alpha 7.27.exe"
!define APP_BUILD_EXE "..\build\bin\WEQ-DP Realtime Earthquake.exe"
!define APP_AUDIO "..\audio"
!define APP_GUID "{5C66E738-9722-4B3A-BF44-7A9A4AF07525}"

Name "${APP_NAME} alpha ${APP_VERSION}"
OutFile "WEQ-DP Realtime Earthquake alpha ${APP_VERSION} Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\${APP_NAME}"
InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_GUID}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

!define MUI_ABORTWARNING
!define MUI_ICON "..\build\windows\icon.ico"
!define MUI_UNICON "..\build\windows\icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Run WEQ-DP Realtime Earthquake"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Install"
  SetOutPath "$INSTDIR"
  File /oname=${APP_EXE} "${APP_BUILD_EXE}"
  SetOutPath "$INSTDIR\audio"
  File "${APP_AUDIO}\magnitude-2.5-4.9.wav"
  File "${APP_AUDIO}\magnitude-5.0-6.9.wav"
  File "${APP_AUDIO}\magnitude-7.0-9.9.wav"
  File "${APP_AUDIO}\cenc-eew-intensity-1-6.wav"
  File "${APP_AUDIO}\cenc-eew-intensity-7-12.wav"
  File "${APP_AUDIO}\cwa-eew-forecast-1-4.wav"
  File "${APP_AUDIO}\cwa-eew-warning-5-7.wav"
  File "${APP_AUDIO}\tsunami-warning.wav"
  File "${APP_AUDIO}\tsunami-advisory.wav"
  File "${APP_AUDIO}\tsunami-other.wav"
  File "${APP_AUDIO}\eew-general.wav"
  File "${APP_AUDIO}\README.txt"
  SetOutPath "$INSTDIR"
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_GUID}" "DisplayName" "${APP_NAME} alpha ${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_GUID}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_GUID}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_GUID}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_GUID}" "UninstallString" "$\"$INSTDIR\Uninstall.exe$\""
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\audio\*.wav"
  Delete "$INSTDIR\audio\README.txt"
  RMDir "$INSTDIR\audio"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_GUID}"
SectionEnd
