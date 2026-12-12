# Validate the terminal's own MT5 report against the EA summary. English and zh-CN
# are the report languages used by the London and workstation terminals.
function Test-TxTesterReport {
    param([string]$Path, $Row, [switch]$RequireFullRealTicks)
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { return 'MT5 HTML report missing' }
    $reader = [IO.StreamReader]::new($Path, $true)
    try {
        $buffer = New-Object char[] 131072
        $read = $reader.ReadBlock($buffer, 0, $buffer.Length)
        $header = [string]::new($buffer, 0, $read)
    } finally { $reader.Dispose() }
    $fields = @{}
    foreach ($tr in [regex]::Matches($header, '(?is)<tr\b[^>]*>.*?</tr>')) {
        $cells = [regex]::Matches($tr.Value, '(?is)<td\b[^>]*>(.*?)</td>')
        if ($cells.Count -lt 2) { continue }
        $name = [Net.WebUtility]::HtmlDecode(($cells[0].Groups[1].Value -replace '<[^>]+>', '')).Trim().TrimEnd(':')
        $value = [Net.WebUtility]::HtmlDecode(($cells[1].Groups[1].Value -replace '<[^>]+>', '')).Trim()
        if ($value -match '^InpMagicNumber=(\d+)$') { $fields.Magic = $Matches[1] }
        if ($name) { $fields[$name] = $value }
    }
    $expected = @(
        @('Expert','专家',$Row.EA),
        @('Symbol','交易品种',$Row.Symbol),
        @('Period','期间',("$($Row.TF) ($($Row.From) - $($Row.To))")),
        @('Leverage','杠杆',("1:$($Row.Leverage)")),
        @('Currency','货币','USD')
    )
    foreach ($check in $expected) {
        $reported = $fields[$check[0]]
        if (!$reported) { $reported = $fields[$check[1]] }
        if ($reported -cne $check[2]) { return "$($check[0]) requested $($check[2]), HTML reported '$reported'" }
    }
    if ($Row.Magic -and $fields.Magic -ne [string]$Row.Magic) { return 'Magic mismatch' }
    if ("$($Row.Model)" -eq '4') {
        $quality = $fields['History Quality']
        if (!$quality) { $quality = $fields['质量历史'] }
        if ($quality -notmatch '^(\d+(?:[.,]\d+)?)\s*%\s*(?:real\s+ticks|真实报价|真实点价|真实报价变动)\s*$') {
            return "Real-tick model requested, native HTML has no confirmed real-tick coverage: '$quality'"
        }
        $fraction = [double]::Parse($Matches[1].Replace(',','.'), [Globalization.CultureInfo]::InvariantCulture)
        if ($fraction -le 0 -or $fraction -gt 100 -or ($RequireFullRealTicks -and $fraction -ne 100)) {
            return "Real-tick coverage insufficient: '$quality'"
        }
    }
    $amounts = @(,@('Initial Deposit','初始入金',[double]$Row.Deposit))
    if ($Row.Mode -eq 'TESTER') {
        $amounts += ,@('Total Net Profit','总净盈利',([double]$Row.Net + [double]$Row.Floating))
    }
    foreach ($check in $amounts) {
        $reported = $fields[$check[0]]
        if (!$reported) { $reported = $fields[$check[1]] }
        $number = 0.0
        if (![double]::TryParse(($reported -replace '\s',''), [Globalization.NumberStyles]::Float,
            [Globalization.CultureInfo]::InvariantCulture, [ref]$number) -or
            [math]::Abs($number - [double]$check[2]) -gt 0.011) {
            return "$($check[0]) expected $($check[2]), HTML reported '$reported'"
        }
    }
    return ''
}
