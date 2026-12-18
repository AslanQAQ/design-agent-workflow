import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const run=promisify(execFile);

// This native launch is available only through the opt-in drawing connection.
// The session-local mutex covers the check and process creation across chats.
const openIllustrator = String.raw`
$ErrorActionPreference = 'Stop'
$stage = 'desktop'
$mutex = $null
$held = $false
try {
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    if ($session -eq 0 -or -not [Environment]::UserInteractive) { throw 'No interactive session' }
    $shells = @([Diagnostics.Process]::GetProcessesByName('explorer') | Where-Object { $_.SessionId -eq $session })
    if ($shells.Count -eq 0) { throw 'Desktop shell not observed' }
    $stage = 'launch_lock'
    $mutex = [Threading.Mutex]::new($false, 'Local\IllustratorNativeWorkflow.ApplicationLaunch')
    try { $held = $mutex.WaitOne(4000) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (-not $held) { throw 'Another launch is in progress' }
    $stage = 'process_check'
    $existing = @([Diagnostics.Process]::GetProcessesByName('Illustrator') | Where-Object { $_.SessionId -eq $session })
    if ($existing.Count -gt 0) {
        $result = @{ action = 'already_running'; pid = $existing[0].Id }
    } else {
        $stage = 'installed_application'
        $key = Get-Item -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Illustrator.exe'
        $file = Get-Item -LiteralPath ($key.GetValue(''))
        if ($file.FullName -ne $env:ILLUSTRATOR_EXPECTED_EXE -or
            $file.VersionInfo.CompanyName -ne 'Adobe Inc.' -or $file.VersionInfo.ProductName -ne 'Adobe Illustrator 2026') {
            throw 'Registered application no longer matches the verified installation'
        }
        $stage = 'start_menu_shortcut'
        $programs = [Environment]::GetFolderPath('CommonPrograms')
        if (-not $programs) { throw 'Common Programs folder is unavailable' }
        $link = Get-Item -LiteralPath (Join-Path $programs 'Adobe Illustrator 2026.lnk')
        $shortcutReader = New-Object -ComObject WScript.Shell
        $shortcut = $shortcutReader.CreateShortcut($link.FullName)
        if ($shortcut.TargetPath -ne $file.FullName -or
            -not [string]::IsNullOrWhiteSpace($shortcut.Arguments) -or
            $shortcut.WorkingDirectory -ne $file.DirectoryName) {
            throw 'Start menu shortcut no longer matches the verified Illustrator target'
        }
        $linkBytes = [IO.File]::ReadAllBytes($link.FullName)
        if ($linkBytes.Length -lt 76 -or ([BitConverter]::ToUInt32($linkBytes, 20) -band 0x2000)) {
            throw 'Invalid shortcut or unexpected run-as flag'
        }
        $stage = 'start_menu_request'
        $explorer = Join-Path ([Environment]::GetFolderPath('Windows')) 'explorer.exe'
        Start-Process -FilePath $explorer -ArgumentList ('"' + $link.FullName + '"')
        $stage = 'start_menu_process'
        $watch = [Diagnostics.Stopwatch]::StartNew()
        $opened = $null
        do {
            $opened = [Diagnostics.Process]::GetProcessesByName('Illustrator') | Where-Object {
                try { $_.SessionId -eq $session -and $_.MainModule.FileName -eq $file.FullName }
                catch { $false }
            } | Select-Object -First 1
            if ($opened) { break }
            Start-Sleep -Milliseconds 200
        } while ($watch.ElapsedMilliseconds -lt 10000)
        if (-not $opened) { throw 'Start menu request sent, Illustrator process not observed' }
        $result = @{ action = 'launched'; pid = $opened.Id; via = 'start_menu' }
    }
} catch {
    $result = @{ action = 'unconfirmed'; stage = $stage }
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
}
$result | ConvertTo-Json -Compress`;

export async function openIllustratorIfClosed() {
  if (process.platform !== 'win32') return {action:'unconfirmed',stage:'desktop'};
  const expected = process.argv.slice(2).find(a=>a.startsWith('--illustrator-exe='))?.slice('--illustrator-exe='.length);
  if (!expected || !/^[a-z]:[\\/]/i.test(expected) || path.basename(expected).toLowerCase() !== 'illustrator.exe')
    return {action:'unconfirmed',stage:'missing_verified_illustrator_exe'};
  const powershell = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  try {
    const {stdout} = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', openIllustrator],
      {env:{...process.env,ILLUSTRATOR_EXPECTED_EXE:expected}, windowsHide:true, timeout:24000, encoding:'utf8', maxBuffer:8192});
    return JSON.parse(stdout.trim());
  } catch {
    // The OS may have received the launch before the helper lost its reply.
    return {action:'unconfirmed',stage:'launch_helper'};
  }
}

export async function diagnose(){
  const {stdout}=await run('python',[fileURLToPath(new URL('./dialogs.py',import.meta.url)),'illustrator'],
    {windowsHide:true,timeout:40000,maxBuffer:128*1024,encoding:'utf8'});
  return JSON.parse(stdout.trim());
}
export async function inspectRaster(file){
  const {stdout}=await run('python',[fileURLToPath(new URL('./raster_check.py',import.meta.url)),file],
    {windowsHide:true,timeout:20000,maxBuffer:16*1024,encoding:'utf8'});
  return JSON.parse(stdout.trim());
}
export async function convertJpeg(input,output,quality,ppi){
  await run('python',[fileURLToPath(new URL('./raster_check.py',import.meta.url)),input,output,String(quality),String(ppi)],
    {windowsHide:true,timeout:20000,maxBuffer:16*1024,encoding:'utf8'});
}
