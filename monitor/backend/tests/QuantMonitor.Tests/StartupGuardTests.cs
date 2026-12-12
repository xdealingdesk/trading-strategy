using Xunit;

namespace QuantMonitor.Tests;

/// <summary>The retired Python runner service must not start a second API host if it is still registered.</summary>
public sealed class StartupGuardTests
{
    [Fact]
    public void The_retired_strategy_runner_switch_refuses_to_start()
    {
        var entry = typeof(Program).Assembly.EntryPoint!;
        var previous = Environment.ExitCode;
        try
        {
            entry.Invoke(null, [new[] { "--strategy-runner-service" }]);   // returns at once: no host is built
            Assert.Equal(2, Environment.ExitCode);
        }
        finally
        {
            Environment.ExitCode = previous;
        }
    }
}
