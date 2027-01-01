import {spawnSync} from "node:child_process";
import {join} from "node:path";

const verify = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $trusted = @($identity, 'S-1-5-18', 'S-1-5-32-544')
  $directory = [System.Environment]::CurrentDirectory
  $raw = [Console]::In.ReadToEnd().Trim()
  $names = if ($raw.Length -gt 0) { $raw.Split([char]10) } else { @() }
  $paths = @($directory)
  foreach ($name in $names) {
    if (!$name -or [System.IO.Path]::GetFileName($name) -ne $name) { exit 1 }
    $paths += [System.IO.Path]::Combine($directory, $name)
  }
  foreach ($path in $paths) {
    $acl = if ($path -eq $directory) { [System.IO.Directory]::GetAccessControl($path) } else { [System.IO.File]::GetAccessControl($path) }
    if ($trusted -notcontains $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value) { exit 1 }
    $bytes = $acl.GetSecurityDescriptorBinaryForm()
    $descriptor = [System.Security.AccessControl.RawSecurityDescriptor]::new($bytes,0)
    if ($null -eq $descriptor.DiscretionaryAcl -or $descriptor.DiscretionaryAcl.Count -eq 0) { exit 1 }
    $inherits = $false
    foreach ($rule in $descriptor.DiscretionaryAcl) {
      if ($rule.AceType -eq 'AccessDenied') { continue }
      if ($rule.AceType -ne 'AccessAllowed') { exit 1 }
      $sid = $rule.SecurityIdentifier.Value
      if ($trusted -notcontains $sid) {
        if ($sid -ne 'S-1-3-0' -or !([int]$rule.AceFlags -band 8)) { exit 1 }
      } elseif ([int]$rule.AceFlags -band 1) { $inherits = $true }
    }
    if ($path -eq $directory -and !$inherits) { exit 1 }
  }
  [Console]::Write('private')
} catch { exit 1 }
`;

export function verifyWindowsStorage(names:readonly string[]):boolean {
  const root=process.env.SystemRoot;
  if(process.platform!=="win32"||!root||!/^[A-Za-z]:\\Windows$/i.test(root))return false;
  const result=spawnSync(join(root,"System32","WindowsPowerShell","v1.0","powershell.exe"),
    ["-NoLogo","-NoProfile","-NonInteractive","-Command",verify],{
      input:names.join("\n"),timeout:5000,maxBuffer:4096,encoding:"utf8",windowsHide:true,
      env:{SystemRoot:root,windir:root,PATH:join(root,"System32")},
    });
  return result.status===0&&!result.error&&result.stdout==="private"&&!result.stderr;
}
