using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Endpoints;

namespace QuantMonitor.Api.Arena;

public static class ArenaServiceCollectionExtensions
{
    /// <summary>
    /// The arena: one quote book, one converter, one engine, one background loop (<see cref="ArenaEngineService"/>).
    /// Classes with a test constructor are registered with factories so the DI constructor is explicit.
    /// </summary>
    public static IServiceCollection AddArenaServices(this IServiceCollection services, bool runPaperEngine = true)
    {
        services.TryAddSingleton(TimeProvider.System);

        services.AddSingleton(sp => new ArenaDatabase(
            sp.GetRequiredService<IOptions<ArenaOptions>>(), sp.GetRequiredService<IOptions<MonitorOptions>>()));
        services.AddSingleton(sp => new SymbolCatalog(sp.GetRequiredService<IOptions<ArenaOptions>>()));
        services.AddSingleton(sp => new TradingCalendar(sp.GetRequiredService<IOptions<ArenaOptions>>()));
        services.AddSingleton(sp => new MarketDataService(
            sp.GetRequiredService<SymbolCatalog>(),
            sp.GetRequiredService<TradingCalendar>(),
            sp.GetRequiredService<IOptions<ArenaOptions>>(),
            sp.GetRequiredService<IOptions<MonitorOptions>>(),
            sp.GetRequiredService<IHostEnvironment>(),
            sp.GetRequiredService<TimeProvider>()));
        services.AddSingleton<IArenaQuoteSink>(sp => sp.GetRequiredService<MarketDataService>());
        services.AddSingleton<IMidPriceSource>(sp => sp.GetRequiredService<MarketDataService>());
        services.AddSingleton<CurrencyConverter>();

        services.AddSingleton(sp => new AccountStore(
            sp.GetRequiredService<ArenaDatabase>(), sp.GetRequiredService<IOptions<ArenaOptions>>(), sp.GetRequiredService<TimeProvider>()));
        services.AddSingleton(sp => new BarStore(
            sp.GetRequiredService<ArenaDatabase>(), sp.GetRequiredService<MarketDataService>(),
            sp.GetRequiredService<SymbolCatalog>(), sp.GetRequiredService<IOptions<ArenaOptions>>()));
        services.AddSingleton(sp => new BarService(
            sp.GetRequiredService<BarStore>(),
            sp.GetRequiredService<MarketDataService>(),
            sp.GetRequiredService<IMt5MonitorDataSource>() as IMarketCandleSource,
            sp.GetRequiredService<TimeProvider>(),
            sp.GetRequiredService<ILogger<BarService>>()));

        services.AddSingleton<TradingEngine>();
        services.AddSingleton<FillFeed>();
        services.AddSingleton<CopyTaskStore>();

        services.AddSingleton<StrategyFeedService>();
        services.AddSingleton<IStrategyTraderSource>(sp => sp.GetRequiredService<StrategyFeedService>());
        services.AddSingleton<StrategyUniverse>();
        services.TryAddSingleton<ITrenchSignalSource, NullTrenchSignalSource>();
        services.TryAddSingleton<IBrokerContractSource, NullBrokerContractSource>();

        services.AddSingleton<TraderDirectory>();
        services.AddSingleton<CopyTradeService>();
        services.AddSingleton<CalloutService>();
        services.AddSingleton<PresenceTracker>();
        services.AddSingleton<HubConnectionRegistry>();
        services.AddSingleton<MarketViewService>();
        services.AddSingleton<TerminalService>();
        services.AddSingleton<FlashService>();
        services.AddSingleton<ProfileService>();

        services.AddSingleton<ArenaEngineService>();
        services.AddSingleton<IArenaDiagnostics>(sp => sp.GetRequiredService<ArenaEngineService>());
        if (runPaperEngine) services.AddHostedService(sp => sp.GetRequiredService<ArenaEngineService>());
        return services;
    }
}
