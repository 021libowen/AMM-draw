@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "ROOT=%~dp0.."
pushd "%ROOT%" || exit /b 1

set "PLATFORM=win-x64"
set "CREATE_ZIP=0"

:parse_args
if "%~1"=="" goto run
if /i "%~1"=="--zip" set "CREATE_ZIP=1" & shift & goto parse_args
if /i "%~1"=="--platform" set "PLATFORM=%~2" & shift & shift & goto parse_args
if /i "%~1"=="-h" goto help
if /i "%~1"=="--help" goto help
echo 未知参数: %~1
goto help

:help
echo.
echo 用法: scripts\package-offline-windows.bat [选项]
echo.
echo   --zip              额外生成 release\amm-offline-win-x64.zip
echo   --platform win-x64 目标平台（默认 win-x64）
echo   -h, --help         显示帮助
echo.
echo 示例:
echo   npm run package:offline:windows
echo   npm run package:offline:windows -- --zip
echo.
popd
exit /b 0

:run
echo 平台: %PLATFORM%
echo 项目: %CD%
echo.

set "AMM_TARGET_PLATFORM=%PLATFORM%"
call npm ci
if errorlevel 1 exit /b 1

call npm run package:offline
if errorlevel 1 exit /b 1

set "RELEASE_NAME=amm-offline-%PLATFORM%"
set "RELEASE_DIR=%CD%\release\%RELEASE_NAME%"

if not exist "%RELEASE_DIR%" (
  echo 错误: 未找到产物目录 %RELEASE_DIR%
  popd
  exit /b 1
)

if "%CREATE_ZIP%"=="1" (
  set "ZIP_PATH=%CD%\release\%RELEASE_NAME%.zip"
  echo.
  echo 生成压缩包: !ZIP_PATH!
  powershell -NoProfile -Command "Compress-Archive -Path '%RELEASE_DIR%' -DestinationPath '!ZIP_PATH!' -Force"
)

echo.
echo 打包完成。
echo 目录: %RELEASE_DIR%
if "%CREATE_ZIP%"=="1" echo 压缩包: %CD%\release\%RELEASE_NAME%.zip
echo.
echo 部署:
echo   cd %RELEASE_NAME%
echo   copy app\.env.example app\.env
echo   start.bat
echo.
echo 访问: http://localhost:3001

popd
exit /b 0
