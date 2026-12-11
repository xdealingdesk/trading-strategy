using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// Read models that combine several arena parts: the battle terminal, bar replay, the tape and the per-user live
/// tick. Markers and activity are real fills only; the caller's own positions and trades come from their account.
/// </summary>
public sealed class TerminalService
{
    private readonly SymbolCatalog _catalog;
    private readonly MarketViewService _markets;
    private readonly BarService _bars;
    private readonly FillFeed _fills;
    private readonly TraderDirectory _directory;
    private readonly TradingEngine _engine;
    private readonly CalloutService _callouts;
    private readonly PresenceTracker _presence;
    private readonly MarketDataService _market;
    private readonly CurrencyConverter _fx;
    private readonly ArenaOptions _options;
    private readonly TimeProvider _time;

    public TerminalService(
        SymbolCatalog catalog,
        MarketViewService markets,
        BarService bars,
        FillFeed fills,
        TraderDirectory directory,
        TradingEngine engine,
        CalloutService callouts,
        PresenceTracker presence,
        MarketDataService market,
        CurrencyConverter fx,
        IOptions<ArenaOptions> options,
        TimeProvider time)
    {
        _catalog = catalog;
        _markets = markets;
        _bars = bars;
        _fills = fills;
        _directory = directory;
        _engine = engine;
        _callouts = callouts;
        _presence = presence;
        _market = market;
        _fx = fx;
        _options = options.Value;
        _time = time;
    }

    public async Task<BattleTerminalResponseDto?> GetTerminalAsync(
        string symbol, string? timeframe, int? bars, string? userKey, bool signedIn, string viewerKey, CancellationToken ct)
    {
        if (!_catalog.TryGetListed(symbol, out var spec)) return null;
        _presence.Touch(spec.Symbol, viewerKey);

        var ticker = _markets.GetTicker(spec.Symbol)!;
        var tf = BarAggregator.NormalizeTimeframe(timeframe ?? "M15");
        var series = await _bars.GetBarsAsync(spec.Symbol, tf, Math.Clamp(bars ?? 260, 20, 1500), ct);
        var fromUnix = series.Count > 0 ? series[0].Time : 0;

        var fills = _fills.Recent(spec.Symbol, 120, userKey);
        var counts = _fills.GetTraderFillCounts(_time.GetUtcNow());
        var cards = new Dictionary<string, TraderCard?>(StringComparer.Ordinal);
        TraderCard? CardOf(string traderId)
        {
            if (!cards.TryGetValue(traderId, out var card)) cards[traderId] = card = _directory.Find(traderId, userKey);
            return card;
        }

        var markers = fills
            .Where(f => f.TimeUnix >= fromUnix)
            .Take(60)
            .Select(f =>
            {
                var card = CardOf(f.TraderId);
                return new SmartMoneyAvatarMarkerDto(
                    MarkerId: "m-" + f.FillId,
                    TraderId: f.TraderId,
                    Handle: card?.Handle ?? "unknown",
                    Badge: card?.Badge ?? string.Empty,
                    AvatarColor: card?.AvatarColor ?? TraderDirectory.ColorOf(f.TraderId),
                    Initials: card?.Initials ?? "?",
                    WinRatePct: card?.WinRatePct ?? 0,
                    Symbol: f.Symbol,
                    Side: f.IsClose ? "CLOSE" : f.IsBuyDeal ? "BUY" : "SELL",
                    Lots: f.Lots,
                    Price: f.Price,
                    PnlUsd: Math.Round(f.RealizedPnlUsd ?? 0, 2),
                    TimeUnix: f.TimeUnix,
                    Note: f.Reason);
            })
            .ToList();

        var activity = fills.Take(40).Select(f => ToActivity(f, CardOf(f.TraderId), counts)).ToList();
        var top = _directory.GetTraders(userKey, signedIn)
            .Where(t => string.Equals(t.PrimarySymbol, spec.Symbol, StringComparison.OrdinalIgnoreCase))
            .Take(8)
            .ToList();

        IReadOnlyList<PaperPositionDto> positions = [];
        IReadOnlyList<PaperClosedTradeDto> trades = [];
        if (userKey is not null)
        {
            positions = _engine.GetOpenPositions(userKey, spec.Symbol);
            trades = _engine.GetClosedTrades(userKey, 50, spec.Symbol);
        }

        var callouts = _options.Features.Callouts ? _callouts.List(spec.Symbol, 20, userKey, viewerKey) : [];
        return new BattleTerminalResponseDto(ticker, tf, series, markers, activity, top, positions, trades, callouts);
    }

    public async Task<BarReplayDatasetDto?> GetReplayAsync(string symbol, string? timeframe, int? bars, CancellationToken ct)
    {
        if (!_catalog.TryGetListed(symbol, out var spec)) return null;
        var tf = BarAggregator.NormalizeTimeframe(timeframe ?? "M15");
        var series = await _bars.GetBarsAsync(spec.Symbol, tf, Math.Clamp(bars ?? 420, 20, 1500), ct);
        var quote = _market.GetQuote(spec.Symbol);
        return new BarReplayDatasetDto(
            Symbol: spec.Symbol,
            DisplayName: spec.DisplayName,
            Timeframe: tf,
            ContractSize: spec.ContractSize,
            ContractUnitLabel: spec.ContractUnitLabel,
            PipValuePerLotUsd: Math.Round(_fx.PipValuePerLotUsd(spec) ?? 0, 4),
            // The live spread when there is a quote, otherwise the symbol's reference spread setting.
            SpreadPts: quote is null ? spec.TypicalSpreadPoints : Math.Round((quote.Ask - quote.Bid) / spec.TickSize, 1),
            TickSize: spec.TickSize,
            Digits: spec.Digits,
            Bars: series);
    }

    /// <summary>The newest fill the viewer may see after <paramref name="afterSequence"/>, as a tape item.</summary>
    public ArenaActivityItemDto? LatestActivity(long afterSequence, string? userKey)
    {
        var fill = _fills.LatestVisibleSince(afterSequence, userKey);
        return fill is null ? null : ToActivity(fill, _directory.Find(fill.TraderId, userKey), _fills.GetTraderFillCounts(_time.GetUtcNow()));
    }

    /// <summary>The <c>ArenaTick</c> of one user: shared markets, the user's own account and positions.</summary>
    public ArenaLiveTickDto BuildLiveTick(string userKey, IReadOnlyList<CfdMarketTickerDto> markets, ArenaActivityItemDto? latest, string? toast) =>
        new(markets, _engine.GetAccount(userKey), _engine.GetOpenPositions(userKey), latest, toast, _time.GetUtcNow());

    private static ArenaActivityItemDto ToActivity(FillRecord f, TraderCard? card, IReadOnlyDictionary<string, int> counts) =>
        new(
            ActivityId: f.FillId,
            TimeUnix: f.TimeUnix,
            Symbol: f.Symbol,
            Action: f.IsClose
                ? f.Reason is ExitReasons.TakeProfit or ExitReasons.StopLoss ? f.Reason : f.IsLong ? "CLOSE_LONG" : "CLOSE_SHORT"
                : f.IsLong ? "LONG" : "SHORT",
            Price: f.Price,
            Lots: f.Lots,
            NotionalUsd: Math.Round(f.NotionalUsd, 2),
            SpreadCostUsd: Math.Round(f.SpreadCostUsd, 2),
            RealizedPnlUsd: f.RealizedPnlUsd is { } pnl ? Math.Round(pnl, 2) : null,
            TraderId: f.TraderId,
            TraderHandle: card?.Handle ?? "unknown",
            TraderBadge: card?.Badge ?? string.Empty,
            AvatarColor: card?.AvatarColor ?? TraderDirectory.ColorOf(f.TraderId),
            TraderTxCount: counts.GetValueOrDefault(f.TraderId));
}
