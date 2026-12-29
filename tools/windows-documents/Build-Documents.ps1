[CmdletBinding()]
param([switch]$Test, [string]$TestOutput)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319'
$compiler = Get-ChildItem -Path 'C:/Program Files*/Microsoft Visual Studio/*/*/MSBuild/Current/Bin/Roslyn/csc.exe' | Select-Object -First 1 -ExpandProperty FullName
if (!$compiler) { $compiler = Join-Path $framework 'csc.exe' }
$metadata = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/UnionMetadata'
$winmd = Get-ChildItem -LiteralPath $metadata -Directory |
    Where-Object { $_.Name -match '^10\.0\.\d+\.\d+$' } |
    Sort-Object { [version]$_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName 'Windows.winmd' } |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$winmd -or !(Test-Path -LiteralPath $compiler)) { throw 'Install .NET Framework 4.8 and Windows SDK 10 to build.' }

$settings = [IO.File]::ReadAllLines((Join-Path $root '.env.local'))
$key = ($settings | Where-Object { $_ -match '^NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=' } | Select-Object -First 1) -replace '^[^=]+=', ''
$key = $key.Trim().Trim('"', "'")
if ($key -cnotmatch '^sb_publishable_[a-zA-Z0-9_-]+$' -or !($settings -contains 'NEXT_PUBLIC_SUPABASE_URL=https://gvezykqxlaemoebqwmtw.supabase.co')) {
    throw 'Only the portal public client key may be embedded.'
}
$build = Join-Path $root 'build/windows-documents'
[void][IO.Directory]::CreateDirectory($build)
$resource = Join-Path $build 'portal.key'
$icon = Join-Path $build 'portal.ico'
$png = [IO.File]::ReadAllBytes((Join-Path $root 'public/portal-192.png'))
$writer = [IO.BinaryWriter]::new([IO.File]::Create($icon))
try {
    $writer.Write([byte[]](0,0,1,0,1,0,192,192,0,0,1,0,32,0))
    $writer.Write([int]$png.Length)
    $writer.Write([int]22)
    $writer.Write($png)
} finally { $writer.Dispose() }

$refs = 'System','System.Core','System.Windows.Forms','System.Web.Extensions','System.Security','System.Drawing',
    'System.Runtime','System.Runtime.InteropServices.WindowsRuntime','System.Runtime.WindowsRuntime','System.Net.Http','System.Xml'
$arguments = @('/nologo','/optimize+','/platform:anycpu','/codepage:65001','/warn:4','/warnaserror+',
    ('/win32manifest:' + (Join-Path $PSScriptRoot 'app.manifest')), "/win32icon:$icon",
    ('/resource:' + $resource + ',portal.key'), "/reference:$winmd")
foreach ($ref in $refs) { $arguments += '/reference:' + (Join-Path $framework "$ref.dll") }
if ($Test) {
    $output = Join-Path $build 'DPHS-Documents-Test.exe'
    $arguments += @('/target:exe','/main:Dphs.Documents.Checks', (Join-Path $root 'tests/windows-documents.native.cs'))
} else {
    [void][IO.Directory]::CreateDirectory((Join-Path $root 'release'))
    $output = Join-Path $root 'release/DPHS-Documents-Setup.exe'
    $arguments += '/target:winexe'
}
if ($compiler -like '*Roslyn*') { $arguments += @('/deterministic+', '/langversion:5', '/utf8output') }
$arguments += "/out:$output"
foreach ($file in 'Portal.cs','WindowsShell.cs','Dialogs.cs','Program.cs') { $arguments += Join-Path $PSScriptRoot $file }
try {
    [IO.File]::WriteAllText($resource, $key, [Text.Encoding]::ASCII)
    & $compiler @arguments
    if ($LASTEXITCODE -ne 0) { throw 'Compilation failed.' }
} finally {
    if (Test-Path -LiteralPath $resource) { Remove-Item -LiteralPath $resource }
}
if ($Test) {
    if (!$TestOutput) { $TestOutput = $build }
    & $output $TestOutput
    if ($LASTEXITCODE -ne 0) { throw 'Windows integration tests failed.' }
} else {
    Get-FileHash -LiteralPath $output -Algorithm SHA256 | Select-Object Hash,Path
}
