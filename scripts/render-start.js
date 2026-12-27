const { spawn } = require('node:child_process');

const children = [
  spawn(process.execPath, ['src/api/server.js'], { stdio: 'inherit' }),
  spawn(process.execPath, ['src/workers/dispatch.js'], { stdio: 'inherit' }),
];
let stopping = false;
let exitCode = 0;
let timeout;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  timeout = setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    process.exit(exitCode);
  }, 10000);
  timeout.unref();
}

for (const child of children) {
  child.on('error', (error) => {
    console.error('Failed to start Render process:', error);
    stop(1);
  });
  child.on('exit', (code, signal) => {
    if (!stopping) {
      console.error(`Render process exited unexpectedly (code=${code}, signal=${signal})`);
      stop(code || 1);
    }
    if (stopping && children.every((entry) => entry.exitCode !== null)) {
      clearTimeout(timeout);
      process.exit(exitCode);
    }
  });
}

process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
