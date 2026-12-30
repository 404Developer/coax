; The installer's window and pages. Sizes are for a 96 DPI screen and scaled
; from there. Type and colours are the app's own, from ui/src/styles/app.css.

!define INK 14120F
!define CREAM F4EDE4
!define DIM 8B837A

; The same and more for drawing, which wants blue first
!define PAINT_INK 0x0F1214
!define PAINT_CREAM 0xE4EDF4
!define PAINT_COPPER 0x397BE0
!define PAINT_COPPER_LIT 0x5291EE
!define PAINT_COPPER_DOWN 0x2C69C7
!define PAINT_PANEL 0x1D2226
!define PAINT_LIFT 0x282E33
!define PAINT_QUIET 0xA2ADB6
!define PAINT_DIM 0x7A838B

; Client area, and the part of it that belongs to the page on show. The page is
; wider than its text, as focus rings go around the buttons at its edges.
!define WINDOW_W 660
!define WINDOW_H 400
!define PAGE_X 40
!define PAGE_Y 106
!define PAGE_W 330
!define PAGE_H 262
!define RING 6

!define /ifndef PBM_SETBARCOLOR 0x0409
!define /ifndef PBM_SETBKCOLOR 0x2001

; How a text is laid out: over several lines, or as a path shortened to fit one
!define WRAPPED 0x810
!define PATH 0x4820

; Kinds of button
!define COPPER 1
!define PLAIN 2
!define WORDS 3
!define TICK 4

Var Dpi
Var FontTitle
Var FontText
Var FontStrong
Var FontOther      ; for a folder with letters that ours doesn't have
Var FontStatus
Var Art            ; which set of pictures suits this screen: 100, 125, 150 or 200
Var Page           ; the dialog of the page on show
Var Title
Var FolderText
Var ShortcutBox
Var WantsShortcut  ; 1 when the desktop shortcut was asked for
Var OpenAfter      ; 1 to open Coax when the installer closes
Var Updating       ; 1 when a copy is already installed
Var Busy           ; 1 while a question is open, when buttons aren't redrawn
Var Next           ; where the next button in the row goes
Var Picture        ; the picture being drawn, and what it is drawn with
Var PictureW
Var PictureH
Var Canvas
Var CanvasBitmap

; Calls a shared function from the installer or the uninstaller
!macro Shared name
  !ifdef __UNINSTALL__
    Call un.${name}
  !else
    Call ${name}
  !endif
!macroend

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

; The same on a canvas, which is four times the size
!define Px4 "!insertmacro Px4"
!macro Px4 value out
  IntOp ${out} ${value} * $Dpi
  IntOp ${out} ${out} / 24
!macroend

!macro Font height name quality out
  System::Call 'gdi32::CreateFontW(i -${height}, i 0, i 0, i 0, i 400, i 0, i 0, i 0, i 1, i 0, i 0, i ${quality}, i 0, w "${name}") p .s'
  Pop ${out}
!macroend

; ---- parts of a page -------------------------------------------------------

!macro Text x y w h text font colour layout out
  !insertmacro PxRect ${x} ${y} ${w} ${h}
  Push "${text}"
  Push ${font}
  Push ${colour}
  Push ${layout}
  !insertmacro Shared NewText
  Pop ${out}
!macroend

!macro SetText control text
  SendMessage ${control} ${WM_SETTEXT} 0 "STR:${text}"
  Push ${control}
  !insertmacro Shared DrawText
!macroend

; Goes at $0, $1 in real pixels
!macro Button kind text action out
  Push "${text}"
  Push ${kind}
  !insertmacro Shared NewButton
  Pop ${out}
  !if "${action}" != ""
    ${NSD_OnClick} ${out} ${action}
  !endif
!macroend

; The row at the bottom of a page: what it is there for, and the way out
!macro Buttons text action other otheraction
  StrCpy $0 0
  ${Px} 212 $1
  !insertmacro Button ${COPPER} "${text}" ${action} $R5
  !if "${other}" != ""
    StrCpy $0 $Next
    !insertmacro Button ${PLAIN} "${other}" ${otheraction} $R6
  !endif
!macroend

; Shows the page, with the keyboard on its main button
!macro ShowPage
  ${NSD_SetFocus} $R5
  StrCpy $Busy 0
  !insertmacro Shared Redraw
  !ifdef __UNINSTALL__
    ${NSD_CreateTimer} un.Redraw 40
  !else
    ${NSD_CreateTimer} Redraw 40
  !endif
  nsDialogs::Show
!macroend

; A shape with round ends on the canvas. Changes $R1-$R3.
!macro Round x y w h radius colour
  System::Call 'gdi32::SetDCBrushColor(p $Canvas, i ${colour})'
  IntOp $R1 ${x} + ${w}
  IntOp $R2 ${y} + ${h}
  IntOp $R3 ${radius} * 2
  System::Call 'gdi32::RoundRect(p $Canvas, i ${x}, i ${y}, i $R1, i $R2, i $R3, i $R3)'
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

    ; The app's font, for this window only: its weights 400, 600 and 700
    InitPluginsDir
    File "/oname=$PLUGINSDIR\outfit-400.ttf" "${TAURIDIR}\installer\art\outfit-400.ttf"
    File "/oname=$PLUGINSDIR\outfit-600.ttf" "${TAURIDIR}\installer\art\outfit-600.ttf"
    File "/oname=$PLUGINSDIR\outfit-700.ttf" "${TAURIDIR}\installer\art\outfit-700.ttf"
    ${For} $0 4 7
      System::Call 'gdi32::AddFontResourceExW(w "$PLUGINSDIR\outfit-$000.ttf", i 0x10, p 0)'
    ${Next}
    ${Px4} 28 $0
    !insertmacro Font $0 "Outfit Coax 700" 4 $FontTitle
    ${Px4} 15 $0
    !insertmacro Font $0 "Outfit Coax 400" 4 $FontText
    !insertmacro Font $0 "Outfit Coax 600" 4 $FontStrong
    !insertmacro Font $0 "Segoe UI" 4 $FontOther
    ${Px} 13 $0
    !insertmacro Font $0 "Outfit Coax 400" 5 $FontStatus

    ; Dark boxes, a dark title bar and, on Windows 11, one in the app's colour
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

    Call ${un}PageRect
    GetDlgItem $4 $HWNDPARENT 1018
    System::Call 'user32::SetWindowPos(p r4, p 0, i r0, i r1, i r2, i r3, i 0x14)'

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

  ; Lets go of the font, so that its files can be cleared away
  Function ${un}DropFonts
    ${For} $0 4 7
      System::Call 'gdi32::RemoveFontResourceExW(w "$PLUGINSDIR\outfit-$000.ttf", i 0x10, p 0)'
    ${Next}
  FunctionEnd

  Function ${un}PageRect
    !insertmacro PxRect ${PAGE_X} ${PAGE_Y} ${PAGE_W} ${PAGE_H}
    ${Px} ${RING} $4
    IntOp $0 $0 - $4
    ${Px} 22 $4
    IntOp $2 $2 + $4
  FunctionEnd

  ; Puts a picture on the window itself, at the rectangle in $0-$3
  Function ${un}Picture
    Exch $4
    System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\$4", i 0, i r2, i r3, i 0x10) p .r5'
    System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x5000000E, i r0, i r1, i r2, i r3, p $HWNDPARENT, p 0, p 0, p 0) p .r6'
    SendMessage $6 0x0172 0 $5
    Pop $4
  FunctionEnd

  ; ---- drawing. Windows leaves the curves it draws jagged, so each part of a
  ; page is drawn at four times its size and shrunk. The real text or button is
  ; right behind its picture, where Tab, Space, the mouse and screen readers
  ; find it: a plain picture lets the mouse through.

  ; A picture on the page, at the rectangle in $0-$3
  Function ${un}NewPicture
    System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x5400000E, i r0, i r1, i r2, i r3, p $Page, p 0, p 0, p 0) p .s'
    Pop $Picture
    System::Call 'user32::SetWindowPos(p $Picture, p 0, i 0, i 0, i 0, i 0, i 0x13)'
  FunctionEnd

  ; Starts drawing something of $PictureW by $PictureH
  Function ${un}OpenCanvas
    System::Store S
    IntOp $2 $PictureW * 4
    IntOp $3 $PictureH * 4
    System::Call 'user32::GetDC(p 0) p .r0'
    System::Call 'gdi32::CreateCompatibleDC(p r0) p .r1'
    System::Call 'gdi32::CreateCompatibleBitmap(p r0, i r2, i r3) p .r4'
    System::Call 'user32::ReleaseDC(p 0, p r0)'
    StrCpy $Canvas $1
    StrCpy $CanvasBitmap $4
    System::Call 'gdi32::SelectObject(p $Canvas, p $CanvasBitmap)'
    ; Shapes are filled, without an outline, and words have nothing behind them
    System::Call 'gdi32::GetStockObject(i 18) p .r1'
    System::Call 'gdi32::SelectObject(p $Canvas, p r1)'
    System::Call 'gdi32::GetStockObject(i 8) p .r1'
    System::Call 'gdi32::SelectObject(p $Canvas, p r1)'
    System::Call 'gdi32::SetBkMode(p $Canvas, i 1)'
    System::Call 'gdi32::SetDCBrushColor(p $Canvas, i ${PAINT_INK})'
    System::Call 'gdi32::PatBlt(p $Canvas, i 0, i 0, i r2, i r3, i 0xF00021)'
    System::Store L
  FunctionEnd

  ; Shrinks the canvas into $Picture
  Function ${un}CloseCanvas
    System::Store S
    IntOp $2 $PictureW * 4
    IntOp $3 $PictureH * 4
    System::Call 'user32::GetDC(p 0) p .r0'
    System::Call 'gdi32::CreateCompatibleDC(p r0) p .r1'
    System::Call 'gdi32::CreateCompatibleBitmap(p r0, i $PictureW, i $PictureH) p .r4'
    System::Call 'user32::ReleaseDC(p 0, p r0)'
    System::Call 'gdi32::SelectObject(p r1, p r4) p .r5'
    System::Call 'gdi32::SetStretchBltMode(p r1, i 4)'
    System::Call 'gdi32::SetBrushOrgEx(p r1, i 0, i 0, p 0)'
    System::Call 'gdi32::StretchBlt(p r1, i 0, i 0, i $PictureW, i $PictureH, p $Canvas, i 0, i 0, i r2, i r3, i 0xCC0020)'
    System::Call 'gdi32::SelectObject(p r1, p r5)'
    System::Call 'gdi32::DeleteDC(p r1)'
    System::Call 'gdi32::DeleteDC(p $Canvas)'
    System::Call 'gdi32::DeleteObject(p $CanvasBitmap)'
    SendMessage $Picture 0x0172 0 $4 $6
    ${If} $6 <> 0
      System::Call 'gdi32::DeleteObject(p r6)'
    ${EndIf}
    System::Store L
  FunctionEnd

  ; Text at the rectangle in $0-$3
  Function ${un}NewText
    System::Store S
    Pop $4
    Pop $5
    Pop $6
    Pop $7
    ${Px} ${RING} $8
    IntOp $0 $0 + $8
    System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w r7, i 0x54000080, i r0, i r1, i r2, i r3, p $Page, p 0, p 0, p 0) p .r9'
    Call ${un}NewPicture
    System::Call 'user32::SetPropW(p r9, w "CoaxPicture", p $Picture)'
    System::Call 'user32::SetPropW(p r9, w "CoaxFont", p r6)'
    System::Call 'user32::SetPropW(p r9, w "CoaxColour", p r5)'
    System::Call 'user32::SetPropW(p r9, w "CoaxLayout", p r4)'
    Push $9
    Call ${un}DrawText
    Push $9
    System::Store L
  FunctionEnd

  Function ${un}DrawText
    System::Store S
    Pop $0
    System::Call 'user32::GetPropW(p r0, w "CoaxPicture") p .s'
    Pop $Picture
    System::Call 'user32::GetPropW(p r0, w "CoaxFont") p .r1'
    System::Call 'user32::GetPropW(p r0, w "CoaxColour") p .r2'
    System::Call 'user32::GetPropW(p r0, w "CoaxLayout") p .r3'
    System::Call '*(i, i, i, i) p .r9'
    System::Call 'user32::GetClientRect(p r0, p r9)'
    System::Call '*$9(i, i, i .r4, i .r5)'
    StrCpy $PictureW $4
    StrCpy $PictureH $5
    Call ${un}OpenCanvas
    System::Call 'user32::GetWindowTextW(p r0, w .r6, i ${NSIS_MAX_STRLEN})'
    System::Call 'gdi32::SelectObject(p $Canvas, p r1)'
    ${If} $3 = ${PATH}
      ; A folder can be named in any alphabet
      StrLen $7 $6
      IntOp $8 $7 * 2
      System::Alloc $8
      Pop $8
      System::Call 'gdi32::GetGlyphIndicesW(p $Canvas, w r6, i r7, p r8, i 1)'
      ${For} $R1 1 $7
        IntOp $R2 $R1 - 1
        IntOp $R2 $R2 * 2
        IntPtrOp $R2 $8 + $R2
        System::Call '*$R2(&i2 .r10)'
        IntOp $R0 $R0 & 0xFFFF
        ${If} $R0 = 0xFFFF
          System::Call 'gdi32::SelectObject(p $Canvas, p $FontOther)'
          ${Break}
        ${EndIf}
      ${Next}
      System::Free $8
    ${EndIf}
    System::Call 'gdi32::SetTextColor(p $Canvas, i r2)'
    IntOp $4 $4 * 4
    IntOp $5 $5 * 4
    System::Call '*$9(i 0, i 0, i r4, i r5)'
    System::Call 'user32::DrawTextW(p $Canvas, w r6, i -1, p r9, i r3)'
    System::Free $9
    Call ${un}CloseCanvas
    System::Store L
  FunctionEnd

  ; A button at $0, $1, as wide as its words need. One that is only words ends
  ; at $0 instead.
  Function ${un}NewButton
    System::Store S
    Pop $4
    Pop $5
    StrCpy $7 $FontStrong
    ${IfThen} $4 = ${TICK} ${|} StrCpy $7 $FontText ${|}
    System::Call 'user32::GetDC(p 0) p .r6'
    System::Call 'gdi32::SelectObject(p r6, p r7) p .r8'
    StrLen $2 $5
    System::Call '*(i, i) p .r9'
    System::Call 'gdi32::GetTextExtentPoint32W(p r6, w r5, i r2, p r9)'
    System::Call '*$9(i .r2, i)'
    System::Free $9
    System::Call 'gdi32::SelectObject(p r6, p r8)'
    System::Call 'user32::ReleaseDC(p 0, p r6)'
    IntOp $2 $2 + 3
    IntOp $2 $2 / 4
    StrCpy $R4 0x54010000
    ${Select} $4
      ${Case} ${WORDS}
        ${Px} 20 $6
        ${Px} 28 $3
      ${Case} ${TICK}
        ${Px} 30 $6
        ${Px} 24 $3
        IntOp $R4 $R4 | 3
      ${Default}
        ${Px} 48 $6
        ${Px} 40 $3
    ${EndSelect}
    IntOp $2 $2 + $6
    ${If} $4 = ${WORDS}
      IntOp $0 $0 - $2
    ${EndIf}
    ${Px} 12 $6
    IntOp $Next $0 + $2
    IntOp $Next $Next + $6

    ${Px} ${RING} $6
    IntOp $0 $0 + $6
    nsDialogs::CreateControl BUTTON $R4 0 $0 $1 $2 $3 "$5"
    Pop $9
    Call ${un}PictureButton
    Push $9
    System::Store L
  FunctionEnd

  ; The picture for button $9 of kind $4 at $0-$3, with room for the ring
  Function ${un}PictureButton
    ${Px} ${RING} $6
    IntOp $0 $0 - $6
    IntOp $1 $1 - $6
    IntOp $2 $2 + $6
    IntOp $2 $2 + $6
    IntOp $3 $3 + $6
    IntOp $3 $3 + $6
    Call ${un}NewPicture
    System::Call 'user32::SetPropW(p $Picture, w "CoaxButton", p r9)'
    System::Call 'user32::SetPropW(p $Picture, w "CoaxKind", p r4)'
  FunctionEnd

  ; Draws the buttons whose looks changed, by asking Windows how each one is
  Function ${un}Redraw
    ${IfThen} $Busy = 1 ${|} Return ${|}
    System::Store S
    StrCpy $1 0
    ${Do}
      FindWindow $1 "Static" "" $Page $1
      ${IfThen} $1 = 0 ${|} ${ExitDo} ${|}
      System::Call 'user32::GetPropW(p r1, w "CoaxButton") p .r2'
      ${If} $2 <> 0
        ; Pressed 4, focus 8, mouse over it 512
        SendMessage $2 0x00F2 0 0 $4
        IntOp $4 $4 & 0x20C
        ; The ring is for people on the keyboard; Windows knows who is
        SendMessage $2 0x0129 0 0 $5
        IntOp $5 $5 & 1
        ${IfThen} $5 = 1 ${|} IntOp $4 $4 & 0x204 ${|}
        SendMessage $2 ${BM_GETCHECK} 0 0 $5
        IntOp $4 $4 | $5
        IntOp $4 $4 | 0x1000
        System::Call 'user32::GetPropW(p r1, w "CoaxState") p .r5'
        ${If} $4 <> $5
          System::Call 'user32::SetPropW(p r1, w "CoaxState", p r4)'
          Call ${un}DrawButton
        ${EndIf}
      ${EndIf}
    ${Loop}
    System::Store L
  FunctionEnd

  ; Picture $1 of button $2 in state $4
  Function ${un}DrawButton
    System::Store S
    StrCpy $Picture $1
    System::Call 'user32::GetPropW(p r1, w "CoaxKind") p .r3'
    System::Call '*(i, i, i, i) p .r9'
    System::Call 'user32::GetClientRect(p r1, p r9)'
    System::Call '*$9(i, i, i .r5, i .r6)'
    System::Free $9
    StrCpy $PictureW $5
    StrCpy $PictureH $6
    Call ${un}OpenCanvas
    IntOp $5 $5 * 4
    IntOp $6 $6 * 4

    ; Focus borrows the cable's cross-section: cream ring, dark gap
    IntOp $7 $4 & 8
    ${If} $7 <> 0
      ${Px4} 1 $0
      IntOp $R4 $5 - $0
      IntOp $R4 $R4 - $0
      IntOp $R5 $6 - $0
      IntOp $R5 $R5 - $0
      IntOp $R6 $R5 / 2
      ${If} $3 = ${TICK}
        ${Px4} 10 $R6
      ${EndIf}
      !insertmacro Round $0 $0 $R4 $R5 $R6 ${PAINT_CREAM}
      ${Px4} 2 $R7
      IntOp $0 $0 + $R7
      IntOp $R4 $R4 - $R7
      IntOp $R4 $R4 - $R7
      IntOp $R5 $R5 - $R7
      IntOp $R5 $R5 - $R7
      IntOp $R6 $R6 - $R7
      !insertmacro Round $0 $0 $R4 $R5 $R6 ${PAINT_INK}
    ${EndIf}

    ; The button itself: $0, $0, $R4 by $R5
    ${Px4} ${RING} $0
    IntOp $R4 $5 - $0
    IntOp $R4 $R4 - $0
    IntOp $R5 $6 - $0
    IntOp $R5 $R5 - $0
    IntOp $R6 $R5 / 2
    IntOp $7 $4 & 4
    IntOp $8 $4 & 512
    ${Select} $3
      ${Case} ${COPPER}
        StrCpy $R8 ${PAINT_COPPER}
        ${IfThen} $8 <> 0 ${|} StrCpy $R8 ${PAINT_COPPER_LIT} ${|}
        ${IfThen} $7 <> 0 ${|} StrCpy $R8 ${PAINT_COPPER_DOWN} ${|}
        !insertmacro Round $0 $0 $R4 $R5 $R6 $R8
        StrCpy $R9 ${PAINT_INK}
      ${Case} ${PLAIN}
        StrCpy $R8 ${PAINT_PANEL}
        ${IfThen} $8 <> 0 ${|} StrCpy $R8 ${PAINT_LIFT} ${|}
        ${IfThen} $7 <> 0 ${|} StrCpy $R8 ${PAINT_PANEL} ${|}
        !insertmacro Round $0 $0 $R4 $R5 $R6 $R8
        StrCpy $R9 ${PAINT_CREAM}
      ${Case} ${WORDS}
        StrCpy $R9 ${PAINT_COPPER}
        ${IfThen} $8 <> 0 ${|} StrCpy $R9 ${PAINT_COPPER_LIT} ${|}
      ${Case} ${TICK}
        StrCpy $R9 ${PAINT_CREAM}
        Call ${un}DrawTick
    ${EndSelect}

    ; Words stand in the middle by their capitals, 0.7 of the font's size
    ${Px4} 15 $8
    IntOp $8 $8 * 7
    IntOp $8 $8 / 10
    IntOp $8 $8 + $6
    IntOp $8 $8 / 2
    System::Call 'gdi32::SetTextColor(p $Canvas, i $R9)'
    ${If} $3 = ${TICK}
      ${Px4} 28 $7
      IntOp $7 $7 + $0
      System::Call 'gdi32::SelectObject(p $Canvas, p $FontText)'
      System::Call 'gdi32::SetTextAlign(p $Canvas, i 24)'
    ${Else}
      IntOp $7 $5 / 2
      System::Call 'gdi32::SelectObject(p $Canvas, p $FontStrong)'
      System::Call 'gdi32::SetTextAlign(p $Canvas, i 30)'
    ${EndIf}
    System::Call 'user32::GetWindowTextW(p r2, w .r9, i ${NSIS_MAX_STRLEN})'
    StrLen $0 $9
    System::Call 'gdi32::TextOutW(p $Canvas, i r7, i r8, w r9, i r0)'
    Call ${un}CloseCanvas
    System::Store L
  FunctionEnd

  ; The box of a tick box in state $4, at $0 on a canvas $6 high
  Function ${un}DrawTick
    System::Store S
    ${Px4} 18 $1
    IntOp $2 $6 - $1
    IntOp $2 $2 / 2
    ${Px4} 5 $3
    IntOp $7 $4 & 1
    IntOp $8 $4 & 512
    ${If} $7 = 0
      StrCpy $R8 ${PAINT_DIM}
      ${IfThen} $8 <> 0 ${|} StrCpy $R8 ${PAINT_CREAM} ${|}
      !insertmacro Round $0 $2 $1 $1 $3 $R8
      ${Px4} 3 $5
      IntOp $5 $5 / 2
      IntOp $0 $0 + $5
      IntOp $2 $2 + $5
      IntOp $1 $1 - $5
      IntOp $1 $1 - $5
      IntOp $3 $3 - $5
      !insertmacro Round $0 $2 $1 $1 $3 ${PAINT_INK}
    ${Else}
      StrCpy $R8 ${PAINT_COPPER}
      ${IfThen} $8 <> 0 ${|} StrCpy $R8 ${PAINT_COPPER_LIT} ${|}
      !insertmacro Round $0 $2 $1 $1 $3 $R8
      ${Px4} 9 $5
      IntOp $5 $5 / 4
      System::Call 'gdi32::CreatePen(i 0, i r5, i ${PAINT_INK}) p .r9'
      System::Call 'gdi32::SelectObject(p $Canvas, p r9) p .r8'
      ; In 36ths of the box
      IntOp $R1 $1 * 9
      IntOp $R1 $R1 / 36
      IntOp $R1 $R1 + $0
      IntOp $R2 $1 * 19
      IntOp $R2 $R2 / 36
      IntOp $R2 $R2 + $2
      System::Call 'gdi32::MoveToEx(p $Canvas, i $R1, i $R2, p 0)'
      IntOp $R1 $1 * 16
      IntOp $R1 $R1 / 36
      IntOp $R1 $R1 + $0
      IntOp $R2 $1 * 26
      IntOp $R2 $R2 / 36
      IntOp $R2 $R2 + $2
      System::Call 'gdi32::LineTo(p $Canvas, i $R1, i $R2)'
      IntOp $R1 $1 * 27
      IntOp $R1 $R1 / 36
      IntOp $R1 $R1 + $0
      IntOp $R2 $1 * 12
      IntOp $R2 $R2 / 36
      IntOp $R2 $R2 + $2
      System::Call 'gdi32::LineTo(p $Canvas, i $R1, i $R2)'
      System::Call 'gdi32::SelectObject(p $Canvas, p r8)'
      System::Call 'gdi32::DeleteObject(p r9)'
    ${EndIf}
    System::Store L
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
    ; This one comes with a size of its own
    Call ${un}PageRect
    ${Px} 200 $3
    System::Call 'user32::SetWindowPos(p $Page, p 0, i r0, i r1, i r2, i r3, i 0x14)'
    ; Setup shows its buttons again after this, so they are left without a size
    ${For} $0 1 3
      GetDlgItem $1 $HWNDPARENT $0
      System::Call 'user32::SetWindowPos(p r1, p 0, i 0, i 0, i 0, i 0, i 0x14)'
    ${Next}
    GetDlgItem $1 $Page 1016
    ShowWindow $1 ${SW_HIDE}
    GetDlgItem $1 $Page 1027
    ShowWindow $1 ${SW_HIDE}

    !insertmacro Text 0 0 ${PAGE_W} 40 "" $FontTitle ${PAINT_CREAM} ${WRAPPED} $Title

    GetDlgItem $4 $Page 1004
    !insertmacro PxRect ${RING} 62 ${PAGE_W} 6
    System::Call 'uxtheme::SetWindowTheme(p r4, w " ", w " ")'
    System::Call 'user32::SetWindowLongW(p r4, i -20, i 0)'
    System::Call 'user32::SetWindowPos(p r4, p 0, i r0, i r1, i r2, i r3, i 0x34)'
    SendMessage $4 ${PBM_SETBARCOLOR} 0 ${PAINT_COPPER}
    SendMessage $4 ${PBM_SETBKCOLOR} 0 ${PAINT_PANEL}
    IntOp $5 $2 + 1
    IntOp $6 $3 + 1
    System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i r5, i r6, i r3, i r3) p .r7'
    System::Call 'user32::SetWindowRgn(p r4, p r7, i 1)'

    GetDlgItem $4 $Page 1006
    !insertmacro PxRect ${RING} 80 ${PAGE_W} 40
    System::Call 'user32::SetWindowPos(p r4, p 0, i r0, i r1, i r2, i r3, i 0x14)'
    SendMessage $4 ${WM_SETFONT} $FontStatus 0
    SetCtlColors $4 ${DIM} ${INK}
  FunctionEnd

  ; Installing or removing stopped part of the way: says so, and shows the way
  ; out, which is Setup's own Cancel button under one of our pictures
  Function ${un}Stopped
    GetDlgItem $4 $Page 1004
    ShowWindow $4 ${SW_HIDE}
    GetDlgItem $4 $Page 1006
    ShowWindow $4 ${SW_HIDE}
    !insertmacro Text 0 44 ${PAGE_W} 80 "Something stopped it part of the way. Close this window, then try again." $FontText ${PAINT_QUIET} ${WRAPPED} $4
    StrCpy $Page $HWNDPARENT
    GetDlgItem $9 $HWNDPARENT 2
    System::Call 'user32::GetWindowLongW(p r9, i -16) i .r4'
    IntOp $4 $4 | 0x04000000
    System::Call 'user32::SetWindowLongW(p r9, i -16, i r4)'
    !insertmacro PxRect ${PAGE_X} 318 88 40
    System::Call 'user32::SetWindowPos(p r9, p 0, i r0, i r1, i r2, i r3, i 0x14)'
    ShowWindow $9 ${SW_SHOW}
    StrCpy $4 ${COPPER}
    Call ${un}PictureButton
    StrCpy $1 $Picture
    StrCpy $2 $9
    StrCpy $4 0
    Call ${un}DrawButton
  FunctionEnd

  ; Coax can't be replaced or removed while it runs. Asked before anything is
  ; touched; Cancel leaves the viewer on the page they were on.
  Function ${un}CloseCoax
    StrCpy $Busy 1
    !insertmacro RestartManager_StartSession $R7
    ${If} $R7 == ""
      StrCpy $Busy 0
      Return
    ${EndIf}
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
    StrCpy $Busy 0
    ${IfThen} $R8 = 1 ${|} Abort ${|}
  FunctionEnd
!macroend

!insertmacro CoaxShared ""
!insertmacro CoaxShared "un."

Function .onGUIEnd
  Call DropFonts
FunctionEnd

Function un.onGUIEnd
  Call un.DropFonts
FunctionEnd

; Setup's own buttons only show after something went wrong, to leave
MiscButtonText "Back" "Next" "Close" "Close"

; ---- installer pages ---------------------------------------------------------

Function StartPage
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  Call NewPage

  StrCpy $Updating 0
  ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${If} $ExistingVersion == ""
    !insertmacro Text 0 0 ${PAGE_W} 40 "Install ${PRODUCTNAME}" $FontTitle ${PAINT_CREAM} ${WRAPPED} $Title
    !insertmacro Text 0 44 ${PAGE_W} 24 "Live TV from your own sources." $FontText ${PAINT_QUIET} ${WRAPPED} $4
    !insertmacro Text 0 88 200 22 "Installs in" $FontText ${PAINT_DIM} ${WRAPPED} $4
    !insertmacro Text 0 110 262 22 "$INSTDIR" $FontText ${PAINT_CREAM} ${PATH} $FolderText
    ; Its words end where the page does
    ${Px} 340 $0
    ${Px} 106 $1
    !insertmacro Button ${WORDS} "Change" ChangeFolder $4
    StrCpy $0 0
    ${Px} 150 $1
    !insertmacro Button ${TICK} "Add a desktop shortcut" "" $ShortcutBox
    ${NSD_Check} $ShortcutBox
    !insertmacro Buttons "Install" GoOn "Cancel" GiveUp
  ${Else}
    StrCpy $Updating 1
    nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
    Pop $VersionCompareResult
    ${If} $VersionCompareResult = 0
      !insertmacro Text 0 0 ${PAGE_W} 40 "Reinstall ${PRODUCTNAME}" $FontTitle ${PAINT_CREAM} ${WRAPPED} $Title
      !insertmacro Text 0 44 ${PAGE_W} 80 "Version ${VERSION} is already installed. Installing it again repairs it. Your sources and settings stay." $FontText ${PAINT_QUIET} ${WRAPPED} $4
      !insertmacro Buttons "Reinstall" GoOn "Cancel" GiveUp
    ${ElseIf} $VersionCompareResult = -1
      !insertmacro Text 0 0 ${PAGE_W} 40 "Go back to ${VERSION}?" $FontTitle ${PAINT_CREAM} ${WRAPPED} $Title
      !insertmacro Text 0 44 ${PAGE_W} 80 "A newer version, $ExistingVersion, is installed. An older one may not read its settings." $FontText ${PAINT_QUIET} ${WRAPPED} $4
      !insertmacro Buttons "Replace it" GoOn "Cancel" GiveUp
    ${Else}
      !insertmacro Text 0 0 ${PAGE_W} 40 "Update ${PRODUCTNAME}" $FontTitle ${PAINT_CREAM} ${WRAPPED} $Title
      !insertmacro Text 0 44 ${PAGE_W} 80 "From version $ExistingVersion to ${VERSION}.$\nYour sources and settings stay." $FontText ${PAINT_QUIET} ${WRAPPED} $4
      !insertmacro Buttons "Update" GoOn "Cancel" GiveUp
    ${EndIf}
  ${EndIf}
  !insertmacro ShowPage
FunctionEnd

Function StartPageLeave
  Call CloseCoax
  ${If} $Updating = 0
    ${NSD_GetState} $ShortcutBox $WantsShortcut
  ${EndIf}
FunctionEnd

Function ChangeFolder
  Pop $0
  StrCpy $Busy 1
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
    !insertmacro SetText $FolderText "$INSTDIR"
  ${EndIf}
  StrCpy $Busy 0
FunctionEnd

Function ProgressPage
  Call DressProgress
  ${If} $Updating = 1
    !insertmacro SetText $Title "Updating ${PRODUCTNAME}"
  ${Else}
    !insertmacro SetText $Title "Installing ${PRODUCTNAME}"
  ${EndIf}
FunctionEnd

Function ProgressPageLeave
  ${If} ${Abort}
    ${If} $Updating = 1
      !insertmacro SetText $Title "${PRODUCTNAME} wasn${U+2019}t updated"
    ${Else}
      !insertmacro SetText $Title "${PRODUCTNAME} wasn${U+2019}t installed"
    ${EndIf}
    Call Stopped
  ${EndIf}
FunctionEnd

Function FinishPage
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  Call NewPage
  StrCpy $OpenAfter 1
  ${If} $Updating = 1
    !insertmacro Text 0 0 ${PAGE_W} 40 "${PRODUCTNAME} is up to date" $FontTitle ${PAINT_CREAM} ${WRAPPED} $Title
  ${Else}
    !insertmacro Text 0 0 ${PAGE_W} 40 "${PRODUCTNAME} is ready" $FontTitle ${PAINT_CREAM} ${WRAPPED} $Title
  ${EndIf}
  !insertmacro Text 0 44 ${PAGE_W} 80 "To copy your sources to a TV or another computer, open Settings > Sources and choose Send to a device." $FontText ${PAINT_QUIET} ${WRAPPED} $4
  !insertmacro Buttons "Open ${PRODUCTNAME}" GoOn "Close" JustClose
  !insertmacro ShowPage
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
  !insertmacro Text 0 0 ${PAGE_W} 40 "Remove ${PRODUCTNAME}?" $FontTitle ${PAINT_CREAM} ${WRAPPED} $Title
  !insertmacro Text 0 44 ${PAGE_W} 64 "Your sources and settings stay on this computer, ready for next time, unless you tick the box." $FontText ${PAINT_QUIET} ${WRAPPED} $4
  StrCpy $0 0
  ${Px} 126 $1
  !insertmacro Button ${TICK} "Delete my sources and settings too" "" $DataBox
  ${If} $DeleteAppDataCheckboxState = 1
    ${NSD_Check} $DataBox
  ${EndIf}
  !insertmacro Buttons "Remove" un.GoOn "Cancel" un.GiveUp
  !insertmacro ShowPage
FunctionEnd

Function un.StartPageLeave
  Call un.CloseCoax
  ${NSD_GetState} $DataBox $DeleteAppDataCheckboxState
FunctionEnd

Function un.ProgressPage
  Call un.DressProgress
  !insertmacro SetText $Title "Removing ${PRODUCTNAME}"
FunctionEnd

Function un.ProgressPageLeave
  ${If} ${Abort}
    !insertmacro SetText $Title "${PRODUCTNAME} wasn${U+2019}t removed"
    Call un.Stopped
  ${EndIf}
FunctionEnd

Function un.LastPage
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  Call un.NewPage
  !insertmacro Text 0 0 ${PAGE_W} 40 "${PRODUCTNAME} is removed" $FontTitle ${PAINT_CREAM} ${WRAPPED} $Title
  ${If} $DeleteAppDataCheckboxState = 1
    !insertmacro Text 0 44 ${PAGE_W} 80 "Your sources and settings are deleted too." $FontText ${PAINT_QUIET} ${WRAPPED} $4
  ${Else}
    !insertmacro Text 0 44 ${PAGE_W} 80 "Your sources and settings stay for next time." $FontText ${PAINT_QUIET} ${WRAPPED} $4
  ${EndIf}
  !insertmacro Buttons "Close" un.GoOn "" ""
  !insertmacro ShowPage
FunctionEnd
