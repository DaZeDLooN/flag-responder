// Opens VS Code with Flag Responder loaded from this folder and the demo app as the workspace.
// Uses absolute paths so it works from any shell (PowerShell, cmd, bash).
const { spawn } = require('node:child_process');
const path = require('node:path');

const extensionPath = path.resolve(__dirname, '..');
const demoPath = path.resolve(extensionPath, '..', 'demo-app');

console.log(`Extension: ${extensionPath}\nWorkspace: ${demoPath}`);
const child = spawn('code', ['--new-window', `--extensionDevelopmentPath="${extensionPath}"`, `"${demoPath}"`], {
  stdio: 'inherit',
  shell: true,
});
child.on('exit', (code) => process.exit(code ?? 0));
