$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
npx -y wrangler@4 deploy
Get-Content -Raw proxy-token.txt | npx -y wrangler@4 secret put PROXY_TOKEN
Write-Host "LISTO"
