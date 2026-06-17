param(
  [string]$Platform = "win-x64",
  [switch]$Zip,
  [switch]$Help
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")

function Show-Help {
  Write-Host @"

用法: scripts/package-offline-windows.ps1 [选项]

  -Platform win-x64   目标平台，默认 win-x64
  -Zip                额外生成 release/amm-offline-win-x64.zip
  -Help               显示帮助

示例:
  npm run package:offline:windows
  pwsh scripts/package-offline-windows.ps1 -Zip

"@
}

if ($Help) {
  Show-Help
  exit 0
}

if ($env:OS -notlike "*Windows*") {
  Write-Error "此脚本需在 Windows 上运行。无法在 Mac/Linux 交叉打 Windows 包。"
}

Write-Host "平台: $Platform"
Write-Host "项目: $Root"
Write-Host ""

Push-Location $Root
try {
  $env:AMM_TARGET_PLATFORM = $Platform
  npm ci
  npm run package:offline

  $ReleaseName = "amm-offline-$Platform"
  $ReleaseDir = Join-Path $Root "release/$ReleaseName"

  if (-not (Test-Path $ReleaseDir)) {
    throw "未找到产物目录: $ReleaseDir"
  }

  if ($Zip) {
    $ZipPath = Join-Path $Root "release/$ReleaseName.zip"
    Write-Host ""
    Write-Host "生成压缩包: $ZipPath"
    if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
    Compress-Archive -Path $ReleaseDir -DestinationPath $ZipPath
  }

  Write-Host ""
  Write-Host "打包完成。"
  Write-Host "目录: $ReleaseDir"
  if ($Zip) { Write-Host "压缩包: $(Join-Path $Root "release/$ReleaseName.zip")" }
  Write-Host ""
  Write-Host "部署:"
  Write-Host "  cd $ReleaseName"
  Write-Host "  copy app\.env.example app\.env"
  Write-Host "  .\start.bat"
  Write-Host ""
  Write-Host "访问: http://localhost:3001"
}
finally {
  Pop-Location
}
