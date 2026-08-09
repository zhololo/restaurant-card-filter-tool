param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 43127,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$ToolDirectory = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$RootDirectory = Join-Path $ToolDirectory "dist"
$DataDirectory = Join-Path $ToolDirectory "data"
$RosterFile = Join-Path $DataDirectory "fixed-roster.json"
$RosterApiPath = "/api/roster"
$SessionOpenApiPath = "/api/session/open"
$SessionHeartbeatApiPath = "/api/session/heartbeat"
$SessionCloseApiPath = "/api/session/close"
$SessionStaleSeconds = 600
$MaxRosterBytes = 1048576
$MaxRequestBytes = $MaxRosterBytes + 65536
$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$Listener = $null
$ToolUrl = "http://127.0.0.1:$Port/"

if (-not (Test-Path -LiteralPath (Join-Path $RootDirectory "index.html") -PathType Leaf)) {
    Write-Host "Build output not found." -ForegroundColor Red
    exit 1
}

if (-not (Test-Path -LiteralPath $DataDirectory -PathType Container)) {
    New-Item -ItemType Directory -Path $DataDirectory | Out-Null
}
if (-not (Test-Path -LiteralPath $RosterFile -PathType Leaf)) {
    [System.IO.File]::WriteAllText($RosterFile, "[]`n", $Utf8NoBom)
}

function Get-ContentType {
    param([string]$FilePath)

    switch ([System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()) {
        ".html" { return "text/html; charset=utf-8" }
        ".css"  { return "text/css; charset=utf-8" }
        ".js"   { return "text/javascript; charset=utf-8" }
        ".json" { return "application/json; charset=utf-8" }
        ".svg"  { return "image/svg+xml" }
        ".png"  { return "image/png" }
        ".jpg"  { return "image/jpeg" }
        ".jpeg" { return "image/jpeg" }
        ".ico"  { return "image/x-icon" }
        default { return "application/octet-stream" }
    }
}

function Test-IsClientDisconnectError {
    param([System.Exception]$Exception)

    # PowerShell 会把底层网络异常包裹成 MethodInvocationException，
    # 因此需要沿 InnerException 检查完整异常链。
    $CurrentException = $Exception
    while ($null -ne $CurrentException) {
        if (
            $CurrentException -is [System.IO.IOException] -or
            $CurrentException -is [System.Net.Sockets.SocketException] -or
            $CurrentException -is [System.ObjectDisposedException]
        ) {
            return $true
        }
        $CurrentException = $CurrentException.InnerException
    }

    return $false
}

function Test-ExistingTool {
    param([string]$BaseUrl)

    $Request = $null
    $Response = $null
    $Reader = $null
    try {
        $Request = [System.Net.HttpWebRequest]::Create($BaseUrl + "api/roster")
        $Request.Method = "GET"
        $Request.Timeout = 1200
        $Request.ReadWriteTimeout = 1200
        $Request.KeepAlive = $false
        $Request.Proxy = $null
        $Response = [System.Net.HttpWebResponse]$Request.GetResponse()
        $Reader = [System.IO.StreamReader]::new(
            $Response.GetResponseStream(),
            [System.Text.Encoding]::UTF8
        )
        [void]$Reader.ReadToEnd()

        return (
            [int]$Response.StatusCode -eq 200 -and
            $Response.ContentType.StartsWith(
                "application/json",
                [System.StringComparison]::OrdinalIgnoreCase
            )
        )
    }
    catch {
        return $false
    }
    finally {
        if ($null -ne $Reader) {
            $Reader.Dispose()
        }
        if ($null -ne $Response) {
            $Response.Dispose()
        }
    }
}

function Write-HttpResponse {
    param(
        [System.IO.Stream]$Stream,
        [int]$StatusCode,
        [string]$StatusText,
        [string]$ContentType,
        [byte[]]$Content,
        [bool]$WriteBody
    )

    $HeaderText = (
        "HTTP/1.1 {0} {1}`r`n" +
        "Content-Type: {2}`r`n" +
        "Content-Length: {3}`r`n" +
        "Cache-Control: no-store`r`n" +
        "X-Content-Type-Options: nosniff`r`n" +
        "Connection: close`r`n`r`n"
    ) -f $StatusCode, $StatusText, $ContentType, $Content.Length

    try {
        $HeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($HeaderText)
        $Stream.Write($HeaderBytes, 0, $HeaderBytes.Length)
        if ($WriteBody -and $Content.Length -gt 0) {
            $Stream.Write($Content, 0, $Content.Length)
        }
        $Stream.Flush()
    }
    catch {
        if (Test-IsClientDisconnectError $_.Exception) {
            # 浏览器刷新、关闭或取消请求时，连接中断属于正常情况。
            # 只结束当前响应，不能让整个后台服务退出。
            return
        }
        throw
    }
}

function Read-HttpRequest {
    param([System.IO.Stream]$Stream)

    $Memory = [System.IO.MemoryStream]::new()
    $Buffer = New-Object byte[] 8192
    $HeaderEnd = -1
    [int]$ContentLength = 0

    try {
        while ($Memory.Length -lt $MaxRequestBytes) {
            $ReadCount = $Stream.Read($Buffer, 0, $Buffer.Length)
            if ($ReadCount -le 0) {
                break
            }
            $Memory.Write($Buffer, 0, $ReadCount)
            $AllBytes = $Memory.ToArray()

            if ($HeaderEnd -lt 0) {
                for ($Index = 0; $Index -le $AllBytes.Length - 4; $Index++) {
                    if (
                        $AllBytes[$Index] -eq 13 -and
                        $AllBytes[$Index + 1] -eq 10 -and
                        $AllBytes[$Index + 2] -eq 13 -and
                        $AllBytes[$Index + 3] -eq 10
                    ) {
                        $HeaderEnd = $Index
                        break
                    }
                }

                if ($HeaderEnd -ge 0) {
                    $HeaderText = [System.Text.Encoding]::ASCII.GetString(
                        $AllBytes,
                        0,
                        $HeaderEnd
                    )
                    $HeaderLines = $HeaderText -split "`r`n"
                    $Headers = @{}
                    for ($LineIndex = 1; $LineIndex -lt $HeaderLines.Length; $LineIndex++) {
                        $SeparatorIndex = $HeaderLines[$LineIndex].IndexOf(":")
                        if ($SeparatorIndex -gt 0) {
                            $HeaderName = $HeaderLines[$LineIndex].Substring(0, $SeparatorIndex).Trim()
                            $HeaderValue = $HeaderLines[$LineIndex].Substring($SeparatorIndex + 1).Trim()
                            $Headers[$HeaderName] = $HeaderValue
                        }
                    }

                    if ($Headers.ContainsKey("Content-Length")) {
                        if (-not [int]::TryParse(
                            $Headers["Content-Length"],
                            [ref]$ContentLength
                        )) {
                            throw "Invalid Content-Length."
                        }
                    }
                    if ($ContentLength -lt 0 -or $ContentLength -gt $MaxRosterBytes) {
                        throw "Request body is too large."
                    }
                }
            }

            if (
                $HeaderEnd -ge 0 -and
                $Memory.Length -ge ($HeaderEnd + 4 + $ContentLength)
            ) {
                break
            }
        }

        if ($HeaderEnd -lt 0) {
            throw "Incomplete HTTP request."
        }

        $AllBytes = $Memory.ToArray()
        if ($AllBytes.Length -lt ($HeaderEnd + 4 + $ContentLength)) {
            throw "Incomplete HTTP request body."
        }

        $HeaderText = [System.Text.Encoding]::ASCII.GetString(
            $AllBytes,
            0,
            $HeaderEnd
        )
        $HeaderLines = $HeaderText -split "`r`n"
        $RequestParts = $HeaderLines[0].Split(" ")
        if ($RequestParts.Length -lt 2) {
            throw "Invalid HTTP request line."
        }

        $Body = New-Object byte[] $ContentLength
        if ($ContentLength -gt 0) {
            [System.Array]::Copy(
                $AllBytes,
                $HeaderEnd + 4,
                $Body,
                0,
                $ContentLength
            )
        }

        return [PSCustomObject]@{
            Method = $RequestParts[0].ToUpperInvariant()
            Target = $RequestParts[1]
            Body = $Body
            Headers = $Headers
        }
    }
    finally {
        $Memory.Dispose()
    }
}

function Normalize-RosterJson {
    param([byte[]]$Content)

    $Text = $Utf8NoBom.GetString($Content)
    try {
        $Parsed = ConvertFrom-Json -InputObject $Text
    }
    catch {
        throw "Roster JSON is invalid."
    }

    if ($Text.Trim() -eq "[]") {
        return "[]"
    }

    $Items = @($Parsed)
    $UniqueCards = [System.Collections.Generic.HashSet[string]]::new(
        [System.StringComparer]::OrdinalIgnoreCase
    )
    $CleanRoster = [System.Collections.ArrayList]::new()

    foreach ($Item in $Items) {
        if ($null -eq $Item) {
            throw "Roster item is invalid."
        }

        $CardNumber = ([string]$Item.cardNumber).Normalize(
            [System.Text.NormalizationForm]::FormKC
        ) -replace "\s+", ""
        $CardNumber = $CardNumber.ToUpperInvariant()
        $Name = (([string]$Item.name).Normalize(
            [System.Text.NormalizationForm]::FormKC
        ).Trim()) -replace "\s+", " "
        $Unit = (([string]$Item.unit).Normalize(
            [System.Text.NormalizationForm]::FormKC
        ).Trim()) -replace "\s+", " "

        if (
            [string]::IsNullOrWhiteSpace($CardNumber) -or
            [string]::IsNullOrWhiteSpace($Name) -or
            [string]::IsNullOrWhiteSpace($Unit)
        ) {
            throw "Card number, name, and unit are required."
        }
        if (-not $UniqueCards.Add($CardNumber)) {
            throw "Duplicate card number: $CardNumber"
        }

        $PersonId = [string]$Item.id
        if ([string]::IsNullOrWhiteSpace($PersonId)) {
            $PersonId = [System.Guid]::NewGuid().ToString()
        }
        $UpdatedAt = [string]$Item.updatedAt
        if ([string]::IsNullOrWhiteSpace($UpdatedAt)) {
            $UpdatedAt = [DateTime]::UtcNow.ToString("o")
        }

        [void]$CleanRoster.Add([ordered]@{
            id = $PersonId
            cardNumber = $CardNumber
            name = $Name
            unit = $Unit
            updatedAt = $UpdatedAt
        })
    }

    return ConvertTo-Json -InputObject @($CleanRoster.ToArray()) -Compress -Depth 4
}

function Save-RosterJson {
    param([string]$Json)

    $TemporaryFile = "$RosterFile.$PID.tmp"
    try {
        [System.IO.File]::WriteAllText($TemporaryFile, "$Json`n", $Utf8NoBom)
        Move-Item -LiteralPath $TemporaryFile -Destination $RosterFile -Force
    }
    finally {
        if (Test-Path -LiteralPath $TemporaryFile) {
            Remove-Item -LiteralPath $TemporaryFile -Force
        }
    }
}

function Get-SessionId {
    param([byte[]]$Content)

    if ($Content.Length -le 0 -or $Content.Length -gt 128) {
        throw "Invalid browser session."
    }

    $SessionText = $Utf8NoBom.GetString($Content).Trim()
    $SessionGuid = [System.Guid]::Empty
    if (-not [System.Guid]::TryParse($SessionText, [ref]$SessionGuid)) {
        throw "Invalid browser session."
    }

    return $SessionGuid.ToString("D")
}

try {
    $ListenerStarted = $false
    for ($Attempt = 1; $Attempt -le 8; $Attempt++) {
        $Listener = [System.Net.Sockets.TcpListener]::new(
            [System.Net.IPAddress]::Loopback,
            $Port
        )
        try {
            $Listener.Start()
            $ListenerStarted = $true
            break
        }
        catch {
            try {
                $Listener.Stop()
            }
            catch {
                # 启动失败后的清理错误不影响后续健康检查。
            }

            if (Test-ExistingTool $ToolUrl) {
                Write-Host "Restaurant card filter is already running at $ToolUrl" -ForegroundColor Green
                if (-not $NoBrowser) {
                    Start-Process $ToolUrl
                }
                exit 0
            }

            if ($Attempt -lt 8) {
                Start-Sleep -Milliseconds 250
            }
        }
    }

    if (-not $ListenerStarted) {
        Write-Host "Port $Port is already in use by another program." -ForegroundColor Red
        exit 2
    }

    $ShouldStop = $false
    $BrowserSessions = @{}
    Write-Host "Restaurant card filter is running at $ToolUrl" -ForegroundColor Green
    Write-Host "Roster file: $RosterFile"
    Write-Host "The local service stays running after the browser is closed."
    Write-Host "Run the launcher again to reopen the existing service."
    if (-not $NoBrowser) {
        Start-Process $ToolUrl
    }

    while (-not $ShouldStop) {
        $Client = $null
        $Stream = $null

        try {
            # 常驻模式使用阻塞等待，空闲时不进行轮询，降低长期后台运行的资源占用。
            $Client = $Listener.AcceptTcpClient()
            $Stream = $Client.GetStream()

            $Now = [DateTime]::UtcNow
            foreach ($SessionId in @($BrowserSessions.Keys)) {
                if (($Now - $BrowserSessions[$SessionId]).TotalSeconds -ge $SessionStaleSeconds) {
                    $BrowserSessions.Remove($SessionId)
                }
            }

            $Request = Read-HttpRequest $Stream
            $RawPath = $Request.Target.Split("?")[0]
            $DecodedPath = [System.Uri]::UnescapeDataString($RawPath)

            if (
                $DecodedPath -eq $SessionOpenApiPath -or
                $DecodedPath -eq $SessionHeartbeatApiPath -or
                $DecodedPath -eq $SessionCloseApiPath
            ) {
                if ($Request.Method -ne "POST") {
                    $MethodNotAllowed = $Utf8NoBom.GetBytes("Method Not Allowed")
                    Write-HttpResponse $Stream 405 "Method Not Allowed" "text/plain; charset=utf-8" $MethodNotAllowed $true
                    continue
                }

                try {
                    $SessionId = Get-SessionId $Request.Body
                    if ($DecodedPath -eq $SessionCloseApiPath) {
                        $BrowserSessions.Remove($SessionId)
                    }
                    else {
                        $BrowserSessions[$SessionId] = [DateTime]::UtcNow
                    }

                    $SessionResponse = $Utf8NoBom.GetBytes('{"ok":true}')
                    Write-HttpResponse $Stream 200 "OK" "application/json; charset=utf-8" $SessionResponse $true
                }
                catch {
                    $BadSession = $Utf8NoBom.GetBytes($_.Exception.Message)
                    Write-HttpResponse $Stream 400 "Bad Request" "text/plain; charset=utf-8" $BadSession $true
                }
                continue
            }

            if ($DecodedPath -eq "/api/shutdown") {
                $HasShutdownHeader = (
                    $Request.Headers.ContainsKey("X-Tool-Action") -and
                    $Request.Headers["X-Tool-Action"] -eq "close"
                )
                if ($Request.Method -ne "POST" -or -not $HasShutdownHeader) {
                    $Forbidden = $Utf8NoBom.GetBytes("Forbidden")
                    Write-HttpResponse $Stream 403 "Forbidden" "text/plain; charset=utf-8" $Forbidden $true
                    continue
                }

                $ShutdownResponse = $Utf8NoBom.GetBytes('{"ok":true}')
                Write-HttpResponse $Stream 200 "OK" "application/json; charset=utf-8" $ShutdownResponse $true
                $ShouldStop = $true
                continue
            }

            if ($DecodedPath -eq $RosterApiPath) {
                if ($Request.Method -eq "GET" -or $Request.Method -eq "HEAD") {
                    $RosterContent = [System.IO.File]::ReadAllBytes($RosterFile)
                    Write-HttpResponse $Stream 200 "OK" "application/json; charset=utf-8" $RosterContent ($Request.Method -eq "GET")
                    continue
                }

                if ($Request.Method -eq "PUT") {
                    try {
                        $NormalizedJson = Normalize-RosterJson $Request.Body
                        Save-RosterJson $NormalizedJson
                        $Success = $Utf8NoBom.GetBytes('{"ok":true}')
                        Write-HttpResponse $Stream 200 "OK" "application/json; charset=utf-8" $Success $true
                    }
                    catch {
                        $BadRoster = $Utf8NoBom.GetBytes($_.Exception.Message)
                        Write-HttpResponse $Stream 400 "Bad Request" "text/plain; charset=utf-8" $BadRoster $true
                    }
                    continue
                }

                $MethodNotAllowed = $Utf8NoBom.GetBytes("Method Not Allowed")
                Write-HttpResponse $Stream 405 "Method Not Allowed" "text/plain; charset=utf-8" $MethodNotAllowed $true
                continue
            }

            if ($Request.Method -ne "GET" -and $Request.Method -ne "HEAD") {
                $MethodNotAllowed = $Utf8NoBom.GetBytes("Method Not Allowed")
                Write-HttpResponse $Stream 405 "Method Not Allowed" "text/plain; charset=utf-8" $MethodNotAllowed $true
                continue
            }

            if ($DecodedPath -eq "/") {
                $DecodedPath = "/index.html"
            }
            $RelativePath = $DecodedPath.TrimStart("/").Replace(
                "/",
                [string][System.IO.Path]::DirectorySeparatorChar
            )
            $CandidatePath = [System.IO.Path]::GetFullPath(
                (Join-Path $RootDirectory $RelativePath)
            )
            $RootPrefix = $RootDirectory.TrimEnd(
                [System.IO.Path]::DirectorySeparatorChar
            ) + [System.IO.Path]::DirectorySeparatorChar

            if (-not $CandidatePath.StartsWith(
                $RootPrefix,
                [System.StringComparison]::OrdinalIgnoreCase
            )) {
                $Forbidden = $Utf8NoBom.GetBytes("Forbidden")
                Write-HttpResponse $Stream 403 "Forbidden" "text/plain; charset=utf-8" $Forbidden ($Request.Method -eq "GET")
                continue
            }

            if (-not (Test-Path -LiteralPath $CandidatePath -PathType Leaf)) {
                $NotFound = $Utf8NoBom.GetBytes("Not Found")
                Write-HttpResponse $Stream 404 "Not Found" "text/plain; charset=utf-8" $NotFound ($Request.Method -eq "GET")
                continue
            }

            $Content = [System.IO.File]::ReadAllBytes($CandidatePath)
            $ContentType = Get-ContentType $CandidatePath
            Write-HttpResponse $Stream 200 "OK" $ContentType $Content ($Request.Method -eq "GET")
        }
        catch {
            $RequestFailure = $_
            if (-not (Test-IsClientDisconnectError $RequestFailure.Exception)) {
                if ($null -ne $Stream) {
                    try {
                        $BadRequest = $Utf8NoBom.GetBytes($RequestFailure.Exception.Message)
                        Write-HttpResponse $Stream 400 "Bad Request" "text/plain; charset=utf-8" $BadRequest $true
                    }
                    catch {
                        # 错误响应本身失败时只记录，不允许异常逃逸并终止服务。
                        Write-Host "Could not send error response: $($_.Exception.Message)" -ForegroundColor DarkYellow
                    }
                }
                Write-Host "Request failed: $($RequestFailure.Exception.Message)" -ForegroundColor Yellow
            }
        }
        finally {
            if ($null -ne $Stream) {
                $Stream.Dispose()
            }
            if ($null -ne $Client) {
                $Client.Dispose()
            }
        }
    }
}
finally {
    if ($null -ne $Listener) {
        try {
            $Listener.Stop()
        }
        catch {
            # 进程退出时监听器可能已释放，无需把清理异常变成启动错误。
        }
    }
}
