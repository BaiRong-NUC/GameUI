$ErrorActionPreference = 'Stop'
$outputDir = Join-Path $PSScriptRoot '../../public/tools'
[void](New-Item -ItemType Directory -Force -Path $outputDir)
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$binary = Join-Path (Resolve-Path $outputDir) 'GameUI-Uploader.exe'
$source = Join-Path $PSScriptRoot 'GameUIUploader.cs'
& $compiler /nologo /target:winexe /optimize+ /platform:anycpu /codepage:65001 /r:System.Net.Http.dll /r:System.Web.dll /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll "/out:$binary" $source
exit $LASTEXITCODE
