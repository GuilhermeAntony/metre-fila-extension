$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $projectRoot
try {
  node scripts/check.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Package check failed.' }
  node --test tests/*.test.js
  if ($LASTEXITCODE -ne 0) { throw 'Tests failed.' }
  New-Item -ItemType Directory -Force -Path dist | Out-Null
  Compress-Archive -Path extension/* -DestinationPath dist/metre-fila-chrome-edge-0.1.0.zip -Force
  Compress-Archive -Path extension,tests,scripts,docs,README.md,package.json -DestinationPath dist/metre-fila-codigo-0.1.0.zip -Force
  Get-FileHash -Algorithm SHA256 dist/*.zip | ForEach-Object { "$($_.Hash.ToLower())  $([IO.Path]::GetFileName($_.Path))" } | Set-Content -Encoding utf8 dist/SHA256SUMS.txt
  Get-ChildItem dist | Select-Object Name,Length
} finally { Pop-Location }
