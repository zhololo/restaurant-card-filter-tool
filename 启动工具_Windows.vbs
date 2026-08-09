Option Explicit

Dim shell, fileSystem, toolDirectory, serverScript, toolUrl, command, index
Set shell = CreateObject("WScript.Shell")
Set fileSystem = CreateObject("Scripting.FileSystemObject")

toolDirectory = fileSystem.GetParentFolderName(WScript.ScriptFullName)
serverScript = toolDirectory & "\scripts\serve-windows.ps1"
toolUrl = "http://127.0.0.1:43127/"

If IsToolRunning(toolUrl) Then
    shell.Run toolUrl, 1, False
    WScript.Quit 0
End If

command = "powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass " & _
    "-WindowStyle Hidden -File " & Quote(serverScript) & " -NoBrowser"
shell.Run command, 0, False

For index = 1 To 40
    WScript.Sleep 250
    If IsToolRunning(toolUrl) Then
        shell.Run toolUrl, 1, False
        WScript.Quit 0
    End If
Next

MsgBox "The tool could not start. Run the diagnostic BAT file for details.", _
    vbExclamation, "Restaurant Card Filter"
WScript.Quit 1

Function IsToolRunning(baseUrl)
    Dim request
    On Error Resume Next
    Set request = CreateObject("WinHttp.WinHttpRequest.5.1")
    request.SetTimeouts 500, 500, 500, 500
    request.Open "GET", baseUrl & "api/roster", False
    request.Send
    If Err.Number <> 0 Then
        IsToolRunning = False
    Else
        IsToolRunning = (request.Status = 200)
    End If
    Set request = Nothing
    Err.Clear
    On Error GoTo 0
End Function

Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function
