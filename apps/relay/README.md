# Ghost relay

The Worker behind remote sessions: one Durable Object per computer holds its outbound host socket
and the sockets of paired browsers and Ghost for iPhone (`/app/`, with no Origin), forwards between
them, sends the computer's notifications for Ghost for iPhone to Apple and those for a browser to
its maker's push service, and serves MCP to linked bots. It stores only the hash of a computer's key, the hashes of its bot tokens and when its recent
notifications went out. How it fits together, who is trusted with what and how to test it are in
[docs/remote-sessions.md](../../docs/remote-sessions.md).

It is TypeScript where the other Workers are Rust: Durable Object WebSocket hibernation is native
there, and this Worker only forwards. Every decision about who may do what is made on the computer.

```powershell
corepack pnpm --filter @ghost/relay worker:test    # the relay in the Workers runtime
corepack pnpm --filter @ghost/relay worker:e2e     # relay, service, remote page and a bot
corepack pnpm --filter @ghost/relay exec wrangler deploy --env production
```

## Notifications

The computer seals what a notification says for the phone, then asks the relay to send it with a
`p` frame on its socket: the phone's address at Apple, the device it sealed for, and the sealed
blob. The relay sends it to Apple inside fixed outer words, "Ghost" and "Something changed on your
computer.", and never with a category. A computer's key is self-made, so no computer may put
words of its own on a phone; the phone adds its buttons only once it has opened the sealed words.

- Each `p` is answered with `P`: Apple's status and reason, and `drop` when the phone's address is
  no good any more. A frame the relay cannot send is answered `invalid` and never ends the socket.
- Each computer may send 60 notifications a minute and 600 an hour, 30 a minute to one phone or
  browser, to at most 32 of them an hour. Over that the answer is `limited`, and nothing is sent.
- One Durable Object, `Apns`, signs for the whole relay. It makes the ES256 token Apple wants,
  keeps it in its storage and uses it for 50 minutes. It makes one sooner only when Apple refuses
  the token as expired or invalid and the token is at least 20 minutes old: Apple throttles a
  sender that makes them more often.

Until Apple's push key is set, with its key id and team id, push to phones is off: no computer is
told the relay sends (`f`), and health says `push: false`. For each
environment the owner gives wrangler the key file from Apple, which keeps its line breaks:

```sh
corepack pnpm --filter @ghost/relay exec wrangler secret put APNS_KEY --env preview < AuthKey_<key id>.p8
```

then sets `APNS_KEY_ID` and `APNS_TEAM_ID` for that environment in `wrangler.toml` and deploys it.

### Browsers

A browser that turned notifications on has an address at its maker's push service and a key of its
own. The computer seals what a notification says for that key (RFC 8291) and asks for it with a `w`
frame: the address, the sealed body, how long and how urgently to try, and a topic that stands for
the chat. The relay (`src/webpush.ts`) signs for the push service (RFC 8292) and passes the bytes
on; neither can read them. It is answered with `P` and limited as a `p` is.

- It goes only to the push services in `src/push-services.json`, over HTTPS, and follows no
  redirect. The computer checks an address against the same list, and
  `tests/push-addresses.json` holds both to the same answers.
- 404 and 410 mean the address reaches nobody any more: the answer says `drop`.
- The signer is another object of `Apns`, named `vapid`. It keeps one token for each push service,
  good for twelve hours, and makes the next when an hour is left.

The key is the site's own, one for the whole relay. Until it is set, no computer is told of it
(`f{"web":...}`), no page offers notifications, and health says `web_push: false`. To make one and
give it to an environment without it ever being shown:

```sh
node -e 'const { privateKey } = require("node:crypto").generateKeyPairSync("ec", { namedCurve: "P-256" }); process.stdout.write(privateKey.export({ type: "pkcs8", format: "pem" }))' |
  corepack pnpm --filter @ghost/relay exec wrangler secret put VAPID_KEY --env preview
```

A browser takes notifications from the key it was given and no other. With another key in its
place, none arrives until each page is opened once more: it then gives its computer a new address by
itself. So a key is replaced only when it has to be.
