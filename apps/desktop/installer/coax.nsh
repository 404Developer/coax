; The installer's window and pages. Sizes are for a 96 DPI screen and scaled
; from there. Colours are the app's own, from ui/src/styles/app.css.

!define INK 14120F
!define CREAM F4EDE4
!define COPPER E07B39
!define PANEL 26221D
!define QUIET B6ADA2
!define DIM 8B837A

; Client area, and the part of it that belongs to the page on show
!define WINDOW_W 660
!define WINDOW_H 400
!define PAGE_X 40
!define PAGE_Y 106
!define PAGE_W 330
!define PAGE_H 262

!define /ifndef PBM_SETBARCOLOR 0x0409
!define /ifndef PBM_SETBKCOLOR 0x2001
!define /ifndef SS_PATHELLIPSIS 0x8000

Var Dpi
Var FontTitle
Var FontText
Var FontSmall
Var Art            ; which set of pictures suits this screen: 100, 125, 150 or 200
Var Page           ; the dialog of the page on show
Var Title
Var FolderText
Var ShortcutBox
Var WantsShortcut  ; 1 when the desktop shortcut was asked for
Var OpenAfter      ; 1 to open Coax when the installer closes
Var Updating       ; 1 when a copy is already installed

; ${Px} 40 $0
!define Px "!insertmacro Px"
!macro Px value out
  IntOp ${out} ${value} * $Dpi
  IntOp ${out} ${out} / 96
!macroend

; Scales a rectangle into $0-$3
!macro PxRect x y w h
  ${Px} ${x} $0
  ${Px} ${y} $1
  ${Px} ${w} $2
  ${Px} ${h} $3
!macroend

!macro Font size weight out
  ${Px} ${size} $0
  System::Call 'gdi32::CreateFontW(i -$0, i 0, i 0, i 0, i ${weight}, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, w "Segoe UI") p .s'
  Pop ${out}
!macroend

; Windows' own dark look for buttons and boxes
!macro Dark control
  System::Call 'uxtheme::SetWindowTheme(p ${control}, w "DarkMode_Explorer", p 0)'
!macroend

; ---- parts of a page -------------------------------------------------------

; nsDialogs' own labels are see-through and get painted over by the page
!macro Label text out
  nsDialogs::CreateControl STATIC ${__NSD_Label_STYLE} 0 $0 $1 $2 $3 "${text}"
  Pop ${out}
!macroend

!macro Text x y w h text font colour out
  !insertmacro PxRect ${x} ${y} ${w} ${h}
  !insertmacro Label "${text}" ${out}
  SendMessage ${out} ${WM_SETFONT} ${font} 0
  SetCtlColors ${out} ${colour} ${INK}
!macroend

; A button in the app's colours: a real one, which Tab, Space and screen readers
; all find, on a coloured block that answers the mouse as well.
!macro Button x y w text colour back action out
  ; How much room the words take, with some for the focus frame
  System::Call 'user32::GetDC(p $Page) p .r5'
  System::Call 'gdi32::SelectObject(p r5, p $FontText) p .r6'
  StrLen $7 "${text}"
  System::Call '*(i, i) p .r8'
  System::Call 'gdi32::GetTextExtentPoint32W(p r5, w "${text}", i r7, p r8)'
  System::Call '*$8(i .r7, i .r9)'
  System::Free $8
  System::Call 'gdi32::SelectObject(p r5, p r6)'
  System::Call 'user32::ReleaseDC(p $Page, p r5)'
  ${Px} 8 $5
  IntOp $7 $7 + $5
  IntOp $9 $9 + $5
  ; In the middle of the block
  !insertmacro PxRect ${x} ${y} ${w} 40
  IntOp $5 $2 - $7
  IntOp $5 $5 / 2
  IntOp $5 $5 + $0
  ; The words start a little inside the frame
  ${Px} 2 $6
  IntOp $5 $5 + $6
  IntOp $6 $3 - $9
  IntOp $6 $6 / 2
  IntOp $6 $6 + $1
  ${NSD_CreateLink} $5 $6 $7 $9 "${text}"
  Pop ${out}
  SendMessage ${out} ${WM_SETFONT} $FontText 0
  SetCtlColors ${out} ${colour} ${back}
  ${NSD_OnClick} ${out} ${action}
  ; Made second, the block lies underneath
  !insertmacro Label "" $4
  SetCtlColors $4 ${colour} ${back}
  ${NSD_OnClick} $4 ${action}
!macroend

; A tick box with its words beside it: Windows draws a box's own words black.
!macro Tick y text ticked wordsclick out
  !insertmacro PxRect 0 ${y} 16 20
  ${NSD_CreateCheckbox} $0 $1 $2 $3 "${text}"
  Pop ${out}
  !insertmacro Dark ${out}
  SetCtlColors ${out} ${CREAM} ${INK}
  ${If} ${ticked} = 1
    ${NSD_Check} ${out}
  ${EndIf}
  !insertmacro Text 24 ${y} 300 20 "${text}" $FontText ${CREAM} $4
  ${NSD_OnClick} $4 ${wordsclick}
!macroend

; ---- the window, shared by installer and uninstaller -------------------------

!macro CoaxShared un
  Function ${un}CoaxWindow
    System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i .r0'
    StrCpy $Dpi $0
    ${If} $Dpi < 96
      StrCpy $Dpi 96
    ${EndIf}
    StrCpy $Art 100
    ${IfThen} $Dpi > 96 ${|} StrCpy $Art 125 ${|}
    ${IfThen} $Dpi > 120 ${|} StrCpy $Art 150 ${|}
    ${IfThen} $Dpi > 144 ${|} StrCpy $Art 200 ${|}
    !insertmacro Font 26 600 $FontTitle
    !insertmacro Font 14 400 $FontText
    !insertmacro Font 12 400 $FontSmall

    ; Dark buttons, a dark title bar and, on Windows 11, one in the app's colour
    System::Call 'uxtheme::#135(i 2)'
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 35, *i 0x0F1214, i 4)'
    SetCtlColors $HWNDPARENT ${CREAM} ${INK}

    ; The frame around the client area stays as it is
    System::Call '*(i, i, i, i) p .r9'
    System::Call 'user32::GetWindowRect(p $HWNDPARENT, p r9)'
    System::Call '*$9(i .r1, i .r2, i .r3, i .r4)'
    System::Call 'user32::GetClientRect(p $HWNDPARENT, p r9)'
    System::Call '*$9(i, i, i .r5, i .r6)'
    System::Free $9
    ${Px} ${WINDOW_W} $7
    ${Px} ${WINDOW_H} $8
    IntOp $7 $7 + $3
    IntOp $7 $7 - $1
    IntOp $7 $7 - $5
    IntOp $8 $8 + $4
    IntOp $8 $8 - $2
    IntOp $8 $8 - $6
    ; Grows around its middle
    IntOp $1 $1 + $3
    IntOp $1 $1 - $7
    IntOp $1 $1 / 2
    IntOp $2 $2 + $4
    IntOp $2 $2 - $8
    IntOp $2 $2 / 2
    System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r1, i r2, i r7, i r8, i 0x14)'

    ; Everything the standard window shows makes way
    ${For} $0 1028 1047
      GetDlgItem $1 $HWNDPARENT $0
      ShowWindow $1 ${SW_HIDE}
    ${Next}
    GetDlgItem $1 $HWNDPARENT 1256
    ShowWindow $1 ${SW_HIDE}
    GetDlgItem $1 $HWNDPARENT 3
    ShowWindow $1 ${SW_HIDE}

    !insertmacro PxRect ${PAGE_X} ${PAGE_Y} ${PAGE_W} ${PAGE_H}
    GetDlgItem $4 $HWNDPARENT 1018
    System::Call 'user32::SetWindowPos(p r4, p 0, i r0, i r1, i r2, i r3, i 0x14)'

    InitPluginsDir
    ${Select} $Art
      ${Case} 100
        File "/oname=$PLUGINSDIR\wordmark.bmp" "${TAURIDIR}\installer\art\wordmark-100.bmp"
        File "/oname=$PLUGINSDIR\side.bmp" "${TAURIDIR}\installer\art\side-100.bmp"
      ${Case} 125
        File "/oname=$PLUGINSDIR\wordmark.bmp" "${TAURIDIR}\installer\art\wordmark-125.bmp"
        File "/oname=$PLUGINSDIR\side.bmp" "${TAURIDIR}\installer\art\side-125.bmp"
      ${Case} 150
        File "/oname=$PLUGINSDIR\wordmark.bmp" "${TAURIDIR}\installer\art\wordmark-150.bmp"
        File "/oname=$PLUGINSDIR\side.bmp" "${TAURIDIR}\installer\art\side-150.bmp"
      ${Default}
        File "/oname=$PLUGINSDIR\wordmark.bmp" "${TAURIDIR}\installer\art\wordmark-200.bmp"
        File "/oname=$PLUGINSDIR\side.bmp" "${TAURIDIR}\installer\art\side-200.bmp"
    ${EndSelect}
    Push "wordmark.bmp"
    !insertmacro PxRect ${PAGE_X} 40 148 38
    Call ${un}Picture
    Push "side.bmp"
    !insertmacro PxRect 400 0 260 400
    Call ${un}Picture
  FunctionEnd

  ; Puts a picture on the window itself, at the rectangle in $0-$3
  Function ${un}Picture
    Exch $4
    System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\$4", i 0, i r2, i r3, i 0x10) p .r5'
    System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x5000000E, i r0, i r1, i r2, i r3, p $HWNDPARENT, p 0, p 0, p 0) p .r6'
    SendMessage $6 0x0172 0 $5
    Pop $4
  FunctionEnd

  ; Starts a page of our own. The standard buttons leave the screen, but Next
  ; still answers Enter and Cancel still answers Esc.
  Function ${un}NewPage
    nsDialogs::Create 1018
    Pop $Page
    SetCtlColors $Page ${CREAM} ${INK}
    ${For} $0 1 3
      GetDlgItem $1 $HWNDPARENT $0
      ShowWindow $1 ${SW_HIDE}
    ${Next}
  FunctionEnd

  Function ${un}GoOn
    Pop $0
    SendMessage $HWNDPARENT ${WM_COMMAND} 1 0
  FunctionEnd

  Function ${un}GiveUp
    Pop $0
    SendMessage $HWNDPARENT ${WM_COMMAND} 2 0
  FunctionEnd

  ; The page Windows Setup draws while files are copied, in our clothes
  Function ${un}DressProgress
    FindWindow $Page "#32770" "" $HWNDPARENT
    SetCtlColors $Page ${CREAM} ${INK}
    ; This one comes with a size of its own; the button goes below it
    !insertmacro PxRect ${PAGE_X} ${PAGE_Y} ${PAGE_W} 200
    System::Call 'user32::SetWindowPos(p $Page, p 0, i r0, i r1, i r2, i r3, i 0x14)'
    ${For} $0 1 3
      GetDlgItem $1 $HWNDPARENT $0
      ShowWindow $1 ${SW_HIDE}
    ${Next}
    GetDlgItem $1 $Page 1016
    ShowWindow $1 ${SW_HIDE}
    GetDlgItem $1 $Page 1027
    ShowWindow $1 ${SW_HIDE}

    !insertmacro PxRect 0 0 ${PAGE_W} 40
    System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x50000000, i r0, i r1, i r2, i r3, p $Page, p 0, p 0, p 0) p .s'
    Pop $Title
    SendMessage $Title ${WM_SETFONT} $FontTitle 0
    SetCtlColors $Title ${CREAM} ${INK}

    GetDlgItem $4 $Page 1004
    !insertmacro PxRect 0 66 ${PAGE_W} 6
    System::Call 'uxtheme::SetWindowTheme(p r4, w " ", w " ")'
    System::Call 'user32::SetWindowLongW(p r4, i -20, i 0)'
    System::Call 'user32::SetWindowPos(p r4, p 0, i r0, i r1, i r2, i r3, i 0x34)'
    SendMessage $4 ${PBM_SETBARCOLOR} 0 0x397BE0
    SendMessage $4 ${PBM_SETBKCOLOR} 0 0x1D2226

    GetDlgItem $4 $Page 1006
    !insertmacro PxRect 0 84 ${PAGE_W} 40
    System::Call 'user32::SetWindowPos(p r4, p 0, i r0, i r1, i r2, i r3, i 0x14)'
    SendMessage $4 ${WM_SETFONT} $FontSmall 0
    SetCtlColors $4 ${DIM} ${INK}

    ; Greyed out until something goes wrong, when it is the way out
    Push 2
    Call ${un}PlaceButton
  FunctionEnd

  ; Puts a standard button, by its number, where our own ones go
  Function ${un}PlaceButton
    Pop $4
    GetDlgItem $4 $HWNDPARENT $4
    !insertmacro PxRect ${PAGE_X} 318 120 40
    System::Call 'user32::SetWindowPos(p r4, p 0, i r0, i r1, i r2, i r3, i 0x14)'
    !insertmacro Dark $4
    SendMessage $4 ${WM_SETFONT} $FontText 0
    ShowWindow $4 ${SW_SHOW}
  FunctionEnd

  ; Coax can't be replaced or removed while it runs. Asked before anything is
  ; touched; Cancel leaves the viewer on the page they were on.
  Function ${un}CloseCoax
    !insertmacro RestartManager_StartSession $R7
    ${IfThen} $R7 == "" ${|} Return ${|}
    StrCpy $R8 0
    !insertmacro RestartManager_RegisterFile $R7 "$INSTDIR\${MAINBINARYNAME}.exe"
    ${If} $0 = 0
      System::Call 'RSTRTMGR::RmGetList(p $R7, *i .r1, *i .r2, p 0, *i .r3) i .r0'
      ${If} $0 = ${ERROR_MORE_DATA}
        StrCpy $R8 1
        ${If} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONQUESTION "${PRODUCTNAME} is open.$\n$\nChoose OK to close it and carry on." IDOK`
          System::Call 'RSTRTMGR::RmShutdown(p $R7, i ${RmForceShutdown}, p 0) i .r0'
          ${If} $0 = 0
            StrCpy $R8 0
          ${Else}
            MessageBox MB_OK|MB_ICONEXCLAMATION "${PRODUCTNAME} could not be closed. Close it yourself, then try again."
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    !insertmacro RestartManager_EndSession $R7
    ${IfThen} $R8 = 1 ${|} Abort ${|}
  FunctionEnd
!macroend

!insertmacro CoaxShared ""
!insertmacro CoaxShared "un."

; ---- installer pages ---------------------------------------------------------

Function StartPage
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  Call NewPage

  StrCpy $Updating 0
  ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${If} $ExistingVersion == ""
    !insertmacro Text 0 0 ${PAGE_W} 40 "Install ${PRODUCTNAME}" $FontTitle ${CREAM} $Title
    !insertmacro Text 0 46 ${PAGE_W} 40 "Live TV from your own sources." $FontText ${QUIET} $4
    !insertmacro Text 0 92 200 18 "Installs in" $FontSmall ${DIM} $4
    !insertmacro Text 0 110 262 20 "$INSTDIR" $FontText ${CREAM} $FolderText
    ${NSD_AddStyle} $FolderText ${SS_PATHELLIPSIS}
    !insertmacro PxRect 276 110 54 22
    ${NSD_CreateLink} $0 $1 $2 $3 "Change"
    Pop $4
    SendMessage $4 ${WM_SETFONT} $FontText 0
    SetCtlColors $4 ${COPPER} ${INK}
    ${NSD_OnClick} $4 ChangeFolder
    !insertmacro Tick 146 "Add a desktop shortcut" 1 TickWords $ShortcutBox
    !insertmacro Button 0 212 130 "Install" ${INK} ${COPPER} GoOn $R5
  ${Else}
    StrCpy $Updating 1
    nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
    Pop $VersionCompareResult
    ${If} $VersionCompareResult = 0
      !insertmacro Text 0 0 ${PAGE_W} 40 "Reinstall ${PRODUCTNAME}" $FontTitle ${CREAM} $Title
      !insertmacro Text 0 46 ${PAGE_W} 60 "Version ${VERSION} is already installed. Installing it again repairs it. Your sources and settings stay." $FontText ${QUIET} $4
      !insertmacro Button 0 212 130 "Reinstall" ${INK} ${COPPER} GoOn $R5
    ${ElseIf} $VersionCompareResult = -1
      !insertmacro Text 0 0 ${PAGE_W} 40 "Go back to ${VERSION}?" $FontTitle ${CREAM} $Title
      !insertmacro Text 0 46 ${PAGE_W} 60 "A newer version, $ExistingVersion, is installed. An older one may not read its settings." $FontText ${QUIET} $4
      !insertmacro Button 0 212 130 "Replace it" ${INK} ${COPPER} GoOn $R5
    ${Else}
      !insertmacro Text 0 0 ${PAGE_W} 40 "Update ${PRODUCTNAME}" $FontTitle ${CREAM} $Title
      !insertmacro Text 0 46 ${PAGE_W} 60 "From version $ExistingVersion to ${VERSION}. Your sources and settings stay." $FontText ${QUIET} $4
      !insertmacro Button 0 212 130 "Update" ${INK} ${COPPER} GoOn $R5
    ${EndIf}
  ${EndIf}
  !insertmacro Button 142 212 100 "Cancel" ${CREAM} ${PANEL} GiveUp $R6
  ${NSD_SetFocus} $R5
  nsDialogs::Show
FunctionEnd

Function StartPageLeave
  Call CloseCoax
  ${If} $Updating = 0
    ${NSD_GetState} $ShortcutBox $WantsShortcut
  ${EndIf}
FunctionEnd

Function TickWords
  Pop $0
  SendMessage $ShortcutBox ${BM_CLICK} 0 0
FunctionEnd

Function ChangeFolder
  Pop $0
  nsDialogs::SelectFolderDialog "Choose where to install ${PRODUCTNAME}" "$INSTDIR"
  Pop $0
  ${If} $0 != error
    ; Always a folder of its own, which the uninstaller can then empty
    ${GetFileName} "$0" $1
    ${If} $1 != "${PRODUCTNAME}"
      ${If} $0 != ""
        StrCpy $2 $0 "" -1
        ${IfThen} $2 == "\" ${|} StrCpy $0 $0 -1 ${|}
      ${EndIf}
      StrCpy $0 "$0\${PRODUCTNAME}"
    ${EndIf}
    StrCpy $INSTDIR $0
    ${NSD_SetText} $FolderText "$INSTDIR"
  ${EndIf}
FunctionEnd

Function ProgressPage
  Call DressProgress
  ${If} $Updating = 1
    SendMessage $Title ${WM_SETTEXT} 0 "STR:Updating ${PRODUCTNAME}"
  ${Else}
    SendMessage $Title ${WM_SETTEXT} 0 "STR:Installing ${PRODUCTNAME}"
  ${EndIf}
FunctionEnd

Function FinishPage
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  Call NewPage
  StrCpy $OpenAfter 1
  ${If} $Updating = 1
    !insertmacro Text 0 0 ${PAGE_W} 40 "${PRODUCTNAME} is up to date" $FontTitle ${CREAM} $Title
  ${Else}
    !insertmacro Text 0 0 ${PAGE_W} 40 "${PRODUCTNAME} is ready" $FontTitle ${CREAM} $Title
  ${EndIf}
  !insertmacro Text 0 46 ${PAGE_W} 80 "To copy your sources to a TV or another computer, open Settings > Sources and choose Send to a device." $FontText ${QUIET} $4
  !insertmacro Button 0 212 130 "Open ${PRODUCTNAME}" ${INK} ${COPPER} GoOn $R5
  !insertmacro Button 142 212 100 "Close" ${CREAM} ${PANEL} JustClose $R6
  ${NSD_SetFocus} $R5
  nsDialogs::Show
FunctionEnd

Function JustClose
  StrCpy $OpenAfter 0
  Call GoOn
FunctionEnd

Function FinishPageLeave
  ${If} $OpenAfter = 1
    Call RunMainBinary
  ${EndIf}
FunctionEnd

; ---- uninstaller pages -------------------------------------------------------

Var DataBox
Var DeleteAppDataCheckboxState

Function un.StartPage
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  Call un.NewPage
  !insertmacro Text 0 0 ${PAGE_W} 40 "Remove ${PRODUCTNAME}?" $FontTitle ${CREAM} $Title
  !insertmacro Text 0 46 ${PAGE_W} 60 "Your sources and settings stay on this computer, ready for next time, unless you tick the box." $FontText ${QUIET} $4
  !insertmacro Tick 124 "Delete my sources and settings too" $DeleteAppDataCheckboxState un.TickWords $DataBox
  !insertmacro Button 0 212 130 "Remove" ${INK} ${COPPER} un.GoOn $R5
  !insertmacro Button 142 212 100 "Cancel" ${CREAM} ${PANEL} un.GiveUp $R6
  ${NSD_SetFocus} $R5
  nsDialogs::Show
FunctionEnd

Function un.TickWords
  Pop $0
  SendMessage $DataBox ${BM_CLICK} 0 0
FunctionEnd

Function un.StartPageLeave
  Call un.CloseCoax
  ${NSD_GetState} $DataBox $DeleteAppDataCheckboxState
FunctionEnd

Function un.ProgressPage
  Call un.DressProgress
  SendMessage $Title ${WM_SETTEXT} 0 "STR:Removing ${PRODUCTNAME}"
FunctionEnd

; The last step of removing, as the window stays open to say so
Function un.Removed
  SetAutoClose false
  SendMessage $Title ${WM_SETTEXT} 0 "STR:${PRODUCTNAME} is removed"
  ; Its last button is number 1. Setup shows 2 and 3 again after this, so they
  ; are left without a size
  ${For} $4 2 3
    GetDlgItem $5 $HWNDPARENT $4
    System::Call 'user32::SetWindowPos(p r5, p 0, i 0, i 0, i 0, i 0, i 0x14)'
  ${Next}
  Push 1
  Call un.PlaceButton
FunctionEnd
