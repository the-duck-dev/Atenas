$ErrorActionPreference = "Stop"

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    throw "csc.exe not found at $csc"
}

$outExe = Join-Path $PSScriptRoot "Atenas-Downloader.exe"
$srcCs = Join-Path $PSScriptRoot "AtenasDownloader.cs"
$iconPath = Join-Path (Split-Path $PSScriptRoot -Parent) "src-tauri\icons\icon.ico"

$args = @(
    "/nologo",
    "/target:winexe",
    "/optimize+",
    "/out:$outExe",
    "/r:System.dll",
    "/r:System.Drawing.dll",
    "/r:System.Windows.Forms.dll",
    "/r:System.Runtime.Serialization.dll",
    "/r:System.IO.Compression.FileSystem.dll"
)

if (Test-Path $iconPath) {
    $args += "/win32icon:$iconPath"
}

$args += $srcCs

& $csc @args
if ($LASTEXITCODE -ne 0) {
    throw "Failed to compile Atenas-Downloader.exe"
}

Write-Host "Built $outExe"
