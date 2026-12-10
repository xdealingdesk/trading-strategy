"""Fetch daily PnL, return %, win rate, and swap audit from London AWS Quant Trading MT5 EAs via SSM.

Reads live JSON telemetry emitted by:
  - Strategy 1: Gold_S1_Trad_IntradayCFD_EA (Magic 20262101, M30 No-Overnight)
  - Strategy 2: Gold_S2_XHS_AI_IntradayCFD_EA (Magic 20262102, H1 No-Overnight)

Archives daily Markdown report to Obsidian Vault and JSONL history to repo data/.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
INSTANCE_ID = "i-0ff33f8f70e98c4d0"
AWS_REGION = "eu-west-2"
OBSIDIAN_DIR = Path(r"D:\obsidian\Obsidian Vault\02-Areas\宏观量化交易体系\London-EA-Daily-PnL")


def query_london_telemetry(instance_id: str = INSTANCE_ID, region: str = AWS_REGION) -> dict[str, Any]:
    cmd_id = subprocess.check_output(
        [
            "aws",
            "ssm",
            "send-command",
            "--region",
            region,
            "--instance-ids",
            instance_id,
            "--document-name",
            "AWS-RunPowerShellScript",
            "--timeout-seconds",
            "60",
            "--parameters",
            'commands=["powershell -NoProfile -ExecutionPolicy Bypass -File C:\\MT5-Quant\\read_telemetry.ps1"]',
            "--query",
            "Command.CommandId",
            "--output",
            "text",
        ],
        text=True,
    ).strip()

    subprocess.run(
        [
            "aws",
            "ssm",
            "wait",
            "command-executed",
            "--region",
            region,
            "--command-id",
            cmd_id,
            "--instance-id",
            instance_id,
        ],
        check=False,
    )

    inv = json.loads(
        subprocess.check_output(
            [
                "aws",
                "ssm",
                "get-command-invocation",
                "--region",
                region,
                "--command-id",
                cmd_id,
                "--instance-id",
                instance_id,
                "--query",
                "{Status:Status,Stdout:StandardOutputContent,Stderr:StandardErrorContent}",
                "--output",
                "json",
            ],
            text=True,
        )
    )
    if inv.get("Status") != "Success":
        raise RuntimeError(f"SSM telemetry query failed: {inv}")
    stdout = (inv.get("Stdout") or "").strip()
    return json.loads(stdout)


def _fmt_money(v: float | None) -> str:
    if v is None:
        return "-"
    return f"{'+' if v >= 0 else '-'}${abs(v):,.2f}"


def _fmt_pct(v: float | None) -> str:
    if v is None:
        return "-"
    return f"{v:+.2f}%"


def render_markdown_report(data: dict[str, Any], sydney_now: datetime) -> str:
    date_str = sydney_now.strftime("%Y-%m-%d")
    s1 = data.get("s1")
    s2 = data.get("s2")
    procs = data.get("running_terminals") or []

    rows = [
        ("S1 传统趋势 (M30 不过夜)", s1),
        ("S2 小红书 AI 四引擎 (H1 不过夜)", s2),
    ]

    tot_init = 0.0
    tot_eq = 0.0
    tot_today_pnl = 0.0
    tot_cum_pnl = 0.0
    tot_today_trades = 0
    tot_today_wins = 0
    tot_swap = 0.0
    active_count = 0

    table_lines = [
        "| 策略 | 账号 / 模式 | 初始资金 | 当前净值 | 今日盈亏 (USD) | 今日盈利率 | 累计盈亏 | 累计收益率 | 今日胜率 (笔) | 累计胜率 (笔) | 隔夜仓息 | 状态 |",
        "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: | ---: | :---: |",
    ]

    for label, s in rows:
        if not s:
            table_lines.append(
                f"| **{label}** | 未挂载/等待首报 | $100,000.00 | - | - | - | - | - | - | - | - | 待登录启动 |"
            )
            continue
        active_count += 1
        init_cap = float(s.get("initial_capital", 100000.0))
        eq = float(s.get("equity", init_cap))
        today_net = float(s.get("today_net_pnl", 0.0))
        today_ret = float(s.get("today_return_pct", 0.0))
        cum_pnl = eq - init_cap
        cum_ret = float(s.get("total_return_pct", 0.0))
        t_tr = int(s.get("today_trades", 0))
        t_w = int(s.get("today_wins", 0))
        t_wr = float(s.get("today_win_rate_pct", 0.0))
        a_tr = int(s.get("total_trades", 0))
        a_w = int(s.get("total_wins", 0))
        a_wr = float(s.get("total_win_rate_pct", 0.0))
        swap = float(s.get("total_swap_usd", 0.0))
        pos = str(s.get("position", "FLAT"))
        algo = "ON" if s.get("algo_allowed") else "OFF"

        tot_init += init_cap
        tot_eq += eq
        tot_today_pnl += today_net
        tot_cum_pnl += cum_pnl
        tot_today_trades += t_tr
        tot_today_wins += t_w
        tot_swap += swap

        table_lines.append(
            f"| **{label}** | `{s.get('login')}` ({s.get('account_mode')}) | ${init_cap:,.0f} | ${eq:,.2f} "
            f"| {_fmt_money(today_net)} | {_fmt_pct(today_ret)} | {_fmt_money(cum_pnl)} | {_fmt_pct(cum_ret)} "
            f"| {t_wr:.1f}% ({t_w}/{t_tr}) | {a_wr:.1f}% ({a_w}/{a_tr}) | ${swap:,.2f} | {pos} / Algo:{algo} |"
        )

    comb_today_ret = (tot_today_pnl / max(tot_eq - tot_today_pnl, 1.0) * 100.0) if active_count else 0.0
    comb_cum_ret = (tot_cum_pnl / max(tot_init, 1.0) * 100.0) if active_count else 0.0

    lines = [
        "---",
        f"date: {date_str}",
        f"checked_at_sydney: {sydney_now.strftime('%Y-%m-%d %H:%M:%S %Z')}",
        f"checked_at_utc: {data.get('checked_at_utc', '')}",
        f"london_instance: {INSTANCE_ID}",
        "tags: [quant, mt5, london-ea, daily-pnl]",
        "---",
        "",
        f"# 伦敦量化双 EA 每日盈亏与胜率战报（{date_str}）",
        "",
        f"- **服务器**：AWS London `eu-west-2` · `Quant Trading` (`13.135.237.107` / `{INSTANCE_ID}`)",
        f"- **巡检时间**：`{sydney_now.strftime('%Y-%m-%d %H:%M AEDT')}` / `{data.get('checked_at_utc', '')}`",
        f"- **运行中 MT5 终端进程数**：`{len(procs)}` 个",
        "",
        "## 1. 双策略今日与累计战绩汇总",
        *table_lines,
        "",
        "## 2. 组合总览与隔夜仓息审计",
        f"- **组合今日净盈亏**：**{_fmt_money(tot_today_pnl)}**（今日盈利率 **{_fmt_pct(comb_today_ret)}**）",
        f"- **组合累计净盈亏**：**{_fmt_money(tot_cum_pnl)}**（累计收益率 **{_fmt_pct(comb_cum_ret)}**，总净值 **${tot_eq:,.2f}**）",
        f"- **CFD 隔夜仓息审计**：累计 Swap = **${tot_swap:,.2f}**（{'✅ 严格不过夜零仓息' if abs(tot_swap) < 0.01 else '⚠️ 检测到隔夜仓息，请核查服务器时区与强平日志'}）",
        "",
    ]
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch London MT5 Dual-EA Daily PnL Report via SSM")
    parser.add_argument("--no-obsidian", action="store_true", help="Skip writing to Obsidian Vault")
    args = parser.parse_args()

    sydney_now = datetime.now().astimezone()
    data = query_london_telemetry()
    md = render_markdown_report(data, sydney_now)

    # Save local JSONL history and latest Markdown
    data_dir = REPO_ROOT / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    record = {
        "date_sydney": sydney_now.strftime("%Y-%m-%d"),
        "checked_at_sydney": sydney_now.isoformat(),
        **data,
    }
    with (data_dir / "london_ea_daily_pnl.jsonl").open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, ensure_ascii=False) + "\n")
    (data_dir / "latest_london_ea_report.md").write_text(md, encoding="utf-8")

    # Archive to Obsidian Vault alongside the other two daily morning workflows
    if not args.no_obsidian and OBSIDIAN_DIR.parent.exists():
        OBSIDIAN_DIR.mkdir(parents=True, exist_ok=True)
        (OBSIDIAN_DIR / f"{sydney_now.strftime('%Y-%m-%d')}.md").write_text(md, encoding="utf-8")

    print(md)


if __name__ == "__main__":
    main()
