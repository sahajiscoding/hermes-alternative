# Hermes Alternative

An AI chat app for Windows that uses your own API keys, or models running on your PC.

![A chat in Hermes](src/renderer/assets/app-dark.png)

## Install

Download the newest version from the [release page](https://github.com/sahajiscoding/hermes-alternative/releases/latest):

- `Hermes-Alternative-Setup-<version>.exe` installs the app and can update itself.
- `Hermes-Alternative-Portable-<version>.exe` runs without installing. It tells you about new versions, but you download them yourself.

The files aren't signed with a paid certificate, so Windows may warn you. Choose **More info**, then **Run anyway**.

Coming from 1.0.x? Those versions can't update themselves, so download this one by hand once and add your API keys again.

## What it does

- Streams replies, with formatted text, highlighted code and copy buttons. You can stop a reply, try again (with another model if you like) or edit an earlier message.
- Keeps your chats: search, rename, pin and delete.
- Works with Anthropic, OpenAI, Google Gemini, Groq, OpenRouter, DeepSeek, Mistral, xAI, Cerebras, Moonshot (Kimi), Ollama, and any server with an OpenAI-style API. The model list always comes from the provider.
- Has four modes, which change the instructions sent to the model: Standard, Anti-slop, Six angles and Crash-out. You can also write instructions of your own for every chat.
- Shows what a model thought before it answered, when the provider shares it. Collapse it, or turn it off entirely under **Settings → General**.
- **Works in a folder.** Pick one and the chat becomes a coding agent: the model can list, read and search the files in it, then propose changes. Nothing is written until you approve the exact change, and every change can be put back with one click.
- Checks for updates when it starts and every four hours. You decide when to download and restart. Turn it off, or check by hand, under **Settings → Updates**.
- Opens on your phone over Wi-Fi.

It never runs a command, and it can't reach outside the folder you give it. Chats without a folder only chat, exactly as before.

## Your data

- Chats and settings are in `%APPDATA%\hermes-alternative\data`. There is no account and no telemetry.
- API keys are encrypted with Windows DPAPI through Electron's `safeStorage`. They stay in the main process and are never shown to the window or your phone.
- Messages go straight from your PC to the provider you picked. With Ollama they don't leave it.
- A chat with a folder can only see inside that folder. Paths that point outside it are refused, `.git` is off limits, and a phone never gets file access at all.
- The update check asks `api.github.com` for the newest release.

## Use it on your phone

1. Put the phone on the same Wi-Fi as your PC.
2. Open **Settings → Phone** and turn it on. If Windows asks about the firewall, allow private networks.
3. Scan the code and tap **Pair this phone**.

A PIN pairs one phone, then changes. Phones can chat, but can't see keys or change settings. The connection is plain HTTP on your local network, so leave this off on public Wi-Fi.

## Build it yourself

Needs [Node.js](https://nodejs.org) 22.12 or newer.

```bash
npm install
npm run app:dev    # start the app with live reload
npm run dist:win   # build the installer into dist-pack/
```

| Command | What it does |
| --- | --- |
| `npm test` | Tests chat, updates, phone access and the preload script |
| `npm run test:electron` | Starts the real app and checks its window (after `npm run build`) |
| `npm run dist:portable` | Builds the portable `.exe` |
| `npm run build:web` | Builds the download page, which Vercel deploys |

`src/main` is the Electron main process, `src/renderer` the interface (desktop window, phone page and download page), and `src/shared/types.ts` the contract between them.

## Release a version

```bash
git tag v1.2.0
git push origin v1.2.0
```

The release workflow takes the version from the tag, runs the tests, builds both files and publishes them with `latest.yml`. Installed copies read that file to update themselves, so don't remove it from a release.

## License

[MIT](LICENSE)
