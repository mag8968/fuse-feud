# Fuse Feud

An original bomb-arena party game for the browser. Up to six players, any mix of
people on one keyboard and computer bots, drop powder kegs on a tile grid to crack
crates, grab pickups and knock each other out. The last one standing takes the
round; the first to the chosen number of rounds wins the feud.

The whole game is one file, `index.html`, with no build step and no libraries.
Graphics are drawn on a canvas and the sounds are synthesised in the browser.

## Play

Open `index.html` in a browser.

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
- Bots with three skill levels, chosen per bot.
- Names, colours and avatar style (spider or classic critter) per player.
- A keg hail when the round clock runs out.

Settings are saved in the browser's local storage.
