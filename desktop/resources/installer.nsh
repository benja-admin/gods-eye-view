# God's Eye View: what the Windows installer shows.
#
# electron-builder includes this file in its NSIS installer script and calls
# the macros below at fixed points (see "Custom NSIS script" in its docs).
# Together they turn the installer into a normal setup wizard:
#
#   Welcome > License > Before you install > Installing (with a log) > Finish
#
# An update started by the app itself runs silently and shows none of this.
# Keep this file ASCII-only: NSIS reads it in the system code page otherwise.

!include nsDialogs.nsh

!define GEV_GUIDE_URL "https://github.com/bilawalsidhu/gods-eye-view#readme"

# The app is always installed for the current user (no administrator prompt,
# and the folder stays writable for updates and the keys file), so skip the
# "who should this be installed for" question.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!ifndef BUILD_UNINSTALLER

  # ---- Page 1: welcome -------------------------------------------------------
  !macro customWelcomePage
    !define MUI_WELCOMEPAGE_TITLE "Welcome to ${PRODUCT_NAME} ${VERSION} Setup"
    !define MUI_WELCOMEPAGE_TEXT "Setup will install ${PRODUCT_NAME} on this PC: a real-time 3D globe with live aircraft, ships, satellites, earthquakes and cameras.$\r$\n$\r$\nThe next pages show the license, exactly what will be installed and where, and each step of the installation as it happens.$\r$\n$\r$\nNo administrator rights are needed, and nothing is changed until you click Install.$\r$\n$\r$\nClick Next to continue."
    !insertmacro MUI_PAGE_WELCOME
  !macroend

  # ---- Page 3: what is about to happen (page 2 is the license) ---------------
  Var gevBoldFont

  !macro gevInfoRow Y HEIGHT TITLE TEXT
    ${NSD_CreateLabel} 0u ${Y}u 58u 10u "${TITLE}"
    Pop $0
    SendMessage $0 ${WM_SETFONT} $gevBoldFont 0
    ${NSD_CreateLabel} 62u ${Y}u 238u ${HEIGHT}u "${TEXT}"
    Pop $0
  !macroend

  !macro customPageAfterChangeDir
    Page custom gevInfoPage

    Function gevInfoPage
      ${if} ${isUpdated}
        Abort
      ${endif}
      !insertmacro MUI_HEADER_TEXT "Before you install" "Review what Setup will do, then click Install."

      nsDialogs::Create 1018
      Pop $0
      ${if} $0 == error
        Abort
      ${endif}
      CreateFont $gevBoldFont "$(^Font)" "$(^FontSize)" "700"

      !ifdef APP_64_UNPACKED_SIZE
        IntOp $1 ${APP_64_UNPACKED_SIZE} / 1024
        StrCpy $1 "About $1 MB, in your own user folder."
      !else
        StrCpy $1 "A few hundred MB, in your own user folder."
      !endif

      ${NSD_CreateLabel} 0u 0u 300u 10u "Setup is ready to install ${PRODUCT_NAME} ${VERSION}. Nothing has been changed yet."
      Pop $0
      !insertmacro gevInfoRow 16 16 "Location" "$INSTDIR"
      !insertmacro gevInfoRow 34 8 "Disk space" "$1"
      !insertmacro gevInfoRow 46 16 "Also adds" "Start menu and desktop shortcuts, and an entry under Settings > Apps so you can uninstall it."
      !insertmacro gevInfoRow 66 24 "Internet" "The app loads its maps and live data online. No API keys are needed to start. Optional keys (for example Google Maps, for photorealistic 3D) are added later inside the app."
      !insertmacro gevInfoRow 94 16 "Updates" "The app checks for new versions by itself and asks before it restarts to update."
      !insertmacro gevInfoRow 114 16 "Time" "Usually a few minutes. Unpacking the files is the longest step, and antivirus scanning can slow it down."

      nsDialogs::Show
    FunctionEnd
  !macroend

  # ---- Page 4: installing, with the log visible -------------------------------
  # electron-builder hides the log and prints nothing, so the page would be a
  # bare progress bar. These three macros run inside its install section, in
  # this order, and say what each stage is doing.

  # Runs first. Replaces the default "is the app running" check, so it has to
  # do that check itself (the two macros are electron-builder's own, and so are
  # the include and the variable, which it only sets up for its default check).
  !include "getProcessInfo.nsh"
  Var pid

  !macro customCheckAppRunning
    SetDetailsView show
    SetDetailsPrint both
    DetailPrint "Installing ${PRODUCT_NAME} ${VERSION}"
    DetailPrint "Location: $INSTDIR"
    DetailPrint "Step 1 of 3: Checking that ${PRODUCT_NAME} is not running..."
    !insertmacro IS_POWERSHELL_AVAILABLE
    !insertmacro _CHECK_APP_RUNNING
    ${if} ${FileExists} "$appExe"
      DetailPrint "A previous version was found. It is replaced; your keys and settings are kept."
    ${endif}
    DetailPrint "The next step is the longest and can take a few minutes."
    DetailPrint "Step 2 of 3: Unpacking the application files..."
  !macroend

  # Runs when the files are in the install folder.
  !macro customFiles_x64
    DetailPrint "Application files are in place."
    DetailPrint "Step 3 of 3: Adding the uninstaller and shortcuts..."
  !macroend

  # Runs last.
  !macro customInstall
    DetailPrint "Start menu and desktop shortcuts are ready."
    DetailPrint "${PRODUCT_NAME} ${VERSION} is installed. Click Next to finish."
  !macroend

  # ---- Page 5: finish ----------------------------------------------------------
  !macro customFinishPage
    # Same as electron-builder's default finish page, which this macro replaces.
    Function StartApp
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    # Stay on the log when the install is done, so it can be read; Next goes on.
    !define MUI_FINISHPAGE_NOAUTOCLOSE
    !define MUI_FINISHPAGE_TITLE "${PRODUCT_NAME} is installed"
    !define MUI_FINISHPAGE_TEXT_LARGE
    !define MUI_FINISHPAGE_TEXT "Version ${VERSION} is ready. Start it any time from the Start menu or the desktop shortcut.$\r$\n$\r$\nThe first start shows a loading screen while the globe is prepared. No keys are needed to begin; to add optional ones, click POWER UP in the bottom-right corner of the app.$\r$\n$\r$\nThe app keeps itself up to date. To remove it, use Settings > Apps."
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
    !define MUI_FINISHPAGE_RUN_TEXT "Start ${PRODUCT_NAME} now"
    !define MUI_FINISHPAGE_LINK "Open the ${PRODUCT_NAME} guide in your browser"
    !define MUI_FINISHPAGE_LINK_LOCATION "${GEV_GUIDE_URL}"
    !insertmacro MUI_PAGE_FINISH
  !macroend

!endif
