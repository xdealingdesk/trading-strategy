using System.Diagnostics;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;

namespace QuantMonitor.Api.Services;

/// <summary>
/// Supervises the headless London Golden River MT5 read-only investor bridge poller (`mt5_real_poller.py`)
/// directly inside the `QuantMonitorApi` Windows Service process tree when `Monitor:Mode == "RealMt5"`.
/// Automatically restarts on unexpected exit and cleanly tears down child processes on service stop.
/// </summary>
public sealed class RealMt5PollerHostedService(
    IOptions<MonitorOptions> options,
    ILogger<RealMt5PollerHostedService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var opts = options.Value;
        if (!string.Equals(opts.Mode, "RealMt5", StringComparison.OrdinalIgnoreCase)
            || !opts.RealMt5.AutoManagePoller)
        {
            return;
        }

        var pyExe = opts.RealMt5.PythonExePath;
        var scriptPath = opts.RealMt5.PollerScriptPath;

        if (!File.Exists(pyExe) || !File.Exists(scriptPath))
        {
            logger.LogWarning(
                "RealMt5 poller supervisor skipped: python ({Py}) or script ({Script}) not found.",
                pyExe, scriptPath);
            return;
        }

        var workDir = Path.GetDirectoryName(scriptPath) ?? AppContext.BaseDirectory;

        while (!stoppingToken.IsCancellationRequested)
        {
            Process? proc = null;
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = pyExe,
                    Arguments = $"\"{scriptPath}\"",
                    WorkingDirectory = workDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };

                proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
                proc.OutputDataReceived += (_, e) =>
                {
                    if (!string.IsNullOrWhiteSpace(e.Data))
                    {
                        logger.LogInformation("[MT5-Poller] {Line}", e.Data);
                    }
                };
                proc.ErrorDataReceived += (_, e) =>
                {
                    if (!string.IsNullOrWhiteSpace(e.Data))
                    {
                        logger.LogWarning("[MT5-Poller-ERR] {Line}", e.Data);
                    }
                };

                if (!proc.Start())
                {
                    logger.LogError("Failed to start MT5 real poller process.");
                    await Task.Delay(TimeSpan.FromSeconds(10), stoppingToken);
                    continue;
                }

                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                logger.LogInformation("Started supervised London MT5 real-data poller (PID {Pid}).", proc.Id);

                await proc.WaitForExitAsync(stoppingToken);
                logger.LogWarning("London MT5 real-data poller exited with code {Code}; restarting in 5s.", proc.ExitCode);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                TryKillProcessTree(proc);
                break;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Error running London MT5 real-data poller; retrying in 10s.");
                TryKillProcessTree(proc);
            }
            finally
            {
                proc?.Dispose();
            }

            try
            {
                await Task.Delay(TimeSpan.FromSeconds(5), stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private static void TryKillProcessTree(Process? proc)
    {
        if (proc is null) return;
        try
        {
            if (!proc.HasExited)
            {
                proc.Kill(entireProcessTree: true);
            }
        }
        catch
        {
            // Ignore shutdown races
        }
    }
}
