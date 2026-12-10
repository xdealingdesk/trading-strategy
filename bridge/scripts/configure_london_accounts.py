"""Configure the two Golden River GR Demo accounts on London Quant Trading EC2 via SSM.

Usage:
  .venv/Scripts/python.exe scripts/configure_london_accounts.py ^
      --s1-login 10000101 --s1-pass "..." ^
      --s2-login 10000102 --s2-pass "..." ^
      --symbol XAUUSD.a --server GoldenRiverHolding-Trade
"""

from __future__ import annotations

import argparse
import json
import pathlib
import subprocess

INSTANCE_ID = "i-0ff33f8f70e98c4d0"
AWS_REGION = "eu-west-2"


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--s1-login", required=True)
    p.add_argument("--s1-pass", required=True)
    p.add_argument("--s2-login", required=True)
    p.add_argument("--s2-pass", required=True)
    p.add_argument("--symbol", default="XAUUSD.a")
    p.add_argument("--server", default="GoldenRiverHolding-Trade")
    args = p.parse_args()

    ps = f"""
$ErrorActionPreference = "Stop"
$iniS1 = @"
[Common]
Login={args.s1_login}
Password={args.s1_pass}
Server={args.server}
AutoConfiguration=false
EnableNews=false

[Experts]
Enabled=1
AllowLiveTrading=1
AllowDllImport=0

[StartUp]
Expert=Gold_S1_Trad_IntradayCFD_EA
Symbol={args.symbol}
Period=M30
"@
Set-Content -Path "C:\\MT5-Quant\\S1-Trad\\config\\startup_S1.ini" -Value $iniS1 -Encoding ASCII

$iniS2 = @"
[Common]
Login={args.s2_login}
Password={args.s2_pass}
Server={args.server}
AutoConfiguration=false
EnableNews=false

[Experts]
Enabled=1
AllowLiveTrading=1
AllowDllImport=0

[StartUp]
Expert=Gold_S2_XHS_AI_IntradayCFD_EA
Symbol={args.symbol}
Period=H1
"@
Set-Content -Path "C:\\MT5-Quant\\S2-XHS\\config\\startup_S2.ini" -Value $iniS2 -Encoding ASCII
Write-Output "CONFIGURED_OK S1={args.s1_login} S2={args.s2_login} SYMBOL={args.symbol} SERVER={args.server}"
"""
    tmp = pathlib.Path(r"d:\projects\tradingview-mcp\data\_tmp_ssm_cfg.json")
    tmp.parent.mkdir(parents=True, exist_ok=True)
    tmp.write_text(json.dumps({"commands": [ps]}), encoding="utf-8")
    try:
        cmd_id = subprocess.check_output(
            [
                "aws",
                "ssm",
                "send-command",
                "--region",
                AWS_REGION,
                "--instance-ids",
                INSTANCE_ID,
                "--document-name",
                "AWS-RunPowerShellScript",
                "--parameters",
                f"file://{tmp}",
                "--query",
                "Command.CommandId",
                "--output",
                "text",
            ],
            text=True,
        ).strip()
        subprocess.run(
            ["aws", "ssm", "wait", "command-executed", "--region", AWS_REGION, "--command-id", cmd_id, "--instance-id", INSTANCE_ID],
            check=False,
        )
        out = subprocess.check_output(
            [
                "aws",
                "ssm",
                "get-command-invocation",
                "--region",
                AWS_REGION,
                "--command-id",
                cmd_id,
                "--instance-id",
                INSTANCE_ID,
                "--query",
                "{Status:Status,Stdout:StandardOutputContent,Stderr:StandardErrorContent}",
                "--output",
                "json",
            ],
            text=True,
        )
        print(out)
    finally:
        tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
