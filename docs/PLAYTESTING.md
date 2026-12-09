# Playtesting with real players

Watching 3–5 people who have never seen the game play its first 15 minutes will tell you more than any list. This guide is for running those sessions. Each one takes about 30 minutes.

## Before the session

- **Use a fresh save.** Open the game in a new browser profile or a private window, so the player starts as a brand-new player (guided tutorial, first shifts). If you use your own browser, back up your save first (Settings → Save → Export), then clear the site data.
- **Run the real build**, not the dev server: `npm run build`, then `npm run preview`. Or use the published page.
- **Check the setup**: sound on and at a comfortable volume, a mouse and keyboard (or the device they would really use), and the window full screen.
- **Optional:** record the screen and their voice (ask first). It makes it much easier to write notes afterwards.
- Have the notes template (below) open, and a clock you can glance at.

## What to tell them

Keep it short and the same for everyone:

> "This is a game I'm making. I'm testing the game, not you, so nothing you do is wrong. Please think out loud: say what you're looking at, what you expect, and what confuses you. I won't help, because I want to see where the game fails to explain itself. Play until you'd normally stop, or 15 minutes."

## During the session (about 15 minutes)

Sit beside or behind them, out of their eyeline. Stay quiet and write things down.

**What to watch for:**

- **Hesitations**: where they stop, hover, or read something twice. Note the time and what was on screen.
- **Misreads of the profile display**: do they understand the target line, where the stone is aiming, and when they are on target?
- **Ignored prompts**: cards, tips or radio messages they don't read or act on.
- **Wrong guesses**: keys they press that do nothing, or buttons they expect to exist.
- **Frustration**: sighs, "ugh", repeated failure on the same thing.
- **Delight**: smiles, "oh nice", leaning in. These matter just as much.
- **Where they quit** or start to drift (checking their phone, asking how long is left).

**What NOT to say:**

- No hints, no tips, no explaining how something works.
- Don't point at the screen.
- Don't defend or explain the design ("it's meant to be like that because...").
- Don't react to mistakes, good or bad.

If they go quiet, use only neutral prompts:

- "What are you thinking?"
- "What do you expect to happen?"
- "What are you looking for?"

If they are completely stuck for more than about 2 minutes, write it down as a **blocker**, then give the smallest possible nudge so the session can go on, and note that you helped.

## Questions afterwards (5 minutes)

Ask these in order, and write down their words, not your summary:

1. In one sentence, what is this game about?
2. What was the most confusing moment?
3. What was the most fun or satisfying moment?
4. Was there anything on screen you didn't understand or ignored?
5. How did you know whether you were grinding well or badly?
6. When did you feel like stopping, and why?
7. Would you play again tomorrow? What would make you come back?
8. Anything else you want to tell me?

## After all the sessions

- Read all the notes together. A problem seen by **2 or more players** is real. Fix those first.
- Sort by severity: **blocker** (couldn't go on) > **major** (lost time, got frustrated) > **minor** (small confusion).
- Don't add features to fix confusion if you can remove or reword something instead.
- Keep the notes. Run the same sessions again after your fixes, with new players.

## Notes template

Copy this for each player.

```markdown
## Player: ______   Date: ______   Device: ______
Plays games? (never / sometimes / a lot): ______
Session length: ___ min   Where they stopped: ______

| Time | What happened | What they said | Severity (blocker / major / minor / delight) |
|------|---------------|----------------|----------------------------------------------|
| 0:45 | Didn't notice the NEXT arrow, drove backwards | "Where am I meant to go?" | major |
|      |               |                |                                              |
|      |               |                |                                              |

### Answers to the questions
1. About:
2. Most confusing:
3. Most fun:
4. Didn't understand / ignored:
5. Knowing how well they ground:
6. Felt like stopping:
7. Play again?:
8. Anything else:

### My top 3 takeaways
1.
2.
3.
```
