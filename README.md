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

The installed app has **Play online** like every other copy; see the next
section.

These are not store apps. Packaging the game for Google Play or the App Store
needs Android Studio or Xcode and a developer account, and is not set up here.

## Play online

Several devices can play in the same match, each steering one to three players:

1. On one device choose **Play online**, then **Create a room**. It shows a
   four-letter code.
2. On the others choose **Play online**, type the code and **Join**.
3. Everyone picks a seat, a colour and an avatar. The device that made the room
   is the host: it sets empty seats to bots or off, picks the arena and the
   rounds, and starts the match.

Each device uses its own keyboard, or the on-screen stick and keg button on a
phone or tablet. Someone who leaves mid-match is replaced by a bot from the next
round.

Up to three people can share one device, the host's or a guest's: after taking
a seat, choose **Add a player** on another open seat. Each of them gets one of
the three key sets, shown on their seat, and their own name, avatar and colour
under **Look of**. A phone has one stick and no keys, so it seats one player.

A new room starts with all six seats open. **Controls** on the online screen
changes the keys before the match; during a match the same button is in the
panel that **Leave** opens.

A game server runs the match. Which one a copy of the game talks to:

| Copy of the game | Plays on |
| --- | --- |
| The page a game server hands out at its own address | That server |
| Any other copy on the web: GitHub Pages, the app a phone installed from there | The public server, `PUBLIC_SERVER` in `index.html` |
| `index.html` opened from disk, or the game inside a Claude page | Nowhere: such a page cannot reach another site, so the panel gives the web address to open instead |

Devices on different copies meet in the same room as long as they talk to the
same server. The public server runs on a free plan and sleeps when nobody uses
it; the panel then says it is waking the server, which can take a minute.

## Run a game server

`server.js` is the game server. It needs [Node.js](https://nodejs.org) 18 or
newer and nothing else: there are no packages to install.

```bash
node server.js
```

It prints two addresses: one for the computer it runs on and one for the other
devices on the same network (Wi-Fi or cable). Open the address in a browser on
each device and play online as described above; the match then runs on your own
computer and needs no internet.

An app installed from an https address cannot use a server on the home network,
because browsers do not let a secure page talk to a plain `http` address. Open
the server's address in the phone's browser instead.

The server runs the match itself by loading the game script out of `index.html`,
so online rules are always the same as local ones. `node server.js --selftest`
(or `npm test`) plays a few bot rounds without a browser to check that the two
still fit together after a change.

Settings, as environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Network interface; `127.0.0.1` keeps it to this computer |
| `ALLOWED_ORIGINS` | none | More sites whose copy of the game may play here, comma-separated, for example `https://example.org` |

There are no accounts or passwords: anyone who can reach the address can open the
game and join a room whose code they know, so run it on a network you trust. The
server takes players only from its own page and from the sites it lists: the
copy on GitHub Pages (`PAGE_ORIGINS` in `server.js`) and those in
`ALLOWED_ORIGINS`. Pages on other sites are turned away.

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

Players can open that address, and the game can be installed on phones from
there as described above.

Every push to `main` puts the new version online. GitHub Pages rebuilds by
itself. For the server, the workflow `.github/workflows/deploy-server.yml` asks
Render to deploy and then waits until the server reports the pushed commit
(`build` in `/server-info`), so a green check on the commit means the server
runs it. Render's own automatic deploy was not reliable for this service. The
workflow needs one repository secret, `RENDER_DEPLOY_HOOK`: the address shown
in Render under the service's **Settings**, **Deploy Hook**. Treat that address
like a password; anyone who has it can trigger a deploy.

Two addresses tie the copies together. If the server moves, change
`PUBLIC_SERVER` in `index.html`, which is where the other copies look for it. If
the game's page moves to another site, add that site to `PAGE_ORIGINS` in
`server.js`, or the server turns its players away.

What the free plan means in practice:

- The server sleeps after 15 minutes without traffic and takes up to a minute to
  wake. Opening **Play online** wakes it, and the game keeps trying for a minute
  and a half before it gives up. It also sends a small message every few minutes
  while someone sits in a room, so a waiting lobby stays awake.
- Rooms live in memory, so they are gone after a sleep, a restart or a deploy.
- A workspace gets 750 free hours a month, and Render may restart a free
  service at any time.

Any other host that runs Node or a container and allows WebSockets works too:
the start command is `node server.js`, the host sets `PORT`, and the `Dockerfile`
builds the server as it is.

## Controls

Default keys, all changeable under **Controls** on the setup screen:

| Player | Move | Keg |
| --- | --- | --- |
| 1 | I J K L | Space |
| 2 | W A S D | Left Shift |
| 3 | Arrow keys | Enter |

Someone playing alone can use either of the first two sets. `P` pauses and `M`
mutes. On a touch screen a stick and a keg button appear under the arena.
Online play uses the same keys. The ready-made layouts to pick from include
Arrows + Space.

## What is in it

- Four arenas plus a shuffle option, with conveyor belts and strongboxes.
- Pickups: extra keg, bigger blast, speed, kick, grab-and-throw glove, shield,
  and a jinx that is flung to another tile the first time a blast hits it.
- A jinx is catching: a jinxed player who touches another passes it on, and the
  two shake it off at the same moment.
- A thrown keg flies up to three tiles, over crates and players but never over
  stone. A kick works on any keg in the next tile that has room to slide.
- A player who is knocked out drops their pickups, which scatter across the board.
- A blast catches anyone whose body is in the fire, and the last one standing
  must outlive the kegs already lit to take the round.
- Bots with three skill levels, chosen per bot.
- Names, colours and avatar style (spider or classic critter) per player.
- A keg hail when the round clock runs out.

Settings are saved in the browser's local storage.
