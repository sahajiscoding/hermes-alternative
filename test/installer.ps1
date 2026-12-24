# Installs the packaged app like a user would, starts it, and uninstalls it again.
$ErrorActionPreference = 'Stop'

$setup = Get-ChildItem dist-pack/Hermes-Alternative-Setup-*.exe
$install = Start-Process $setup.FullName -ArgumentList '/S', '/currentuser' -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "The installer failed (exit code $($install.ExitCode))." }

$folder = "$env:LOCALAPPDATA\Programs\Hermes Alternative"
node test/electron-smoke.mjs "$folder\Hermes Alternative.exe"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not (Test-Path "$folder\resources\app-update.yml")) { throw 'app-update.yml is missing, so the installed app could not update itself.' }

Start-Process "$folder\Uninstall Hermes Alternative.exe" -ArgumentList '/S', '/currentuser' -Wait
