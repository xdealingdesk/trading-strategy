#Requires -Version 7.0
# Read-only TLS and authentication checks. Never supply an owner token here.
param(
    [Parameter(Mandatory)][uri]$Api,
    [Parameter(Mandatory)][uri]$Origin
)
$ErrorActionPreference = 'Stop'
if ($Api.Scheme -ne 'https' -or $Origin.Scheme -ne 'https') { throw 'HTTPS origins required.' }
$uri = [uri]("wss://" + $Api.Authority + '/api/operator/stream')
foreach ($kind in 'native','browser') {
    $ws = [Net.WebSockets.ClientWebSocket]::new()
    $limit = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(12))
    try {
        if ($kind -eq 'browser') {
            $ws.Options.SetRequestHeader('Origin', $Origin.GetLeftPart([UriPartial]::Authority))
        }
        $ws.ConnectAsync($uri, $limit.Token).GetAwaiter().GetResult() | Out-Null
        $auth = [ArraySegment[byte]]::new([Text.Encoding]::UTF8.GetBytes('{"type":"auth","token":"invalid-synthetic-test"}'))
        $ws.SendAsync($auth, [Net.WebSockets.WebSocketMessageType]::Text, $true, $limit.Token).GetAwaiter().GetResult() | Out-Null
        $reply = $ws.ReceiveAsync([ArraySegment[byte]]::new([byte[]]::new(256)), $limit.Token).GetAwaiter().GetResult()
        if ($reply.MessageType -ne 'Close' -or [int]$reply.CloseStatus -ne 4401) {
            throw "Unexpected response to invalid credentials on $kind client."
        }
        [pscustomobject]@{Client=$kind; Transport='WSS'; Unauthenticated=[int]$reply.CloseStatus}
    } finally { $ws.Dispose(); $limit.Dispose() }
}
