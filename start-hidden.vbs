' Run by the "Channel Manager" logon task. Starts start-hidden.cmd with no window at all (style 0):
' "powershell -WindowStyle Hidden" still opens a Windows Terminal window, and closing it stops the server.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
CreateObject("WScript.Shell").Run "cmd.exe /c """ & dir & "\start-hidden.cmd""", 0, True
