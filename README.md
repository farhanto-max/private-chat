# 🔒 Private Room

A small, invite-only chat site for you and your friends. Nobody can read or even open it without an account, and accounts need your invite code. Messages are stored on the server you run (not end-to-end encrypted).

## Features
- **Private & group chats** – DM anyone, create groups, plus a shared General room
- **Photos & videos** – upload from your device (JPEG/PNG/GIF/WebP, MP4/WebM/MOV)
- **Voice messages** – record and send audio
- **Voice & video calls** – 1:1 calls inside DMs (WebRTC)
- **Reactions & replies** – react with emoji, reply to a specific message
- **Edit** a message within 15 minutes · **Unsend** removes it for everyone
- **Pin chats** to the top (per person)
- **Read receipts** – can be switched off in Settings (works both ways)
- **Chat themes** – shared by everyone in the chat
- **Message effects** – confetti, hearts, fire, snow, balloons
- **Polls** – single or multiple choice
- **Custom reactions** – choose your own quick-reaction emoji

## Run it
Needs [Node.js](https://nodejs.org) 18+.

```bash
npm install
npm start
```

Open http://localhost:3000. The invite code friends need is printed in the terminal (and saved in `data/invite.txt`).

| Environment variable | Meaning |
|---|---|
| `PORT` | Port to listen on (default `3000`) |
| `CHAT_CODE` | Your own invite code instead of a random one |
| `CHAT_SECRET` | Secret for signing login cookies (otherwise generated in `data/`) |
| `MAX_USERS` | Max accounts (default `20`) |
| `DATA_DIR` | Where users, messages and uploads are stored (default `./data`) |

## Putting it online
GitHub itself can only host static pages, so the chat server has to run somewhere that can run Node:
- **Quick, for one evening:** `npm start`, then `cloudflared tunnel --url http://localhost:3000` gives friends a temporary https link.
- **Always on:** deploy this repo to Render, Railway or Fly.io. Set `CHAT_CODE`, and attach a persistent disk and point `DATA_DIR` at it, otherwise accounts/messages reset on every restart.

Use **https** when it's online: browsers only allow the microphone and camera on https (or localhost).

## Security notes
- Passwords are hashed (scrypt); login cookies are HttpOnly + SameSite=Strict and signed.
- Wrong-password / wrong-code attempts are rate-limited per IP.
- Every chat action is checked server-side: only members can read, react, vote or download media in a conversation.
- Uploads are limited to an allow-list of image/video/audio types (no SVG/HTML) and served sandboxed.
- Search engines are told not to index it (`robots.txt` + `X-Robots-Tag`).
- **Not end-to-end encrypted** – whoever runs the server can read messages. Keep `data/` private; it is git-ignored.
- Calls use a public STUN server; some strict networks may need a TURN server for calls to connect.
