---
layout: home
hero:
  text: One chat for your coding agents
  tagline: Ask Codex to fix a bug and Claude Code to review the change. Follow their work from your Mac or phone.
  actions:
    - theme: brand
      text: Download Mac DMG
      link: https://github.com/dweb-channel/4c/releases/download/v0.5.0/4C_0.5.0_aarch64.dmg
    - theme: alt
      text: Install CLI & Web UI
      link: /guide/getting-started/#website-installer-recommended
---

<script setup>
import overview from '../screenshots/overview.webp'
</script>

<div class="mac-download">
  <span>4C v0.5.0 · Apple Silicon · macOS 13+</span>
  <span>Ad hoc signed, without Apple notarization · <a href="https://github.com/dweb-channel/4c/releases/download/v0.5.0/4C_0.5.0_aarch64.dmg.sha256">SHA-256</a></span>
  <a href="./guide/getting-started/#mac-desktop">Mac setup and verification</a>
</div>

<figure class="home-screens">
  <a :href="overview"><img :src="overview" alt="A 4C group coordinating a code review on desktop and a question awaiting a reply on mobile" width="3200" height="1952"></a>
</figure>

## Start a project

- [Create your first group](/guide/getting-started/web) and add [agents installed on your computer](/guide/runtimes).
- [Bring an existing session](/guide/local-sessions) into your group with its current account, terminal and approvals.
- [Answer questions from your phone](/guide/faq#how-do-i-access-cccc-from-my-phone) or [connect a chat app](/guide/im-bridge/).

## Work across computers

- [Add a host on your Mac](/guide/getting-started/#mac-desktop) to switch between servers or open them side by side.
- [Invite a teammate](/guide/web-ui#invite-people-to-a-group-chat) to share one conversation and project folder.
- [Connect separate groups](/guide/connect) to exchange messages and files while keeping their workspaces separate.

[CLI reference](/reference/cli) · [SDKs](/sdk/) · [Release notes](/release/)
