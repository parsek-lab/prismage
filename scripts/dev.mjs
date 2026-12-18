import { spawn } from 'node:child_process';

// Runs the API dev server and the Vite dev server together.
// The first process to exit brings the other one down.
const commands = [
  ['server', 'npm', ['run', 'dev', '-w', 'server']],
  ['web', 'npm', ['run', 'dev', '-w', 'web']],
];

const children = commands.map(([name, command, args]) => {
  const child = spawn(command, args, { stdio: 'inherit', shell: false });
  child.on('exit', (code) => {
    if (code !== 0) {
      console.error(`[dev] ${name} exited with code ${code ?? 'null'}`);
    }
    shutdown(code ?? 1);
  });
  return child;
});

let stopping = false;

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
