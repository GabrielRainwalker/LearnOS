param(
 [Parameter(Mandatory=$true)][string]$CorePython,
 [Parameter(Mandatory=$true)][string]$HermesSource,
 [Parameter(Mandatory=$true)][string]$HermesPython,
 [Parameter(Mandatory=$true)][string]$HermesSitePackages,
 [Parameter(Mandatory=$true)][string]$BrowserNode,
 [Parameter(Mandatory=$true)][string]$BrowserNodeModules,
 [Parameter(Mandatory=$true)][string]$BrowserExecutable,
 [Parameter(Mandatory=$true)][string]$SourcePdf,
 [Parameter(Mandatory=$true)][string]$Poppler,
 [string]$StateDirectory,
 [switch]$EnableDevelopmentCatalog
)
$ErrorActionPreference='Stop'
$projectDirectory=Split-Path -Parent $PSScriptRoot
$arguments=@('-B','-X','utf8','-m','learning_os.surface.catalog_launcher',
 '--core-python',$CorePython,'--hermes-source',$HermesSource,'--hermes-python',$HermesPython,
 '--hermes-site-packages',$HermesSitePackages,'--browser-node',$BrowserNode,
 '--browser-node-modules',$BrowserNodeModules,'--browser-executable',$BrowserExecutable,
 '--source-pdf',$SourcePdf,'--poppler',$Poppler)
if($StateDirectory){$arguments+=@('--state-directory',$StateDirectory)}
if($EnableDevelopmentCatalog){$arguments+='--enable-development-catalog'}
Push-Location -LiteralPath $projectDirectory
try{& $CorePython @arguments;$result=$LASTEXITCODE}finally{Pop-Location}
exit $result
