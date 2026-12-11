# Outside skills shipped with Redmoon Motion Studio

Reviewed 2026-12-10 before bundling: SKILL.md files read, scripts scanned for network calls and destructive commands.
They are technique libraries only. The Motion Design skill is the rulebook; where these disagree with it, Motion Design wins.

| Skills | Source | Licence | Review notes |
|---|---|---|---|
| motionmaxxing | github.com/Tejashmakwana/motionmaxxing | Apache-2.0 | Measured motion laws + render gates (look.py, lint.mjs). Its optional ElevenLabs voice step is paid: only with a key the user supplies. Its install.sh was removed. Some of its "never ship" items (colour floods between beats) conflict with Motion Design transitions: Motion Design wins. |
| animated-infographic, animation-principles, chart-animation, explainer-video, javascript-animation, lower-thirds, motion-art-direction, remotion-video, repo-launch-video, talking-head-b-roll | github.com/iart-ai/motion-skills (skills/ only; its local server package was left out) | MIT | talking-head-b-roll can call ElevenLabs speech-to-text only when ELEVENLABS_API_KEY is set; local whisper otherwise. |
| animated-chart, apple-launch-film, brand-intake, launch-video, loop-cover, milestone-reveal, model-showdown, motion-brief-writer, motion-effects, motion-prompt-writer, newsletter-promo, reel-export, reference-to-motion, title-sequence-3d, vox-explainer | github.com/charlie947/motion-graphics-skills | MIT | Instructions only, one helper script. |
| canvas-design, algorithmic-art, theme-factory, slack-gif-creator | github.com/anthropics/skills | see each LICENSE.txt | Vector art, generative art, themes, GIF export. |
