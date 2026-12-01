; 仅由固定模板展开内置目录预检脚本，用户路径通过环境传入。
!define MOON_DIRECTORY_PREFLIGHT "${__FILEDIR__}\install-directory.ps1"

!macro NSIS_HOOK_POSTINSTALL
  nsExec::ExecToStack '"$INSTDIR\runtime\node.exe" "$INSTDIR\runtime\workbench-install.mjs" activate'
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "$1"
    Abort "无法激活随包工作台，请重新安装。"
  ${EndIf}
!macroend
