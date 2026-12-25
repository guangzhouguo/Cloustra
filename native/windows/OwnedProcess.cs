using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

// One anonymous job owns exactly the child created here and its descendants.
// Closing this controller (including a crash) closes the job and ends them.
partial class OwnedProcess {
 [StructLayout(LayoutKind.Sequential)] struct Basic { public long PerProcess,PerJob;public uint Flags;public UIntPtr Min,Max;public uint Active;public UIntPtr Affinity;public uint Priority,Scheduling; }
 [StructLayout(LayoutKind.Sequential)] struct Io {public ulong ReadOps,WriteOps,OtherOps,ReadBytes,WriteBytes,OtherBytes;}
 [StructLayout(LayoutKind.Sequential)] struct Limits {public Basic Basic;public Io Io;public UIntPtr ProcessMemory,JobMemory,PeakProcess,PeakJob;}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup {public int Size;public string Reserved,Desktop,Title;public uint X,Y,XSize,YSize,XChars,YChars,Fill,Flags;public short Show,ReservedSize;public IntPtr ReservedBytes,Input,Output,Error;}
 [StructLayout(LayoutKind.Sequential)] struct Child {public IntPtr Process,Thread;public uint Pid,Tid;}
 [StructLayout(LayoutKind.Sequential)] struct ProcessBasic {public IntPtr Reserved1,Peb,Reserved2,Reserved3,Pid,Parent;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref Limits limits,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out Child child);
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll")] static extern uint WaitForMultipleObjects(uint count,IntPtr[] handles,bool all,uint ms);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
 [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process,int kind,ref ProcessBasic basic,int length,out int returned);
 static string Quote(string arg){var b=new StringBuilder("\"");int slashes=0;foreach(char c in arg){if(c=='\\'){slashes++;continue;}if(c=='\"'){b.Append('\\',slashes*2+1);b.Append(c);}else{b.Append('\\',slashes);b.Append(c);}slashes=0;}b.Append('\\',slashes*2);return b.Append('"').ToString();}
 static int Main(string[] args){
  if(args.Length>0&&args[0]=="--sandbox")return RunSandbox(args);
  if(args.Length==2&&args[0]=="--sandbox-cleanup")return CleanupSandbox(args[1]);
  IntPtr job=IntPtr.Zero,parent=IntPtr.Zero;Child child=new Child();bool assigned=false;
  try{
   if(args.Length<3)throw new Exception();uint parentId=uint.Parse(args[0]);
   var basic=new ProcessBasic();int returned;
   if(NtQueryInformationProcess(GetCurrentProcess(),0,ref basic,Marshal.SizeOf(typeof(ProcessBasic)),out returned)!=0||(ulong)basic.Parent.ToInt64()!=parentId)throw new Exception();
   parent=OpenProcess(0x00100000,false,parentId);if(parent==IntPtr.Zero||WaitForSingleObject(parent,0)!=258)throw new Exception();
   job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)throw new Exception();
   var limits=new Limits();limits.Basic.Flags=0x2000;
   if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Limits))))throw new Exception();
   var startup=new Startup();startup.Size=Marshal.SizeOf(typeof(Startup));startup.Flags=0x100;startup.Input=GetStdHandle(-10);startup.Output=GetStdHandle(-11);startup.Error=GetStdHandle(-12);
   var command=new StringBuilder();for(int i=2;i<args.Length;i++){if(i>2)command.Append(' ');command.Append(Quote(args[i]));}
   // The first instruction executes only after the job has taken ownership.
   if(!CreateProcess(args[2],command,IntPtr.Zero,IntPtr.Zero,true,0x08000004,IntPtr.Zero,args[1],ref startup,out child))throw new Win32Exception();
   if(!AssignProcessToJobObject(job,child.Process))throw new Win32Exception();assigned=true;
   if(ResumeThread(child.Thread)==0xffffffff)throw new Win32Exception();
   uint result=WaitForMultipleObjects(2,new[]{parent,child.Process},false,0xffffffff);
   if(result!=1)return 1;uint exitCode;return GetExitCodeProcess(child.Process,out exitCode)?unchecked((int)exitCode):1;
  }catch{Console.Error.WriteLine("Owned Windows process could not be started or supervised.");return 1;}
  finally{
   if(child.Process!=IntPtr.Zero&&!assigned)TerminateProcess(child.Process,1);
   if(job!=IntPtr.Zero)CloseHandle(job);
   if(child.Process!=IntPtr.Zero){WaitForSingleObject(child.Process,5000);CloseHandle(child.Process);}
   if(child.Thread!=IntPtr.Zero)CloseHandle(child.Thread);if(parent!=IntPtr.Zero)CloseHandle(parent);
  }
 }
}
