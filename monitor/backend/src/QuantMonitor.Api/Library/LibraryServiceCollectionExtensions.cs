using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Arena;

namespace QuantMonitor.Api.Library;

public static class LibraryServiceCollectionExtensions
{
    /// <summary>
    /// The strategy library reader (hosted), its arena trader feed and its trenches signals. Call before
    /// AddArenaServices: when the library is disabled the arena falls back to the empty trench source.
    /// </summary>
    public static IServiceCollection AddStrategyLibrary(this IServiceCollection services)
    {
        services.TryAddSingleton(TimeProvider.System);
        services.AddSingleton<StrategyLibraryReader>();
        services.AddHostedService(sp => sp.GetRequiredService<StrategyLibraryReader>());

        services.AddSingleton<LibraryTraderSource>();
        services.AddSingleton<IStrategyTraderSource>(sp => sp.GetRequiredService<LibraryTraderSource>());
        // Lets the monitor feed leave a strategy to its library trader (one arena trader per strategy).
        services.AddSingleton<ILibraryInstanceDirectory>(sp => sp.GetRequiredService<StrategyLibraryReader>());

        services.AddSingleton<ITrenchSignalSource>(sp =>
            sp.GetRequiredService<IOptions<StrategyLibraryOptions>>().Value.IsEnabled()
                ? new LibraryTrenchSignalSource(sp.GetRequiredService<StrategyLibraryReader>())
                : new NullTrenchSignalSource());
        services.AddSingleton<IBrokerContractSource>(sp =>
            sp.GetRequiredService<IOptions<StrategyLibraryOptions>>().Value.IsEnabled()
                ? sp.GetRequiredService<StrategyLibraryReader>()
                : new NullBrokerContractSource());
        return services;
    }
}
