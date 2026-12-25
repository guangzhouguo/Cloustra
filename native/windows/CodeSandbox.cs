using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Web.Script.Serialization;

// AppContainer has no network capabilities. Only a disposable copy of the
// declared worktree/runtime receives its unique SID, never the source checkout.
// See learn.microsoft.com/windows/win32/secauthz/implementing-an-appcontainer.
partial class OwnedProcess {
 public class SandboxConfig {public string Name,Root,Executable,Workspace,Temp;public string[] Args;public int Parent,Timeout;public bool Project;}
 [StructLayout(LayoutKind.Sequential)] struct SecurityCaps {public IntPtr Sid,Capabilities;public uint Count,Reserved;}
 [StructLayout(LayoutKind.Sequential)] struct StartupEx {public Startup Startup;public IntPtr Attributes;}
 [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr caps,uint count,out IntPtr sid);
 [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
 [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,EntryPoint="CreateProcessW")] static extern bool CreateSandboxProcess(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref StartupEx startup,out Child child);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text,uint revision,out IntPtr descriptor,out uint size);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool SetFileSecurity(string file,uint info,IntPtr descriptor);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr value);
 [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes {public int Size;public IntPtr Descriptor;public bool Inherit;}
 [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateWindowStation(string name,uint flags,uint access,ref SecurityAttributes attributes);
 [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
 [DllImport("user32.dll",SetLastError=true)] static extern bool SetProcessWindowStation(IntPtr station);
 [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,uint flags,uint access,ref SecurityAttributes attributes);
 [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
 [DllImport("user32.dll")] static extern bool CloseWindowStation(IntPtr station);
 [DllImport("user32.dll",SetLastError=true)] static extern bool SetUserObjectSecurity(IntPtr handle,ref uint information,IntPtr descriptor);
 static SecurityAttributes ObjectSecurity(string sid,string rights){
  IntPtr descriptor;uint size;
  string user=WindowsIdentity.GetCurrent().User.Value;
  if(!ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(A;;GA;;;SY)(A;;GA;;;"+user+")(A;;"+rights+";;;"+sid+")(A;;GA;;;RC)S:(ML;;NW;;;LW)",1,out descriptor,out size))throw new Win32Exception();
  var attributes=new SecurityAttributes();attributes.Size=Marshal.SizeOf(typeof(SecurityAttributes));attributes.Descriptor=descriptor;return attributes;
 }
 static bool SandboxName(string name){Guid value;return name!=null&&name.StartsWith("Cloustra.Check.")&&Guid.TryParseExact(name.Substring(15),"N",out value);}
 static int CleanupSandbox(string name){if(!SandboxName(name))return 1;int result=DeleteAppContainerProfile(name);return result==0||result==unchecked((int)0x80070002)?0:1;}
 static void SandboxAccess(string directory,SecurityIdentifier sid,FileSystemRights rights){
  var acl=Directory.GetAccessControl(directory,AccessControlSections.Access);
  acl.AddAccessRule(new FileSystemAccessRule(sid,rights,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));Directory.SetAccessControl(directory,acl);
 }
 static int RunSandbox(string[] args){
  IntPtr sid=IntPtr.Zero,list=IntPtr.Zero,cap=IntPtr.Zero,policy=IntPtr.Zero,job=IntPtr.Zero,parent=IntPtr.Zero,station=IntPtr.Zero,desktop=IntPtr.Zero;Child child=new Child();SandboxConfig config=null;bool assigned=false,profile=false,initialized=false;
  string step="configuration";
  try{
   if(args.Length!=2)throw new Exception();config=new JavaScriptSerializer().Deserialize<SandboxConfig>(File.ReadAllText(args[1]));
   if(!SandboxName(config.Name)||config.Timeout<100||config.Timeout>180000||!Path.IsPathRooted(config.Root)||!Path.GetFullPath(config.Workspace).StartsWith(Path.GetFullPath(config.Root)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new Exception();
   var basic=new ProcessBasic();int returned;
   if(NtQueryInformationProcess(GetCurrentProcess(),0,ref basic,Marshal.SizeOf(typeof(ProcessBasic)),out returned)!=0||basic.Parent.ToInt64()!=config.Parent)throw new Exception();
   parent=OpenProcess(0x00100000,false,(uint)config.Parent);if(parent==IntPtr.Zero||WaitForSingleObject(parent,0)!=258)throw new Exception();
   int result=CreateAppContainerProfile(config.Name,config.Name,"Cloustra disposable code check",IntPtr.Zero,0,out sid);if(result!=0)Marshal.ThrowExceptionForHR(result);profile=true;
   var identity=new SecurityIdentifier(sid);SandboxAccess(config.Root,identity,FileSystemRights.ReadAndExecute);
   // A service's medium-integrity desktop prevents USER32 initialization in an
   // AppContainer. Use a private low-integrity desktop, never the user's desktop.
   step="desktop";var desktopSecurity=ObjectSecurity(identity.Value,"0xf01ff");try{desktop=CreateDesktop(config.Name,IntPtr.Zero,IntPtr.Zero,0,0xf01ff,ref desktopSecurity);if(desktop==IntPtr.Zero)throw new Win32Exception();}finally{LocalFree(desktopSecurity.Descriptor);}
   if(config.Project){
    SandboxAccess(config.Temp,identity,FileSystemRights.Modify);
    SandboxAccess(Path.Combine(config.Workspace,".local","test-vite-cache"),identity,FileSystemRights.Modify);
    IntPtr descriptor;uint size;
    if(!ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;OICI;NW;;;LW)",1,out descriptor,out size))throw new Win32Exception();
    try{foreach(var path in new[]{config.Temp,Path.Combine(config.Workspace,".local","test-vite-cache")})if(!SetFileSecurity(path,0x10,descriptor))throw new Win32Exception();}finally{LocalFree(descriptor);}
   }
   IntPtr length=IntPtr.Zero;int attributes=2;InitializeProcThreadAttributeList(IntPtr.Zero,attributes,0,ref length);list=Marshal.AllocHGlobal(length);
   if(!InitializeProcThreadAttributeList(list,attributes,0,ref length))throw new Win32Exception();initialized=true;
   var caps=new SecurityCaps();caps.Sid=sid;cap=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecurityCaps)));Marshal.StructureToPtr(caps,cap,false);
   if(!UpdateProcThreadAttribute(list,0,new IntPtr(0x20009),cap,new IntPtr(Marshal.SizeOf(typeof(SecurityCaps))),IntPtr.Zero,IntPtr.Zero))throw new Win32Exception();
   policy=Marshal.AllocHGlobal(4);Marshal.WriteInt32(policy,1);if(!UpdateProcThreadAttribute(list,0,new IntPtr(0x2000e),policy,new IntPtr(4),IntPtr.Zero,IntPtr.Zero))throw new Win32Exception();
   job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)throw new Win32Exception();var limits=new Limits();limits.Basic.Flags=0x2000;
   if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Limits))))throw new Win32Exception();
   var startup=new StartupEx();startup.Startup.Size=Marshal.SizeOf(typeof(StartupEx));startup.Startup.Desktop=config.Name;startup.Startup.Flags=0x100;startup.Startup.Input=GetStdHandle(-10);startup.Startup.Output=GetStdHandle(-11);startup.Startup.Error=GetStdHandle(-12);startup.Attributes=list;
   var command=new StringBuilder(Quote(config.Executable));foreach(string arg in config.Args)command.Append(' ').Append(Quote(arg));
   step="create-process";if(!CreateSandboxProcess(config.Executable,command,IntPtr.Zero,IntPtr.Zero,true,0x0008000c,IntPtr.Zero,config.Workspace,ref startup,out child))throw new Win32Exception();
   if(!AssignProcessToJobObject(job,child.Process))throw new Win32Exception();assigned=true;if(ResumeThread(child.Thread)==0xffffffff)throw new Win32Exception();
   uint stopped=WaitForMultipleObjects(2,new[]{parent,child.Process},false,(uint)config.Timeout);if(stopped!=1)return 124;
   uint exitCode;return GetExitCodeProcess(child.Process,out exitCode)?unchecked((int)exitCode):1;
  }catch(Exception error){Console.Error.WriteLine("Windows code sandbox failed at "+step+": "+error.GetType().Name+" "+Marshal.GetLastWin32Error());return 125;}
  finally{
   if(child.Process!=IntPtr.Zero&&!assigned)TerminateProcess(child.Process,1);if(job!=IntPtr.Zero)CloseHandle(job);
   if(child.Process!=IntPtr.Zero){WaitForSingleObject(child.Process,5000);CloseHandle(child.Process);}if(child.Thread!=IntPtr.Zero)CloseHandle(child.Thread);
   if(parent!=IntPtr.Zero)CloseHandle(parent);if(initialized)DeleteProcThreadAttributeList(list);if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);if(cap!=IntPtr.Zero)Marshal.FreeHGlobal(cap);if(policy!=IntPtr.Zero)Marshal.FreeHGlobal(policy);
   if(desktop!=IntPtr.Zero)CloseDesktop(desktop);if(station!=IntPtr.Zero)CloseWindowStation(station);
   if(profile)CleanupSandbox(config.Name);if(sid!=IntPtr.Zero)FreeSid(sid);
  }
 }
}
