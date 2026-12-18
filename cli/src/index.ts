import { spawn } from 'node:child_process';
import { terminalIO } from './context';
import { run } from './run';

async function openBrowser(url: string): Promise<void> {
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command!, args as string[], { stdio: 'ignore', windowsHide: true });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('Browser unavailable'))));
  });
}
async function installPackage(tarball: string): Promise<number> {
  // npm is a .cmd shim on Windows, which Node runs only through a shell; run() allows only origin characters in the URL.
  const windows = process.platform === 'win32';
  return new Promise((resolve, reject) => {
    // npm output goes to stderr so stdout stays clean for --json.
    const child = spawn(windows ? 'npm.cmd' : 'npm', ['install', '-g', tarball], {
      stdio: [0, 2, 2],
      shell: windows,
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}
process.exitCode = await run(process.argv.slice(2), {
  ...terminalIO,
  openBrowser,
  installPackage,
});
