# StepShell

An SSH client for Windows with **step-by-step runbooks**: turn the commands you know into explained steps that anyone on your team can follow, right beside the terminal.

[ภาษาไทย](README.th.md)

![Following a four-step deployment: each step runs in the terminal and is ticked off](docs/task.gif)

> **Beta.** StepShell is new and has mostly been tested against a simulated SSH server. Please [report](../../issues) anything odd you see on a real one.

## Features

- **Terminals:** tabs, split panes, and Enter to reconnect
- **Runbooks ("Tasks"):** each step has a title, notes and a command to run, type or copy. Tick steps off as you go
- **Sharing:** export runbooks and snippets as a web page, Markdown, or a file others can import
- **Files:** browse, upload, download, rename and delete over SFTP, or drop files straight onto a terminal
- **Sign-in:** password, private key (OpenSSH, or PuTTY `.ppk` version 2), Windows SSH agent, and two-factor prompts
- **Local only:** no account, no cloud, no telemetry. Passwords are encrypted by Windows
- **Languages:** English and Thai

Files and a runbook can stay open beside the terminal:

![A terminal with server files and a runbook open beside it](docs/main.png)

An exported runbook opens in any browser:

<img src="docs/guide.png" alt="An exported runbook in a browser" width="600">

## Install

Download `StepShell-Setup-….exe` from [Releases](../../releases). The installer is not code-signed yet, so Windows SmartScreen may warn you. Each release lists SHA-256 checksums.

Not supported yet: port forwarding, jump hosts, sync between computers, automatic updates, macOS and Linux.

## Shortcuts

| Keys | Action |
|---|---|
| Ctrl+Shift+T | Choose a host |
| Ctrl+Shift+D / E | Split right / down |
| Ctrl+Shift+F / G | File panel / task panel |
| Ctrl+Tab | Next tab |
| Ctrl+Shift+W | Close pane |
| Ctrl+Shift+V or right-click | Paste (right-click copies when text is selected) |

## Develop

Needs Node.js 26 or later.

```
npm install
npm start          # run the app
npm test           # connection, storage and language tests
npm run test:e2e   # drive the real app against a simulated SSH server
npm run dist       # build the installer into release/
```

- `src/main/`: SSH, SFTP and storage
- `src/preload.js`: everything the window is allowed to ask for
- `src/renderer/`: the interface
- `src/locales/`: translations. To add one, copy `en.json`, translate it, and list it in `src/i18n.js`. `npm test` reports anything missing

To release: update `version` in `package.json`, commit, then push a tag such as `v0.7.0`. GitHub Actions builds a draft release for you to check and publish.

## Security and licence

See [SECURITY.md](SECURITY.md) for how data is protected and how to report a problem. Released under the [MIT licence](LICENSE).
