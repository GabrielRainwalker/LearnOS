param(
 [string]$CorePython="$env:USERPROFILE\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe",
 [string]$HermesSource="$env:LOCALAPPDATA\hermes\hermes-agent",
 [string]$HermesPython="$env:LOCALAPPDATA\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe",
 [string]$HermesSitePackages="$env:LOCALAPPDATA\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages",
 [string]$BrowserNode="$env:USERPROFILE\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe",
 [string]$BrowserNodeModules="$env:USERPROFILE\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules",
 [string]$BrowserExecutable='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
 [string]$SourcePdf='D:\4. Arquivos\BIBLIOTECA\LIVROS\MATEMATICA\Kiselev_Systematic_Course_of_Arithmetic.pdf',
 [string]$Poppler="$env:USERPROFILE\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\poppler\Library\bin\pdftoppm.exe",
 [switch]$BuildOfflineRelease
)
$ErrorActionPreference='Stop'
$projectDirectory=Split-Path -Parent $PSScriptRoot
$arguments=@('-B','-X','utf8','-m','learning_os.app.certification',
 '--core-python',$CorePython,'--hermes-source',$HermesSource,'--hermes-python',$HermesPython,
 '--hermes-site-packages',$HermesSitePackages,'--browser-node',$BrowserNode,
 '--browser-node-modules',$BrowserNodeModules,'--browser-executable',$BrowserExecutable,
 '--source-pdf',$SourcePdf,'--poppler',$Poppler)
if($BuildOfflineRelease){$arguments+='--build-offline-release'}
Push-Location -LiteralPath $projectDirectory
try{& $CorePython @arguments;$result=$LASTEXITCODE}finally{Pop-Location}
exit $result
