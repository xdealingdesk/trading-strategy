using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Services;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class PaperArenaTests : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly WebApplicationFactory<Program> _factory;

    public PaperArenaTests(WebApplicationFactory<Program> factory)
    {
        _factory = factory;
    }

    [Fact]
    public void PaperEngine_ExecutesEcnOrderPartialCloseAndFullCloseAccurately()
    {
        var svc = new PaperTradingArenaService();
        var beforeAcct = svc.GetPaperAccount();

        var (ok, err, pos, afterOpen) = svc.PlacePaperOrder(new PlacePaperOrderRequest(
            Symbol: "XAUUSD",
            Side: "LONG",
            Lots: 1.00,
            StopLoss: 2600.0,
            TakeProfit: 3100.0,
            ZeroOvernight: true,
            Preset: "P2"));

        Assert.True(ok, err);
        Assert.NotNull(pos);
        Assert.Equal("LONG", pos.Side);
        Assert.Equal(1.00, pos.Lots);
        Assert.True(pos.ZeroOvernight);
        Assert.True(afterOpen.UsedMargin > beforeAcct.UsedMargin);

        // Partial close 50%
        var (okPartial, errPartial, partialClosed, _) = svc.ClosePaperPosition(
            pos.PositionId,
            new ClosePaperPositionRequest(ClosePercent: 50.0, Reason: "MANUAL"));

        Assert.True(okPartial, errPartial);
        Assert.NotNull(partialClosed);
        Assert.Equal(0.50, partialClosed.Lots);
        Assert.Equal("PARTIAL_50%", partialClosed.ExitReason);
        Assert.Equal(0.0, partialClosed.Swap);

        var remaining = svc.GetOpenPositions().Single(p => p.PositionId == pos.PositionId);
        Assert.Equal(0.50, remaining.Lots);

        // Full close remainder
        var (okFull, errFull, fullClosed, _) = svc.ClosePaperPosition(
            pos.PositionId,
            new ClosePaperPositionRequest(ClosePercent: 100.0, Reason: "MANUAL"));

        Assert.True(okFull, errFull);
        Assert.NotNull(fullClosed);
        Assert.Equal(0.50, fullClosed.Lots);
        Assert.DoesNotContain(svc.GetOpenPositions(), p => p.PositionId == pos.PositionId);
    }

    [Fact]
    public async Task ArenaHttpEndpoints_ServeTrenchesMarketsTerminalCopyTasksAndCallouts()
    {
        using var client = _factory.CreateClient();

        var trenches = await client.GetFromJsonAsync<TrenchesBoardDto>("/api/arena/trenches");
        Assert.NotNull(trenches);
        Assert.NotEmpty(trenches.Setup);
        Assert.NotEmpty(trenches.Breakout);
        Assert.NotEmpty(trenches.Live);

        var markets = await client.GetFromJsonAsync<List<CfdMarketTickerDto>>("/api/arena/markets");
        Assert.NotNull(markets);
        Assert.Contains(markets, m => m.Symbol == "XAUUSD");
        Assert.Contains(markets, m => m.Symbol == "NAS100");

        var terminal = await client.GetFromJsonAsync<BattleTerminalResponseDto>("/api/arena/terminal/XAUUSD?tf=M15&bars=180");
        Assert.NotNull(terminal);
        Assert.Equal("XAUUSD", terminal.Market.Symbol);
        Assert.NotEmpty(terminal.Bars);
        Assert.NotEmpty(terminal.AvatarMarkers);
        Assert.NotEmpty(terminal.RecentActivity);

        var createCopyResp = await client.PostAsJsonAsync("/api/arena/copy-tasks", new CreateCopyTaskRequest(
            TargetTraderId: "ea-gr-s1",
            SizingMode: "FIXED_LOT",
            FixedLots: 0.4,
            MaxRiskUsd: 500,
            ExitMode: "MIRROR_AUTO",
            ForceZeroOvernight: true));
        Assert.Equal(HttpStatusCode.OK, createCopyResp.StatusCode);

        var calloutResp = await client.PostAsJsonAsync("/api/arena/callouts", new CreateCalloutRequest(
            Symbol: "XAUUSD",
            Side: "LONG",
            Content: "Integration test callout"));
        Assert.Equal(HttpStatusCode.OK, calloutResp.StatusCode);

        // Verify pure institutional CFD contract fields & Phase 3 endpoints
        Assert.DoesNotContain(markets, m => m.Symbol == "BTCUSD");
        Assert.Contains(markets, m => m.Symbol == "XAGUSD" && m.ContractUnitLabel.Contains("oz"));
        Assert.All(markets, m => Assert.True(m.MarginPerLot100xUsd > 0 && m.PipValuePerLotUsd > 0));

        var flash = await client.GetFromJsonAsync<FlashArenaStateDto>("/api/arena/flash?symbol=XAUUSD");
        Assert.NotNull(flash);
        Assert.Equal("XAUUSD", flash.Symbol);
        Assert.NotEmpty(flash.RecentRounds);

        var betResp = await client.PostAsJsonAsync("/api/arena/flash/bet", new PlaceFlashBetRequest("XAUUSD", "UP", 100));
        Assert.Equal(HttpStatusCode.OK, betResp.StatusCode);

        var replay = await client.GetFromJsonAsync<BarReplayDatasetDto>("/api/arena/replay/XAUUSD?tf=M15&bars=240");
        Assert.NotNull(replay);
        Assert.Equal("XAUUSD", replay.Symbol);
        Assert.True(replay.Bars.Count >= 120);
    }
}
