# Femi

A proof-of-concept chat app for **Femi**, an AI persona: a 20-year-old Nigerian guy with real tastes (Man City, attacking chess, soulful music, tech, faith). You chat with him in the browser and tune his personality as you go. Each correction you make is saved to a plain text file and used from the next message on. Replies come from Claude Sonnet 5.5 through the Anthropic API.

## Setup

1. Install **Node 18 or newer** (Node 26 works).
2. In this folder, run:
   ```
   npm install
   ```
3. Set up credentials. Pick one:
   - **Recommended:** run `ant auth login`. This opens your browser so you can sign in to a **Claude Console** account (console.anthropic.com). That account is separate from your claude.ai chat account, and usage is billed to your Console organization.
   - **Or** copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY=` to a key created in the Claude Console.
4. Start the app:
   ```
   npm start
   ```
5. Open http://localhost:3000.

## Tuning his personality

- **Fix** (on any reply from Femi): type what he *should* have said. The corrected exchange is saved to `examples.md`, and your version also replaces his reply in his memory.
- **Add note**: write a rule, e.g. "Don't mention chess unless I bring it up". It's added to `notes.md`.
- **`slang.md`**: edit this by hand to change which slang he uses or avoids.
- **`system-prompt.md`**: his core personality. Edit it directly whenever you like.

Every file is re-read on each message, so you never need to restart. Changes apply to his next reply.

**Examples work better than descriptions.** One corrected reply teaches him your preferred voice better than a paragraph explaining it. Use Fix often, and keep notes for clear-cut rules.

## Memory

All chats are one continuous conversation, saved in `data/history.json`. The last 80 messages are sent to him with each new message, so he remembers recent chats.

**Clear memory** deletes the history. Your examples and notes stay.

## Settings (optional)

Set these in `.env` or in your shell:

| Variable     | Default             | What it does         |
|--------------|---------------------|----------------------|
| `FEMI_MODEL` | `claude-sonnet-5-5` | Which Claude model   |
| `PORT`       | `3000`              | Port the app runs on |

## Files

| File                | What it is                                         |
|---------------------|----------------------------------------------------|
| `system-prompt.md`  | Who Femi is: personality, interests, rules         |
| `examples.md`       | Corrected replies saved by the Fix button          |
| `notes.md`          | Tuning rules saved by Add note                     |
| `slang.md`          | Slang list you edit by hand                        |
| `server.js`         | The small Node server that calls Claude            |
| `public/index.html` | The chat page                                      |
| `data/history.json` | His memory of your conversation (created on first chat) |
| `.env`              | Your API key and settings (not committed to git)   |

## Links and web search

Femi can open links you paste and search the web (Anthropic's hosted web fetch and web search tools). He's told to search only for recent or checkable things (scores, news, new releases), not casual chat. Each reply is capped at 3 searches and 3 page opens. Searches are billed per search on top of tokens, and an opened page's text counts as input tokens. Sites that block bots or need a login won't open. The page shows "Searching the web…" or "Opening the link…" while he's at it. To turn this off, empty the `WEB_TOOLS` list in `server.js`.
