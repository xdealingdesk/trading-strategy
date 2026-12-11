using System.Diagnostics;

namespace QuantMonitor.Api.Services;

/// <summary>
/// Standalone Windows Service mode (`--strategy-runner-service`) that supervises
/// the isolated S1 & S2 live strategy execution engine (`tradingx_live_strategy_runner.py`)
/// completely decoupled from the read-only `QuantMonitorApi` MT5 Manager web service.
/// </summary>
public sealed class StrategyRunnerServiceHost(ILogger<StrategyRunnerServiceHost> logger) : BackgroundService
{
    private const string PythonExe = @"C:\MT5-Quant\Monitor\python312\python.exe";
    private const string RunnerScript = @"C:\MT5-Quant\Strategies\tradingx_live_strategy_runner.py";
    private const string RunnerConfig = @"C:\MT5-Quant\Strategies\live_runners_config.json";

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            if (!File.Exists(PythonExe) || !File.Exists(RunnerScript) || !File.Exists(RunnerConfig))
            {
                logger.LogWarning("Strategy runner prerequisites missing; retrying in 15s.");
                await Task.Delay(TimeSpan.FromSeconds(15), stoppingToken);
                continue;
            }

            Process? proc = null;
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = PythonExe,
                    Arguments = $"\"{RunnerScript}\" --supervise --config \"{RunnerConfig}\"",
                    WorkingDirectory = Path.GetDirectoryName(RunnerScript) ?? @"C:\MT5-Quant\Strategies",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };

                proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
                proc.OutputDataReceived += (_, e) =>
                {
                    if (!string.IsNullOrWhiteSpace(e.Data))
                        logger.LogInformation("[StrategyRunner] {Line}", e.Data);
                };
                proc.ErrorDataReceived += (_, e) =>
                {
                    if (!string.IsNullOrWhiteSpace(e.Data))
                        logger.LogWarning("[StrategyRunner-ERR] {Line}", e.Data);
                };

                if (!proc.Start())
                {
                    await Task.Delay(TimeSpan.FromSeconds(10), stoppingToken);
                    continue;
                }

                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                logger.LogInformation("Started TradingXStrategyRunner supervisor (PID {Pid}).", proc.Id);

                await proc.WaitForExitAsync(stoppingToken);
                logger.LogWarning("StrategyRunner exited with code {Code}; restarting in 5s.", proc.ExitCode);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                TryKillTree(proc);
                break;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "StrategyRunner supervisor fault; restarting in 10s.");
                TryKillTree(proc);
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

    private static void TryKillTree(Process? proc)
    {
        if (proc is null) return;
        try
        {
            if (!proc.HasExited) proc.Kill(entireProcessTree: true);
        }
        catch
        {
            // Ignore shutdown races
        }
    }
}
