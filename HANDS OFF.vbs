' Celestin Hands Off: starts it with no window. The small Celestin icon beside the clock says it's on, and turns it off.
Option Explicit
Dim sh, fs, here, opt, code, n
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
here = fs.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = here
opt = " --open"
If WScript.Arguments.Count > 0 Then opt = ""
For n = 1 To 20
	On Error Resume Next
	code = sh.Run("node ""tools\connector.mjs""" & opt, 0, True)
	If Err.Number <> 0 Then
		On Error Goto 0
		MsgBox "Celestin needs Node.js to work on this computer. Get it free from nodejs.org, then open this again.", 48, "Celestin Hands Off"
		WScript.Quit
	End If
	On Error Goto 0
	' (turned off by you: it stays off. Anything else: it's started again)
	If code = 0 Then WScript.Quit
	opt = ""
	WScript.Sleep 3000
Next
