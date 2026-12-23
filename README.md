# Voice Companion

**Talk to your coding agents in [T3 Code](https://github.com/pingdotgg/t3code).**

An attempt to bring a voice companion to T3 Code, inspired by the ones in the
[Claude app](https://claude.com/changelog/voice-conversations-in-claude-code) and
[Google Antigravity](https://antigravity.google/blog/antigravity-voice-mode). It combines features from
both and adds its own.

> **This is an unofficial custom frontend for T3 Code.** It is an independent project based on the
> [T3 Code source code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by, or
> maintained by T3 Tools, Inc.
>
> It only replaces the interface of the T3 Code desktop app you already have. Your app, chats, projects
> and provider accounts stay the same, and you can switch back at any time. If something breaks while you
> use it, please report it here, not to the T3 Code team.

## Features

**Chats**

- List your chats: recent, today, running, unread, or waiting for you. List your projects too.
- Switch to another chat or project by name, or open a chat on screen without moving the call.
- Start a new chat in any project with a first message.
- Send messages to a chat, also while its agent is working, or stop the agent.
- Read a chat you are not in: its status, last answer and recent messages.
- Work in side chats, or start one for a quick lookup without disturbing the main chat.

**Files, diffs and browser**

- Open a file in the right panel, at the line you are talking about.
- Read part of a file and discuss it.
- Show the diff of the last turn, your unstaged changes, or the whole branch.
- Open a web page, pull request or local preview.

**Context**

- It sees which chat, file, diff or page is on your screen, so "this file" just works.
- It knows the project, branch, model, status and recent messages of the chat it works in.
- It tells you when an agent finishes or needs your approval. It never approves for you.

**The call**

- Tie the call to one chat, or use **All chats** to oversee everything: "What is waiting for me?"
- The call stays with its chat when you open another one. **Go back** returns to it, **Move here** brings
  voice along.
- Say "stop listening" and it turns your microphone off. Press the microphone button to turn it on again.
  The call stays open meanwhile, so it can still tell you when an agent finishes.
- Interrupt, live captions, and a transcript after the call.
- Reconnects by itself after a short network drop.

## Shortcuts

| | |
| --- | --- |
| `Cmd/Ctrl+Shift+U`, or click the waveform button | Start or end a call in this chat |
| `Cmd/Ctrl+Alt+Shift+U`, or Option/Alt-click the button | Talk about all chats |
| Right-click the button | Settings |

## Install

You need the T3 Code desktop app and a [Soniox](https://soniox.com) API key (about $2.40 per hour of call,
also while the microphone is off).

1. Download [`voice-companion.zip`](https://github.com/erkamkavak/voice-companion/releases/latest/download/voice-companion.zip)
   and unzip it. For a nightly T3 Code, use the matching [release](https://github.com/erkamkavak/voice-companion/releases).
2. In T3 Code, choose **View → Use Custom Frontend…** and pick the unzipped folder.
3. Right-click the waveform button in the message box and paste your API key.

To go back, choose **View → Restore Bundled Frontend**. New T3 Code versions get a new download
automatically, unless a T3 change breaks the build; then an issue is opened here.

**Before you install:** a custom frontend can read your chats and run commands, like the app itself. Your
microphone audio (not while it is off), chat titles, recent messages and files it reads go to Soniox. Your
API key is stored unencrypted on your computer.

## Why Soniox Omnio?

We found it the best fit because its context is easier to manage. When you open another chat, Omnio's
[state](https://docs.soniox.com/omnio/state) replaces the old value. With
[GPT-Live 1.2](https://developers.openai.com/api/docs/guides/live-conversations) and
[Gemini Live](https://ai.google.dev/gemini-api/docs/live-api/session-management), such updates are normally
added on top of the old ones. This is our impression and a reading of the docs, not a benchmark.

## Build

`scripts/build.sh` builds for the newest T3 Code, `scripts/build.sh v0.1.17` for a specific version. It needs
git, pnpm and Node. The voice code is in `voice/`.

## License

[MIT](./LICENSE), for this project and the T3 Code source it builds on. T3 Code, T3 and their logos are
trademarks of T3 Tools, Inc.; see their
[branding policy](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md).
