using System;
using System.IO;
using System.Diagnostics;
class Host {
 static void Pump(Stream src,Stream dst) {
  byte[] buf=new byte[32768]; int n;
  while((n=src.Read(buf,0,buf.Length))>0){ dst.Write(buf,0,n);dst.Flush(); }
 }
 static int Main(string[] args) {
  if(args.Length<1 || args[0]!="chrome-extension://dphohhljjfgcaonjifnbadnodhkllnlb/")return 2;
  string root=AppDomain.CurrentDomain.BaseDirectory;
  var info=new ProcessStartInfo(Path.Combine(root,"node.exe"),"--no-warnings main.cjs "+args[0]);
  info.WorkingDirectory=root; info.UseShellExecute=false; info.CreateNoWindow=true;
  info.RedirectStandardInput=true;info.RedirectStandardOutput=true;
  info.EnvironmentVariables.Remove("NODE_OPTIONS");info.EnvironmentVariables.Remove("NODE_PATH");
  using(var p=Process.Start(info)){
   var input = new System.Threading.Thread(() => {
    try { Pump(Console.OpenStandardInput(),p.StandardInput.BaseStream); }
    catch(IOException){} finally{p.StandardInput.Close();}
   });
   input.IsBackground=true; input.Start();
   try{Pump(p.StandardOutput.BaseStream,Console.OpenStandardOutput());}catch(IOException){if(!p.HasExited)p.Kill();}
   p.WaitForExit();return p.ExitCode;
  }
 }
}
