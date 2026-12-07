# Build in project-local staging so a rebuild never replaces the portable data folder.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$python = Join-Path $root '.venv\Scripts\python.exe'
$work = Join-Path $root '.build'
$stage = Join-Path $work ('stage-' + [guid]::NewGuid().ToString('N'))
$release = Join-Path $root 'dist\OncoVault'

function Assert-ProjectPath([string]$path) {
    $full = [IO.Path]::GetFullPath($path)
    if (!$full.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Path outside project: $full"
    }
    for ($p = $full; $p -ne $root; $p = [IO.Path]::GetDirectoryName($p)) {
        if ((Test-Path -LiteralPath $p) -and
            ((Get-Item -Force -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Redirected build path: $p"
        }
    }
}

$temp = Join-Path $work 'tmp'
foreach ($path in @($stage, $release, $temp)) { Assert-ProjectPath $path }
[void][IO.Directory]::CreateDirectory($temp)
$saved = @{}
$buildEnv = @{
    TEMP = $temp; TMP = $temp; TMPDIR = $temp
    PYINSTALLER_CONFIG_DIR = (Join-Path $work 'cache')
    PYTHONDONTWRITEBYTECODE = '1'; PIP_DISABLE_PIP_VERSION_CHECK = '1'
}
foreach ($key in $buildEnv.Keys) {
    $saved[$key] = [Environment]::GetEnvironmentVariable($key)
    [Environment]::SetEnvironmentVariable($key, $buildEnv[$key])
}
Push-Location $root
try {
    if (!(Test-Path $python)) { throw 'Create .venv and install requirements-desktop.txt first.' }
    Push-Location frontend
    try {
        if (!(Test-Path 'node_modules\.bin\vite.cmd')) {
            & npm.cmd ci
            if ($LASTEXITCODE) { throw 'npm.cmd ci failed.' }
        }
        & npm.cmd run build
        if ($LASTEXITCODE) { throw 'Frontend build failed.' }
    } finally { Pop-Location }

    $arguments = @(
        '--onedir', '--windowed', '--noconfirm', '--noupx', '--name', 'OncoVault',
        '--distpath', $stage, '--workpath', (Join-Path $work 'work'),
        '--specpath', (Join-Path $work 'spec'), '--paths', $root,
        '--icon', (Join-Path $root 'desktop\assets\oncovault.ico'),
        '--add-data', "${root}\desktop\assets\oncovault.ico;desktop/assets",
        '--add-data', "${root}\frontend\dist;frontend/dist",
        '--collect-submodules', 'uvicorn', '--collect-data', 'webview',
        '--collect-all', 'pythonnet', '--collect-all', 'clr_loader',
        '--hidden-import', 'clr', '--hidden-import', 'webview.platforms.edgechromium',
        '--hidden-import', 'fastapi', '--hidden-import', 'openpyxl', '--hidden-import', 'httpx',
        '--exclude-module', 'pytest', (Join-Path $root 'desktop\app.py')
    )
    & $python -B -m PyInstaller @arguments
    if ($LASTEXITCODE) { throw 'PyInstaller failed.' }

    $package = Join-Path $stage 'OncoVault'
    $previous = Join-Path $stage 'previous'
    $items = @('_internal', 'OncoVault.exe')
    [void][IO.Directory]::CreateDirectory($release)
    [void][IO.Directory]::CreateDirectory($previous)
    $savedItems = @()
    $published = @()
    try {
        foreach ($name in $items) {
            $old = Join-Path $release $name
            $new = Join-Path $package $name
            $backup = Join-Path $previous $name
            foreach ($path in @($old, $new, $backup)) { Assert-ProjectPath $path }
            if (!(Test-Path -LiteralPath $new)) { throw "Missing package component: $name" }
            if (Test-Path -LiteralPath $old) {
                Move-Item -LiteralPath $old -Destination $backup
                $savedItems += $name
            }
            Move-Item -LiteralPath $new -Destination $old
            $published += $name
        }
    } catch {
        foreach ($name in $published) {
            Move-Item -LiteralPath (Join-Path $release $name) -Destination (Join-Path $package $name)
        }
        foreach ($name in $savedItems) {
            Move-Item -LiteralPath (Join-Path $previous $name) -Destination (Join-Path $release $name)
        }
        throw
    }
    Assert-ProjectPath $stage
    Remove-Item -LiteralPath $stage -Recurse -Force
    Write-Output "BUILD PASS: $release\OncoVault.exe"
} finally {
    Pop-Location
    foreach ($key in $buildEnv.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
}
