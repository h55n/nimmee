import {spawnSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {join} from "node:path";

export function createPrivateTestRoot(parent:string,inherit=true){
  const system=process.env.SystemRoot;
  if(!system||!/^[A-Za-z]:\\Windows$/i.test(system))throw Error("Windows system directory unavailable");
  const name="nimmee-private-"+randomUUID();
  const script=String.raw`
$ErrorActionPreference = 'Stop'
$owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [System.Security.AccessControl.DirectorySecurity]::new()
$acl.SetOwner($owner)
$acl.SetAccessRuleProtection($true,$false)
$rule = [System.Security.AccessControl.FileSystemAccessRule]::new($owner,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
$acl.AddAccessRule($rule)
$path = [System.IO.Path]::Combine([System.Environment]::CurrentDirectory, [Console]::In.ReadToEnd())
if ([System.IO.Directory]::Exists($path)) { exit 1 }
$null = [System.IO.Directory]::CreateDirectory($path,$acl)
[Console]::Write('created')
`;
  const result=spawnSync(join(system,"System32","WindowsPowerShell","v1.0","powershell.exe"),
    ["-NoLogo","-NoProfile","-NonInteractive","-Command",inherit?script:script.replace("ContainerInherit,ObjectInherit","None")],
    {input:name,cwd:parent,timeout:10000,windowsHide:true,encoding:"utf8"});
  if(result.status!==0||result.stdout!=="created")throw Error("Private test directory unavailable");
  return join(parent,name);
}

export function createUntrustedTestSidecar(directory:string){
  const system=process.env.SystemRoot;
  if(!system||!/^[A-Za-z]:\\Windows$/i.test(system))throw Error("Windows system directory unavailable");
  const script=String.raw`
$ErrorActionPreference = 'Stop'
$acl = [System.Security.AccessControl.FileSecurity]::new()
$nobody = [System.Security.Principal.SecurityIdentifier]::new('S-1-0-0')
$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($nobody,'Read','Allow'))
$path = [System.IO.Path]::Combine([System.Environment]::CurrentDirectory,'fixture.sqlite-journal')
$stream = [System.IO.FileStream]::new($path,'CreateNew',[System.Security.AccessControl.FileSystemRights]::Write,'None',4096,'None',$acl)
$stream.Dispose()
[Console]::Write('created')
`;
  const result=spawnSync(join(system,"System32","WindowsPowerShell","v1.0","powershell.exe"),
    ["-NoLogo","-NoProfile","-NonInteractive","-Command",script],
    {cwd:directory,timeout:10000,windowsHide:true,encoding:"utf8"});
  if(result.status!==0||result.stdout!=="created")throw Error("Synthetic sidecar unavailable");
}
