// Windows notification without any dependency. Does nothing on other systems; the app's banner still shows the problem.
import { execFile } from 'node:child_process';

// The text arrives through environment variables, so nothing in a video title can run as PowerShell.
const SCRIPT = `
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$title = [Security.SecurityElement]::Escape($env:CM_TITLE)
$text = [Security.SecurityElement]::Escape($env:CM_TEXT)
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast duration='long'><visual><binding template='ToastGeneric'><text>$title</text><text>$text</text></binding></visual></toast>")
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show((New-Object Windows.UI.Notifications.ToastNotification $xml))
`;

export function notify(title: string, text: string): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT],
      { timeout: 20_000, windowsHide: true, env: { ...process.env, CM_TITLE: title, CM_TEXT: text.slice(0, 300) } },
      (err) => {
        if (err) console.error('[notify] Windows notification failed:', err.message.split('\n')[0]);
        resolve(!err);
      });
  });
}
