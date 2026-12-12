# Dot-source this file, then call Assert-TxBrokerFlat before changing a bound account's mode.
function Assert-TxBrokerFlat {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TerminalDir,
        [Parameter(Mandatory)][ValidateRange(1, 9223372036854775807)][long]$Login,
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Server,
        [long]$InitialFundingDeal = 0,
        [string]$ExpectedSymbol = '',
        [string]$PythonExe = 'C:\MT5-Quant\Monitor\python312\python.exe',
        [ValidateRange(2, 180)][int]$TimeoutSeconds = 45
    )
    $ErrorActionPreference = 'Stop'
    $terminal = (Get-Item -LiteralPath (Join-Path $TerminalDir 'terminal64.exe')).FullName
    $python = (Get-Item -LiteralPath $PythonExe).FullName
    $getTerminal = {
        @(Get-CimInstance Win32_Process -Filter "Name='terminal64.exe'" |
            Where-Object { $_.ExecutablePath -ieq $terminal })
    }
    $before = @(& $getTerminal)
    if ($before.Count -ne 1) { throw 'The expected portable terminal must already be running exactly once.' }

    if (($InitialFundingDeal -gt 0) -ne [bool]$ExpectedSymbol -or $InitialFundingDeal -lt 0) {
        throw 'InitialFundingDeal and ExpectedSymbol must be supplied together for a first activation.'
    }
    $parameters = @{ path = $terminal; login = $Login; server = $Server; timeout_ms = $TimeoutSeconds * 1000
                     funding = $InitialFundingDeal; symbol = $ExpectedSymbol }
    $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($parameters | ConvertTo-Json -Compress)))
    $source = @"
import base64, json, os
import MetaTrader5 as mt5

config = json.loads(base64.b64decode('$payload'))
def normalized(path):
    return os.path.normcase(os.path.realpath(path))

def identity_matches():
    terminal, account = mt5.terminal_info(), mt5.account_info()
    directory = normalized(os.path.dirname(config['path']))
    return (terminal is not None and terminal.connected and account is not None
            and normalized(terminal.path) == directory and normalized(terminal.data_path) == directory
            and account.login == config['login'] and account.server == config['server'])

def check():
    if not mt5.initialize(path=config['path'], portable=True, timeout=config['timeout_ms']):
        return 'IPC_UNAVAILABLE'
    try:
        if not identity_matches():
            return 'ACCOUNT_OR_TERMINAL_MISMATCH'
        # Query all orders first, then all positions, including manual and other-magic exposure.
        orders = mt5.orders_get()
        positions = mt5.positions_get()
        if orders is None or positions is None:
            return 'BROKER_QUERY_FAILED'
        if not identity_matches():
            return 'ACCOUNT_OR_TERMINAL_MISMATCH'
        if orders or positions:
            return 'BROKER_EXPOSURE'
        if config['funding']:
            # Only a disabled, chart-only preflight session on a funded, unused T-group login.
            account, terminal = mt5.account_info(), mt5.terminal_info()
            if (not account or not terminal or terminal.trade_allowed or not account.trade_allowed
                    or not account.trade_expert or account.trade_mode != mt5.ACCOUNT_TRADE_MODE_REAL
                    or account.currency != 'USD' or account.leverage != 500 or account.credit
                    or account.margin or account.balance != 10000 or account.equity != 10000):
                return 'INITIAL_ACCOUNT_MISMATCH'
            deals = mt5.history_deals_get(0, 2147483647)
            if (deals is None or len(deals) != 1 or deals[0].type != mt5.DEAL_TYPE_BALANCE
                    or deals[0].ticket != config['funding'] or deals[0].profit != account.balance):
                return 'FUNDING_MISMATCH'
            symbol = mt5.symbol_info(config['symbol'])
            if not symbol or symbol.trade_mode != mt5.SYMBOL_TRADE_MODE_FULL or symbol.trade_tick_size <= 0:
                return 'SYMBOL_UNAVAILABLE'
            if not identity_matches():
                return 'ACCOUNT_OR_TERMINAL_MISMATCH'
        return 'FLAT'
    finally:
        mt5.shutdown()

print(check())
"@
    $startInfo = New-Object Diagnostics.ProcessStartInfo
    $startInfo.FileName = $python
    $startInfo.Arguments = '-I -'
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardInput = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($startInfo)
    try {
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        $process.StandardInput.WriteLine($source)
        $process.StandardInput.Close()
        if (-not $process.WaitForExit($TimeoutSeconds * 1000)) { throw 'Broker exposure probe timed out.' }
        $status = $output.Result.Trim()
        if ($process.ExitCode -ne 0 -or $status -notin 'FLAT','BROKER_EXPOSURE','IPC_UNAVAILABLE','BROKER_QUERY_FAILED','ACCOUNT_OR_TERMINAL_MISMATCH',
            'INITIAL_ACCOUNT_MISMATCH','FUNDING_MISMATCH','SYMBOL_UNAVAILABLE') {
            throw 'No valid broker exposure result. Check the Python interpreter, MT5 package and terminal connection.'
        }
        if ($status -cne 'FLAT') { throw "Account mode change refused by broker exposure probe ($status)." }
    } finally {
        if (-not $process.HasExited) { $process.Kill() }
        $process.Dispose()
    }
    $after = @(& $getTerminal)
    if ($after.Count -ne 1 -or $after[0].ProcessId -ne $before[0].ProcessId -or
        $after[0].CreationDate -ne $before[0].CreationDate) {
        throw 'The portable terminal restarted during the broker exposure probe.'
    }
}
