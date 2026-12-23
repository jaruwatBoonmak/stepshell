# Security

StepShell stores server passwords and opens SSH connections, so security reports are very welcome.

**Please do not open a public issue for a vulnerability.** Use **Security → Report a vulnerability** on this repository instead. Only the latest release gets fixes.

## How it protects your data

- Saved passwords and key passphrases are encrypted with Electron `safeStorage`, which uses Windows DPAPI. Anyone who can run programs as your Windows user can decrypt them.
- Private key files are never copied. Only their location is saved.
- Server keys are shown for approval on first connection. A changed key stops the connection until you accept it.
- The window runs sandboxed, and never receives saved passwords.
- Imported snippets lose "run on click" and control characters. The commands are shown before import.
- StepShell has no telemetry and no accounts. It connects only to the servers you add.
