# Publishes the pages in docs/wiki to the repository's GitHub wiki.
# Run from the repository root:  powershell -ExecutionPolicy Bypass -File docs\wiki\publish.ps1
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '*.md'
$wiki = Join-Path $env:TEMP 'flag-responder.wiki'
if (Test-Path (Join-Path $wiki '.git')) {
  git -C $wiki pull --quiet
} else {
  git clone --quiet https://github.com/DaZeDLooN/flag-responder.wiki.git $wiki
}
Copy-Item $source $wiki -Force
git -C $wiki add -A
if (git -C $wiki status --porcelain) {
  git -C $wiki commit --quiet -m "Update wiki from docs/wiki"
  git -C $wiki push --quiet
  Write-Host "Wiki updated: https://github.com/DaZeDLooN/flag-responder/wiki"
} else {
  Write-Host "Wiki already up to date."
}
