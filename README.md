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
- **Queue, fork, tag and back up.** Type ahead while a reply is running and the message queues, sending itself when Hermes finishes. The fork icon on any message branches a copy of the chat from that point on. Tag chats and filter by tag in the sidebar, export any chat as Markdown, a web page or a real PDF, and **Settings → General** exports every chat to one JSON backup — importing also understands ChatGPT and Claude exports. Sidebar search reaches inside every message, not just titles.
- Keeps your chats: search, rename, pin and delete.
- Works with Anthropic, OpenAI, Google Gemini, Groq, OpenRouter, DeepSeek, Mistral, xAI, Cerebras, Moonshot (Kimi), Ollama, and any server with an OpenAI-style API. The model list always comes from the provider.
- Has four modes, which change the instructions sent to the model: Standard, Anti-slop, Six angles and Crash-out. You can also write instructions of your own for every chat.
- Shows what a model thought before it answered, when the provider shares it. Collapse it, or turn it off entirely under **Settings → General**.
- **Works in a folder.** Pick one and the chat becomes a coding agent, in the manner of Claude Code: the model lists, globs, reads and searches the files, keeps a plan, proposes changes, and runs commands — builds, tests, git, installs — with their output streaming in as they run, so a long job never looks like a frozen chat. Nothing is written or run until you approve the exact change, and every file change can be put back with one click. Turn on **Auto-approve** under **Settings → General** and it stops asking altogether.
- **Plan mode.** Toggle **Plan** in the composer and Hermes only explores and proposes — it reads files and says what it would do, but won't write or run anything until you switch it off.
- **Attach files and images.** Paperclip, drag-and-drop or paste: text files ride along with the message, images go to vision-capable models. In a folder chat, type `@` and pick a file to attach it by name.
- **Slash commands.** Type `/` at the start of a message, Claude Code style: `/plan` toggles plan mode, `/compact` folds earlier turns into a summary, `/model` switches models, `/export` saves the chat as Markdown, `/diff` shows the folder's uncommitted changes, `/init` drafts an AGENTS.md, plus `/new`, `/folder`, `/tasks`, `/settings` and `/help`. Every skill in the folder's `.hermes/skills` joins the menu as a `/skill-name` command that attaches its instructions to your message.
- **Daemon agents and an orchestrator.** A daemon keeps working toward a goal in the background, round by round, until it reports done or you stop it — pair it with auto-approve for fully hands-off runs, and closing the window can hide Hermes to the tray (Settings → General → Run in the background) so daemon agents, scheduled tasks and phone access keep going. The `orchestrate` tool fans a broad goal out to parallel read-only workers — 3 at a time — and synthesizes their reports into one answer, with a single approval for the whole run.
- **Precise control over changes.** Every reply that touched files is a checkpoint: put back one file, or undo the whole reply at once. When a proposed edit has several hunks, untick the ones you decline and only the rest is applied — the rest of the file stays as it was. Everything the agent does (tool calls, approvals, undos, daemon events) is written to a downloadable audit log.
- **Reliability for long runs.** A fallback chain (Settings → General) hands a reply to your next model when the chosen one cannot even start — provider down, rate-limited, key missing — which keeps daemon agents alive through hiccups. Daemons can also carry a spend cap in USD, and the Usage dashboard shows estimated spend by model, day and chat from the token counts providers report. Scheduled tasks can fire on a folder changing or from a local webhook (POST /triggers/…), a morning brief gathers the last 24 hours of runs and daemon work into one chat, and a whole-profile backup (chats + settings, never API keys) moves between PCs.
- **Helpers and a browser.** In a folder chat the model can `delegate` a side question to a read-only helper that explores and reports back, `web_fetch` a page as text, and drive a real Hermes browser window — open, snapshot, click, type, screenshot — that you can watch and take over. Every action waits for your approval first, and plan mode refuses them all. To control another app on the PC, the model launches it with an approved command (for example `Start-Process` on Windows).
- **Talk to it, and let it watch.** The Voice toggle runs a hands-free loop — Hermes listens, answers out loud, and listens again. Watch attaches a fresh screenshot of your screen to each message you send, so you can ask about whatever is in front of you.
- **Search by meaning, read PDFs, hear audio.** In a folder chat, `semantic_search` finds code and docs by what they mean (embeddings, cached in `.hermes/`), `read_file` reads PDFs as text, `edit_image` changes a picture from a prompt, and `transcribe_audio` turns a recording into text — all through your connected provider, all approval-gated where they touch the outside world.
- **Tool servers, pictures and search.** Under **Settings → Tools** you can configure local MCP servers; their tools join folder chats, start lazily over stdio, are skipped quietly if broken, and wait for your approval like everything else. The model can also look at a window or your whole screen (`app_screenshot`, after you approve), generate images through your connected provider (`create_image`), and search the web (`web_search`) with your own Brave or Tavily key from **Settings → General**. Downloads from the Hermes browser land in the chat folder's `.hermes/downloads`, ready for the model to use.
- **Controls your apps directly.** No commands to write: `desktop_launch` opens an app, `desktop_snapshot` lists its window's numbered controls (buttons, fields, menus — read natively, not guessed from pixels), and the model clicks and types by those numbers, presses hotkeys like `ctrl+s`, scrolls, and — for viewports and canvases that expose no controls, like Blender's — clicks by sight from `app_screenshot` coordinates. Every action waits for your approval first, and plan mode refuses them all.
- **Scheduled tasks, properly.** Under **Settings → Tasks**, prompts that run themselves while Hermes is open: simple repeats or full cron schedules ("0 9 * * 1-5"), one-click templates for digests and nightly checks, and a recent-runs list to reopen what they did. Each run starts a fresh chat (in its folder, if it has one) and pings you when it lands.
- **Costs, roughly.** Replies show the tokens they used and, at listed prices for well-known models, about what they cost; override any model's price under **Settings → General**. A line at the top of long chats estimates the context being carried and the chat's spend so far. Replies can also be read aloud where the browser supports speech.
- **Long chats compact themselves.** When earlier turns pile up they fold into a summary Hermes keeps working from — the summary sits at the top of the chat to read. **Compact earlier turns** does it on demand, and each reply shows the tokens it used, when the provider shares them.
- **No folder needed up front.** Ask for something to be built and Hermes writes it as files in the reply, then asks where they belong. Pick a folder at that point and the files are saved there — and the chat works in that folder from then on.
- **It learns the folder.** Lessons worth keeping go to `.hermes/memory.md`, reusable steps become skills under `.hermes/skills/`, and `AGENTS.md`, `HERMES.md` or `CLAUDE.md` at the folder's root are read at the start of every chat — so the next conversation starts out knowing what this one figured out.
- Checks for updates when it starts and every four hours. You decide when to download and restart. Turn it off, or check by hand, under **Settings → Updates**.
- Opens on your phone over Wi-Fi.

Commands start in the folder you gave it and run as you, with your permissions — that's the point of approval, and of auto-approve being off by default. The file tools themselves can't leave the folder. A chat with no folder can still build and save files; it just picks the folder at save time instead of before.

## Your data

- Chats and settings are in `%APPDATA%\hermes-alternative\data`. There is no account and no telemetry.
- API keys are encrypted with Windows DPAPI through Electron's `safeStorage`. They stay in the main process and are never shown to the window or your phone.
- Messages go straight from your PC to the provider you picked. With Ollama they don't leave it.
- The Hermes browser window keeps its own cookies and storage inside Hermes' data folder, separate from your everyday browser. Pages it opens are reached from this PC, like any approved command.
- A chat with a folder can only read and write inside that folder. Paths that point outside it are refused, `.git` is off limits, and a phone never gets file or command access at all.
- Commands run on this PC as the signed-in user, starting in the folder. An approved (or auto-approved) command can do anything your account can — install packages included — which is why both are off until you say so.
- The update check asks `api.github.com` for the newest release.

## Use it on your phone

1. Put the phone on the same Wi-Fi as your PC.
2. Open **Settings → Phone** and turn it on. If Windows asks about the firewall, allow private networks.
3. Scan the code and tap **Pair this phone**.

A PIN pairs one phone, then changes. Phones can chat, but can't see keys or change settings. The connection is plain HTTP on your local network, so leave this off on public Wi-Fi.

If the page opens but pairing won't go through, the pairing screen now says which of the two problems it is: no answer from the PC at all (same Wi-Fi? firewall on private networks? Settings → Phone switched on?) or the PC answered and the PIN is stale — the PIN changes after every pairing, so read the one on screen. A PC with Wi-Fi, Ethernet and a VPN has several addresses; the code uses the most likely one and **Try &lt;address&gt;** puts another in the code if that guess is wrong.

The page is plain HTTP, and browsers only allow push notifications and dictation on HTTPS. So while the phone page is open, replies, approvals and everything else arrive over the connection instantly — but with the tab closed only the PC itself can notify you, and the microphone button isn't offered. Everything else works: chat, streaming replies, approvals, stopping a reply, forking, search, and tags.

Two things borrowed from Sesori's phone cockpit belong here too:

- **Answer prompts from your phone.** Turn on **Settings → Phone → Let paired phones approve changes** and a waiting "may I change this file?" or "run this command?" can be answered from the sofa, difference shown first. Off by default — and a phone still can't undo, reach files, or run anything on its own. On the PC itself, Hermes now pings you with a desktop notification the moment a step starts waiting, and when a reply lands.
- **A Wi-Fi API for scripts and other apps.** The token from pairing also authenticates a small REST API: `GET /api/v1/health`, `GET /api/v1/conversations`, `POST /api/v1/conversations` (or `POST /api/v1/conversations/:id/messages`) to send a message, `POST /api/v1/conversations/:id/stop`, and the approvals endpoint above. Send it as `Authorization: Bearer <token>`. Same reach as a paired phone, nothing more.
- **Push notifications.** Tap **Turn on notifications** in the phone view and the PC can ping the phone when a step is waiting or a reply lands, even with the Hermes tab closed — where the browser allows push subscriptions. Subscriptions live only in Hermes' data folder on the PC.
- **Dictate prompts.** Where the browser supports speech recognition (most Android phones), the composer gains a microphone button; the words land in the draft for a quick fix-up before sending.

## Drive it from the Sesori app

Sesori is a phone app for steering coding agents on your own PC, and it can steer this one. Point its bridge at Hermes once:

```bash
sesori-bridge --hermes-bin "%LOCALAPPDATA%\Programs\Hermes Alternative\Hermes Alternative.exe"
```

That is the installed copy's path; the portable `.exe` works too — point the flag at whichever one you run. Then pick **Hermes** as the agent in the app. The bridge starts Hermes in `hermes acp` mode — the Agent Client Protocol over stdin/stdout — and from then on a session on your phone is a real chat here: the folder you open becomes the chat's folder, replies stream as they are written, and every file change or command arrives as a card showing the difference before it runs, exactly like the approval prompt on the PC. Stopping a turn, replaying a session's history after a reconnect, and reading thinking all work. Nothing has to be switched on under Settings → Phone for this; the bridge makes the connection, not the Wi-Fi server.

Two things worth knowing:

- An ACP session has the same reach as the desktop window — tools, folders and commands — because that is the point of driving a real session. Every step that touches the PC still waits for a yes unless **Auto-approve** is on, and the yes can come from your phone.
- The window and a phone session can be open at once, and they keep separate views of the chat list until each reloads it. The model is the one chosen in Hermes (settings on a phone don't change it).

The bridge asks the binary two questions before it will use it, and both are answered without a window: `acp --version` prints the protocol version to assume, and `status` prints the provider, model and folder that would answer, which is the label the app shows. The version printed is the oldest Hermes Agent release whose ACP dialect this app speaks — `0.20.0` — because everything behind a later version gate in that bridge (attaching to a gateway, injecting its own MCP tools) is a code path this app doesn't have.

The same mode is what any other ACP client speaks, so `hermes acp` is not Sesori-specific.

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

`hermes acp` (or `--acp`) runs the app as an ACP agent on stdin/stdout, which is what an ACP client — Sesori's bridge included — launches to drive it. `hermes acp --version` prints the protocol version to assume and `hermes status` the provider and model that would answer, so a bridge can check the binary without opening a window.

`src/main` is the Electron main process, `src/renderer` the interface (desktop window, phone page and download page), and `src/shared/types.ts` the contract between them.

## Release a version

```bash
git tag v1.2.0
git push origin v1.2.0
```

The release workflow takes the version from the tag, runs the tests, builds both files and publishes them with `latest.yml`. Installed copies read that file to update themselves, so don't remove it from a release.

## License

[MIT](LICENSE)
