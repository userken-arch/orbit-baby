# For a VM, through its guest agent, which isn't in the person's session: starts orbit-check.exe there as whoever is signed in, with
# ordinary rights. Put orbit.exe and orbit-check.exe in C:\Users\Public\orbit-test first. Takes about 15 seconds, moves the mouse and types.
$d='C:\Users\Public\orbit-test'; $u=(Get-CimInstance Win32_ComputerSystem).UserName; if(-not $u){'nobody signed in'; exit 4}
if(Get-Process LogonUI -EA SilentlyContinue){'the screen is locked'; exit 4}
Remove-Item "$d\out.txt","$d\out.part" -EA SilentlyContinue
$a=New-ScheduledTaskAction -Execute "$d\orbit-check.exe" -WorkingDirectory $d
Register-ScheduledTask -TaskName orbit-test -Action $a -Principal (New-ScheduledTaskPrincipal -UserId $u -LogonType Interactive -RunLevel Limited) -Force | Out-Null; Start-ScheduledTask orbit-test
for($i=0;$i -lt 45;$i++){ Start-Sleep 1; if(Test-Path "$d\out.txt"){break} }
if(Test-Path "$d\out.txt"){Get-Content "$d\out.txt" -Encoding UTF8}else{'did not finish:'; Get-Content "$d\out.part" -Encoding UTF8 -EA SilentlyContinue; Get-Process orbit,orbit-check -EA SilentlyContinue | Stop-Process -Force}
Unregister-ScheduledTask orbit-test -Confirm:$false
