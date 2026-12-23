---
title: "Why we write jots"
created: 2026-11-29T00:50:00.000Z
updated: 2026-12-23T08:00:00.000Z
words: 134
---

Most changes start as a story: something's wrong, we have a hunch why, and there's an idea worth trying. A **jot** is a quiet technical writing space for that short story: a few paragraphs, a sketch, maybe the back-of-envelope maths behind a decision, like how long a cache entry should live:

$$
P(\text{hit}) = 1 - e^{-\lambda t}
$$

![jot-flow](./diagrams/jot-flow.svg)

Then we **review the story**, not a wall of spec or a diff. Teammates read it in a couple of minutes, poke holes and agree on the direction while it's still cheap to change. Once it holds up, `/jot-plan jot-workflow` turns it into an OpenSpec plan, and the agent builds from the story everyone already understands.

Open an agent terminal on the right and run `/jot-attach jot-workflow` to give the agent this jot, its diagrams and images as context.
