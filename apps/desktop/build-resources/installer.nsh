!macro customUnInstall
  # app.setAsDefaultProtocolClient is registered under the current user's Software\Classes;
  # The general NSIS uninstaller for electron-builder does not understand runtime writes, and these are reclaimed here during product uninstallation.
  DeleteRegKey HKCU "Software\Classes\pressay"
  # app.setLoginItemSettings writes the login items under the current user's Run key. The default value names are used.
  # AppUserModelID——The main process starts by setting AppUserModelId(profile.identifier).
  # Official version: ai.pressay.desktop (runtime-profile.ts; Dev/E2E does not allow login items).
  # Windows also sets the same name as an enable bit under StartupApproved, and reclaims it together.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ai.pressay.desktop"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "ai.pressay.desktop"
!macroend
