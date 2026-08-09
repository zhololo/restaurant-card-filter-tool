Option Explicit

Dim shell, fileSystem, toolDirectory, desktopDirectory
Dim startScriptName, startShortcutName, oldStopShortcutName
Dim startShortcut, oldStopShortcutPath, wscriptPath

Set shell = CreateObject("WScript.Shell")
Set fileSystem = CreateObject("Scripting.FileSystemObject")

toolDirectory = fileSystem.GetParentFolderName(WScript.ScriptFullName)
desktopDirectory = shell.SpecialFolders("Desktop")
wscriptPath = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\wscript.exe")

startScriptName = FromCodes(Array(&H542F, &H52A8, &H5DE5, &H5177)) & "_Windows.vbs"
startShortcutName = FromCodes(Array( _
    &H5317, &H533A, &H9910, &H5385, &H56FA, &H5B9A, &H540D, &H5355, &H7B5B, &H9009 _
))
oldStopShortcutName = FromCodes(Array( _
    &H5173, &H95ED, &H5317, &H533A, &H9910, &H5385, &H56FA, &H5B9A, &H540D, &H5355, &H7B5B, &H9009 _
))

Set startShortcut = shell.CreateShortcut( _
    desktopDirectory & "\" & startShortcutName & ".lnk" _
)
startShortcut.TargetPath = wscriptPath
startShortcut.Arguments = Quote(toolDirectory & "\" & startScriptName)
startShortcut.WorkingDirectory = toolDirectory
startShortcut.Description = "Start Restaurant Card Filter"
startShortcut.IconLocation = shell.ExpandEnvironmentStrings( _
    "%SystemRoot%\System32\imageres.dll,67" _
)
startShortcut.Save

oldStopShortcutPath = desktopDirectory & "\" & oldStopShortcutName & ".lnk"
If fileSystem.FileExists(oldStopShortcutPath) Then
    fileSystem.DeleteFile oldStopShortcutPath, True
End If

MsgBox "Desktop shortcut created.", vbInformation, "Restaurant Card Filter"

Function FromCodes(codes)
    Dim result, code
    result = ""
    For Each code In codes
        result = result & ChrW(code)
    Next
    FromCodes = result
End Function

Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function
