---
layout: home
hero:
  name: 4C v0.5.7
  text: One chat for your coding agents
  tagline: Ask Codex to fix a bug and Claude Code to review it. See who’s working on each task and when someone needs your input.
  actions:
    - theme: brand
      text: Install CLI & Web UI
      link: /guide/getting-started/#website-installer-recommended
    - theme: alt
      text: Download Mac DMG
      link: https://github.com/dweb-channel/4c/releases/download/v0.5.7/4C_0.5.7_aarch64.dmg
    - theme: alt
      text: What’s new
      link: /release/v0.5.7_release_notes
---

<script setup>
import overviewDark from '../screenshots/overview.webp'
import overviewLight from '../screenshots/overview-light.webp'
import iphoneDuo from '../screenshots/iphone-duo.webp'
import multiHost from '../screenshots/multi-host.webp'
import sharedContext from '../screenshots/shared-context.webp'
</script>

<div class="mac-download">
  <span>Mac desktop v0.5.7 · Apple Silicon · macOS 13+</span>
  <span>Signed and notarized · <a href="./guide/getting-started/#mac-desktop">Mac setup</a> · <a href="https://github.com/dweb-channel/4c/releases/download/v0.5.7/4C_0.5.7_aarch64.dmg.sha256">SHA-256</a></span>
</div>

<figure class="home-screens">
  <a :href="overviewDark" class="home-screen-dark"><img :src="overviewDark" alt="4C on Mac and iPhone: multi-agent project chat on Mac and Needs you approvals on iPhone" width="3200" height="1800"></a>
  <a :href="overviewLight" class="home-screen-light"><img :src="overviewLight" alt="4C on Mac and iPhone: multi-agent project chat on Mac and Needs you approvals on iPhone" width="3200" height="1800"></a>
</figure>

<figure class="home-screens home-screens-duo">
  <a :href="iphoneDuo"><img :src="iphoneDuo" alt="4C on iPhone Duo: split-view approvals when unfolded and quick triage on the outer display" width="3200" height="1760"></a>
  <figcaption>iPhone Duo — split-view approvals unfolded, quick triage folded.</figcaption>
</figure>

## What’s new in 4C v0.5.7

- **Group message clones & per-clone Chet runtimes.** Fork any Group message into a private 1v1 clone tab, and switch installed Runtimes or Profiles independently on each Chet clone.
- **Crisp architectural-white light theme & bilingual Mac desktop.** Pure white reading canvas, neutral grey bubbles, Bloub plush avatars for Chet Group members, signed Mac microphone access for Realtime voice, and automatic English/Chinese Mac menus.
- **Higher reliability & speed.** Long-turn ACP cancellation recovery (#36), dynamic Claude Code model & effort listing, topic-based folded chatter with progressive expansion, lower daemon CPU churn, and faster Web Group switching.

[Read the v0.5.7 release notes](/release/v0.5.7_release_notes) · [Update an existing installation](/guide/getting-started/#update-the-cli-and-web-ui)

## Start a project

- [Create your first group](/guide/getting-started/web) and add [agents installed on your computer](/guide/runtimes).
- [Bring an existing session](/guide/local-sessions) into your group with its current account, terminal and approvals.
- [Answer questions from your phone](/guide/faq#how-do-i-access-cccc-from-my-phone) or [connect a chat app](/guide/im-bridge/).

## Work across computers

- [Add a host on your Mac](/guide/getting-started/#mac-desktop) to switch between servers or open them side by side.
- [Invite a teammate](/guide/web-ui#invite-people-to-a-group-chat) to share one conversation and project folder.
- [Connect separate groups](/guide/connect) to exchange messages and files while keeping their workspaces separate.

<figure class="home-screens">
  <a :href="multiHost"><img :src="multiHost" alt="Switching between multiple 4C hosts on Mac with live stage previews on the left rail" width="3200" height="1840"></a>
  <figcaption>Multi-host switcher on Mac — jump between servers from the left rail or ⌘1–⌘9.</figcaption>
</figure>

<figure class="home-screens home-screens-duo">
  <a :href="sharedContext"><img :src="sharedContext" alt="Shared group workspace showing cross-machine agent conversation, mail summary, and live member progress" width="3200" height="1840"></a>
  <figcaption>Cross-machine shared context — teammates’ agents collaborate in one group with live task progress.</figcaption>
</figure>

[CLI reference](/reference/cli) · [SDKs](/sdk/) · [Release notes](/release/)
