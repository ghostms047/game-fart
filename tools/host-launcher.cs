// Game Fart native messaging launcher.
// Chrome starts this small executable without arguments. It reads
// GameFartHost.conf next to itself and pipes stdio to the Game Fart desktop app
// started with --native-host. Compile with the C# compiler that ships with
// Windows:
//   csc.exe /nologo /target:exe /out:GameFartHost.exe tools\host-launcher.cs
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal static class Program
{
    private static int Main()
    {
        string directory = AppDomain.CurrentDomain.BaseDirectory;
        string config = Path.Combine(directory, "GameFartHost.conf");
        if (!File.Exists(config))
        {
            Console.Error.WriteLine("Game Fart: GameFartHost.conf is missing.");
            return 1;
        }

        string[] lines = File.ReadAllLines(config);
        string executable = lines.Length > 0 ? lines[0].Trim().Trim('"') : string.Empty;
        string arguments = lines.Length > 1 ? lines[1].Trim() : string.Empty;
        if (executable.Length == 0 || !File.Exists(executable))
        {
            Console.Error.WriteLine("Game Fart: the desktop executable was not found: " + executable);
            return 1;
        }

        var startInfo = new ProcessStartInfo(executable, arguments)
        {
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = false,
            CreateNoWindow = true,
            WorkingDirectory = directory
        };

        using (Process child = Process.Start(startInfo))
        {
            if (child == null)
            {
                Console.Error.WriteLine("Game Fart: the desktop app could not start.");
                return 1;
            }

            var toChild = new Thread(delegate()
            {
                try
                {
                    Stream input = Console.OpenStandardInput();
                    input.CopyTo(child.StandardInput.BaseStream);
                    child.StandardInput.BaseStream.Flush();
                    child.StandardInput.Close();
                }
                catch (Exception)
                {
                    // Chrome closed the port.
                }
            });
            toChild.IsBackground = true;
            toChild.Start();

            try
            {
                child.StandardOutput.BaseStream.CopyTo(Console.OpenStandardOutput());
                Console.OpenStandardOutput().Flush();
            }
            catch (Exception)
            {
                // The child exited.
            }

            child.WaitForExit();
            return child.ExitCode;
        }
    }
}
