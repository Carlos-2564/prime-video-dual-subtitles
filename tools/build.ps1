# Package src/ into a shareable extension zip (manifest.json at zip root).
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot          # project root
$src = Join-Path $root 'src'
$manifestText = [System.IO.File]::ReadAllText((Join-Path $src 'manifest.json'), [System.Text.Encoding]::UTF8)
if ($manifestText -notmatch '"version"\s*:\s*"([^"]+)"') { throw 'Cannot read version from src/manifest.json' }
$version = $Matches[1]
$dist = Join-Path $root 'dist'
$zip = Join-Path $dist ('prime-video-dual-subtitles-v' + $version + '.zip')

if (-not (Test-Path -LiteralPath $src)) { throw "src directory not found: $src" }

New-Item -ItemType Directory -Force -Path $dist | Out-Null
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::Open($zip, 'Create')
try {
  Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {
    # Use forward slashes so macOS/Linux unzip keeps real directories.
    $entryName = $_.FullName.Substring($src.Length + 1).Replace('\', '/')
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $archive, $_.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally {
  $archive.Dispose()
}
$size = [math]::Round((Get-Item -LiteralPath $zip).Length / 1KB, 1)
Write-Host ("Packaged: {0} ({1} KB)" -f $zip, $size)
