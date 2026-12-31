# Fuse Feud

An original bomb-arena party game for the browser. Up to six players, any mix of
people on one keyboard and computer bots, drop powder kegs on a tile grid to crack
crates, grab pickups and knock each other out. The last one standing takes the
round; the first to the chosen number of rounds wins the feud.

The whole game is one file, `index.html`, with no build step and no libraries.
Graphics are drawn on a canvas and the sounds are synthesised in the browser.

## Play

Open `index.html` in a browser.

## Install on a phone or tablet

The game is an installable web app, so it works on Android and iOS without an
app store. Open it over https (for example the GitHub Pages address of this
repository) and add it to the home screen:

- **Android (Chrome):** menu, then **Install app** or **Add to Home screen**.
- **iPhone and iPad (Safari):** the Share button, then **Add to Home Screen**.

It then opens full screen from its own icon and keeps a copy of itself, so it
also plays without a connection. Phones get an on-screen stick and a keg button;
held sideways, they sit over the empty sides of the arena. The files behind this
are `manifest.webmanifest`, `sw.js` and the icons.

These are not store apps. Packaging the game for Google Play or the App Store
needs Android Studio or Xcode and a developer account, and is not set up here.

## Play across devices

`server.js` lets several devices play in the same match. It needs
[Node.js](https://nodejs.org) 18 or newer and nothing else: there are no packages
to install.

```bash
node server.js
```

It prints two addresses: one for the computer it runs on and one for the other
devices on the same network (Wi-Fi or cable). Then:

1. Open the address in a browser on each device.
2. On one device choose **Play online**, then **Create a room**. It shows a
   four-letter code.
3. On the others choose **Play online**, type the code and **Join**.
4. Everyone picks a seat, a colour and an avatar. The device that made the room
   is the host: it sets empty seats to bots or off, picks the arena and the
   rounds, and starts the match.

Each device steers one player with its own keyboard, or with the on-screen stick
and keg button on a phone or tablet. Someone who leaves mid-match is replaced by
a bot from the next round.

The server runs the match itself by loading the game script out of `index.html`,
so online rules are always the same as local ones. `node server.js --selftest`
(or `npm test`) plays a few bot rounds without a browser to check that the two
still fit together after a change.

Settings, as environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Network interface; `127.0.0.1` keeps it to this computer |
| `ALLOWED_ORIGINS` | none | Extra page origins allowed to connect, comma-separated |

There are no accounts or passwords: anyone who can reach the address can open the
game and join a room whose code they know, so run it on a network you trust.

### Over the internet

To play with people who are not on your network, the server has to run somewhere
they can reach. The repository is set up for [Render](https://render.com)'s free
plan through `render.yaml`:

1. Sign in to Render and choose **New**, then **Blueprint** (or open
   `https://render.com/deploy?repo=https://github.com/mag8968/fuse-feud`).
2. Connect GitHub and let Render read this repository. For a private repository
   that means installing Render's GitHub app on it.
3. Apply the Blueprint. Render creates one free web service, starts
   `node server.js`, and shows its address, `https://<name>.onrender.com`.

Players open that address, where **Play online** is offered and the game can be
installed on phones as described above. Every push to `main` puts the new
version online.

What the free plan means in practice:

- The server sleeps after 15 minutes without traffic and takes about a minute to
  wake when someone opens the address. The game sends a small message every few
  minutes while someone sits in a room, so a waiting lobby stays awake.
- Rooms live in memory, so they are gone after a sleep, a restart or a deploy.
- A workspace gets 750 free hours a month, and Render may restart a free
  service at any time.

Any other host that runs Node or a container and allows WebSockets works too:
the start command is `node server.js`, the host sets `PORT`, and the `Dockerfile`
builds the server as it is.

A static host such as GitHub Pages serves the game for local play only, and the
**Play online** button does not appear there.

## Controls

Default keys, all changeable under **Controls** on the setup screen:

| Player | Move | Keg |
| --- | --- | --- |
| 1 | I J K L | Space |
| 2 | W A S D | Left Shift |
| 3 | Arrow keys | Enter |

Someone playing alone can use either of the first two sets. `P` pauses and `M`
mutes. On a touch screen a stick and a keg button appear under the arena.

## What is in it

- Four arenas plus a shuffle option, with conveyor belts and strongboxes.
- Pickups: extra keg, bigger blast, speed, kick, grab-and-throw glove, shield,
  and a jinx that is flung to another tile the first time a blast hits it.
- A thrown keg flies up to three tiles, over crates and players but never over
  stone. A kick works on any keg in the next tile that has room to slide.
- A player who is knocked out drops their pickups, which scatter across the board.
- A blast catches anyone whose body is in the fire, and the last one standing
  must outlive the kegs already lit to take the round.
- Bots with three skill levels, chosen per bot.
- Names, colours and avatar style (spider or classic critter) per player.
- A keg hail when the round clock runs out.

Settings are saved in the browser's local storage.
