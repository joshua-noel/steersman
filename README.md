# steersman

A control room for coding agents inside Rex. A pane shows Claude and Codex usage and every open omp and Codex chat: who needs you, one-line goal, plan progress and running subagents. A board shows each project's larger goals. Chats leave notices, such as "ready to test" with a link, that stay until you clear them. Chats can ask each other questions, and start new agents in their own git worktrees. **Ctrl+Shift+H** opens it to the right of the current pane, or closes it. Any key works; avoid ones other apps grab system-wide (AMD Radeon Software takes Ctrl+Shift+O, E, G, S and others by default).

| File | What it is |
|---|---|
| `pane.ts` | The pane. Node 24 or newer runs it directly (`node pane.ts --anchor <block>`). |
| `extension.ts` | omp extension. Records each main chat for the pane, delivers messages to it, and adds the tools `set_goal`, `notify_user`, `list_agents`, `ask_agent`, `answer_agent`, `start_agent`, `review_changes` and `watch_pull_request` (hidden from subagents) and the `/project` command. |
| `codex.ts` | A Codex chat in a Rex pane that other agents can talk to. Runs the official `codex` command, one turn at a time, restricted to its folder whatever `~/.codex/config.toml` says. |
| `steersman.ts` | Command: `agents`, `ask` and `notify` (used by Codex), `next`, `stop`, `resume`. |
| `bus.ts` | Shared core: agent records, the rules, messages and their log. |
| `start.ts`, `rex.ts` | Opening agents and reviews in new tabs; talking to Rex. |
| `changes.ts` | What a chat has changed in its folder. |
| `board.ts` | A project's larger goals in its `docs/board.md`: reading them and moving one. |
| `notices.ts` | What chats want you to see: leaving, listing and clearing notices. |
| `alert.ts` | The Mac notification for each notice. |
| `pulls.ts` | Pull requests: their state, the next step, and watching. |
| `view.ts` | Draws the pane; `pane.ts` feeds it and handles keys. |

Data is in `~/.omp/agent/overview/` (`STEERSMAN_DIR` moves it): one record per chat, messages under `mail/`, notices under `notices/`.

## Install

1. omp: add the extension to `~/.omp/agent/config.yml`, then restart open chats (new chats pick it up by themselves):

   ```yaml
   extensions:
     - /path/to/steersman/extension.ts
   ```

2. Rex: add to `init.lua` (Windows: `%AppData%\rex\init.lua`; Mac: `~/.config/rex/init.lua`), fix the path, then `rex config reload`:

   ```lua
   local overview_pane = "/path/to/steersman/pane.ts"
   rex.action{
     name = "overview_toggle",
     title = "Toggle Overview Pane",
     category = "Overview",
     run = function(ctx)
       local list = rex.session.list_blocks{ session_id = ctx.session_id }
       local window
       for _, b in ipairs(list and list.blocks or {}) do
         if b.block_id == ctx.block_id then window = b.window_id end
       end
       for _, b in ipairs(list and list.blocks or {}) do
         if b.label == "overview" and b.window_id == window then
           rex.call("block.close", { session_id = ctx.session_id, block_id = b.block_id })
           return
         end
       end
       rex.session.new_split{
         anchor_id = ctx.block_id, direction = "horizontal", side = "after", ratio = 0.62, focus = false,
         layout = rex.layout.block{
           flavor = "com.superlogical.terminal.shell", label = "overview",
           options = { shell = "none", command = { "node", overview_pane, "--anchor", ctx.block_id } },
         },
       }
     end,
   }
   rex.bind("ctrl+shift+h", "overview_toggle")
   ```

3. Codex, only if you want OpenAI agents: install the `codex` command and run `codex login`.

4. Mac notifications for notices, optional: `brew install terminal-notifier`. Allow it when macOS asks at the first notice, then choose the alert style that stays on screen in System Settings > Notifications > terminal-notifier. macOS leaves that choice to you; otherwise a notification fades after a few seconds into Notification Center.

`node`, `rex` and `omp` must be on `PATH` (the pane also checks the usual Windows and Mac install folders).

## Use

| Key | What it does |
|---|---|
| ↑↓ ←→ / jk hl | Choose a chat, or scroll |
| Enter | Go to the chat |
| Space | Details of the chat, and back |
| n | Go to the chat that has needed you longest; again for the next one |
| r | Review the chat's changes yourself |
| v | Have an agent of the other provider review them |
| p | Pull request: open, push, merge or clean up, whichever comes next |
| w | Watch the pull request, or stop watching |
| o | Open the pull request in the browser |
| i | Notices the chats left for you, and back |
| b | Board of the project's larger goals, and back |
| m | Messages between agents |
| s | Stop messages between agents, or allow them again |
| Tab | Only the chat beside the pane, or all chats; remembered |
| ? | All keys |
| Esc, q | Back, close the pane |

The mouse works too: click a chat, a key at the bottom, or an answer. Cards sort needs-you first (longest waiting on top), then failed, working, done, idle. Two columns when the pane is 119 columns or wider. In the details, ← goes back too.

**Usage.** Claude's and Codex's limits, as omp reads them. The colour of a name says whose limit it is: Claude, a Claude model with its own limit such as Fable, or Codex. Codex shows once you have signed in to ChatGPT in omp (`/login`).

**Steps and agents.** A working chat's card shows its todo list around the current step, and its subagents: running, finished or failed. Codex chats show the plan Codex makes. A chat that makes no list has none to show; omp chats are asked to keep one for work of three or more steps. The list of subagents starts afresh when you write to the chat.

**Which folder.** Changes, reviews and pull requests are about the checkout a chat is working in, not where it was started. That is the folder you named with `/project`, else the one the chat named with `set_goal` or edits files in (it takes three edits in a row to move to another). Edits made through shell commands or scripts are not noticed; name the folder then. This is never used for permissions between projects.

## Notices

Tell a chat "let me know when this is ready, with a link to test it". It then leaves a notice at the top of the pane, which stays there, also after the chat or the pane closes, until you clear it. In the details of a chat, or with Tab on only the chat beside the pane, you see only the notices of that chat's project. On a short pane they are one line.

**i**, or a click on a notice, shows them all, by project:

| Key | What it does |
|---|---|
| ↑↓ / jk | Choose a notice |
| Enter | Open its link in the browser; so does a click on the chosen notice |
| g | Go to the chat that left it |
| x | Clear it |
| i, Esc | Back to the chats |

On a Mac with `terminal-notifier` each notice is also a notification, so you see it while the pane is closed. Clicking it opens the link, or goes to the chat that left it when there is none; the notice stays in the pane. Clearing the notice in the pane removes the notification too. `STEERSMAN_ALERTS=off` turns these off.

A chat can update its own notice, for example when a link has stopped working, but only you clear one. It can have 10 open at once. Links are web addresses only; one to `localhost` works for as long as the chat's server runs.

## The board

**b** shows the larger goals of the chosen chat's project as columns of cards. They are in a plain file in the project, `docs/board.md`:

```markdown
## Later

- Sellers manage their own stock

## Doing

- Checkout nobody abandons
  - Done when 9 of 10 carts are paid for

## Done
```

Each `##` heading is a column, each list item a goal, and the indented lines below it are its notes. Name the columns as you like. To start one, ask a chat in the project to draft it from your plans.

| Key | What it does |
|---|---|
| ↑↓ ←→ / jk hl | Choose a goal; it opens to show all its notes |
| Shift+arrows / JK HL | Move the goal to another column, or up and down |
| Enter | Go to the chat that works on it |
| Tab | The next project that has a board |
| b, Esc | Back to the chats |

- **Chats on a goal.** An omp chat says which goal it works toward, and moves it, with `set_goal`. The card then shows the chat with its state and steps. Agents it starts, Codex too, count for the same goal. A Codex agent moves a goal by editing the file, but only when it works in the project's main folder; in a worktree it reports a finished goal in its answer instead.
- **Moving changes the file** in the project's main folder and nothing else; it is committed when you or a chat next commits there. Do not edit a worktree's copy: once that is merged, git refuses to pull it over a move you made in the main folder.
- A project appears here once a chat has worked in it, also after that chat has closed.
- If two goals have the same title, only the first can be moved. If you rename a goal, a chat that works on it no longer shows on its card until it names the goal again.

## Agents working together

Ask any omp chat in plain words: "ask the easel chat whether...", "start a Codex agent to review this". To open a Codex chat yourself, run `node /path/to/steersman/codex.ts` in the project folder.

- **Same project:** agents message each other freely. A project is a git repository, with its worktrees.
- **Another project:** the chat asks you the first time. A yes is remembered for that pair of projects, in that direction (`mail/approved.json`).
- **A chat outside any repository** counts as its own project, so it always asks. Tell it where it works with `/project <folder>`.
- **Limits** (`LIMITS` in `bus.ts`): 20 messages an hour to the same agent, 4 unanswered at once, 4 started agents open, 30 minutes for one answer. A started agent cannot start more.
- **Stop** refuses the message each agent is working on, and holds the others until you allow them again. A Codex turn for another agent ends. A working omp chat is never cut off, because what runs there could be yours: its agent is told to drop that message where omp allows it, and its answer is not sent either way. To end the work at once, press Esc in that chat or close its tab.
- A chat that is busy answers when it is free. The sender waits up to 10 minutes, then carries on and gets the answer later.
- **Private by default:** another agent only gets what an omp chat passes to `answer_agent`, or the final text of a Codex turn. The rest of the conversation stays in the chat. Every agent can see the other chats' names, projects and goals.
- Every message names its sender and tells the receiver it is not from you and cannot approve anything.

These rules guide well-behaved agents; they are not a security wall. An omp chat with full access could still reach another pane through `rex send`. Codex is restricted by its own sandbox.

## Reviewing changes

A chat in a git repository shows what has changed in its folder: commits on its branch, uncommitted edits and new files, compared with where the branch left the main branch. On the main branch, only what is not committed yet counts. Chats that share a folder show the same changes.

- **r** opens the changes in a new tab, in omp's own review screen. Go to a line, press `a`, write a comment. Then choose "Paste annotations into prompt": here that sends your comments to the chat as your message. "Continue with LLM review" sends them too, and also starts the reviewer below. Esc closes the screen, but asks before anything is lost. A large change comes in parts of up to 20 files, and your comments go out together at the end; press Esc to get past a part you have no comments on. No model is used.
- **v** starts a reviewer that can read but not change anything: Codex for an omp chat, omp for a Codex chat. Its findings go to the chat, which is told to check each one, fix what is right, and tell you what it rejected. The reviewer's tab then closes by itself; if Codex failed, its tab stays open so you can see why.
- You can also ask an omp chat for this in words: "have Codex review your changes".

## Pull requests

For a chat on a branch of a GitHub repository. Needs [`gh`](https://cli.github.com), signed in. The pane shows the pull request with whatever holds it up most: conflicts, failed checks, changes asked for, a missing review.

**p** offers the next step, lists exactly what it will do, every commit and file included, and does it only after `y`. A long list has to be scrolled to its end first:

- **Open:** commits what is not committed, pushes the branch and opens the pull request. On the main branch it first makes a branch `steersman/<chat name>`. It names the folder, and refuses while the chat is working, or when there is uncommitted work and another open chat has changed files in the same folder. Chats that have not shown where they work are named, so you can check.
- **Push** later changes to it.
- **Merge**, with your repository's usual method, only when GitHub reports no failed or running checks, no conflict and no missing review, and only the exact commit you were shown.
- **Clean up** after the merge. For a worktree: deletes the folder, and closes the chat if it was started in it, with any files git ignores in it. Otherwise: goes back to the main branch. Then it deletes the branch, here and on GitHub. It refuses when something in the folder is not in the merged pull request, or when another repository (a submodule, a clone) sits inside it, or when the worktree is locked.

**Watching** starts when you open a pull request with `p`; `w` turns it on for others. The chat gets a message when a check fails, someone reviews or comments, or it conflicts. An omp chat then fixes it and pushes; a Codex chat changes the files and you push them with `p`. It looks every two minutes while the chat is open, with or without the pane, and gives up after three failed checks or conflicts in a row. Only what the owner, organisation members and collaborators write, and bots' comments on lines, reaches the chat, because on a public repository anyone can write anything. You can also ask an omp chat: "open a pull request and watch it".

Not supported: forks, GitHub Enterprise, and repositories whose remote is not called `origin`.

## Known limits

- A Codex chat here shows its answers and commands, not the full Codex screen. To continue it there: `codex resume`.
- Codex cannot commit in its sandbox; it leaves changes in its folder.
- Worktrees and branches (`steersman/<name>`) stay until you clean them up with `p` after a merge, or remove them.
- Chats opened before this version was installed are listed but cannot receive messages; restart them. Chats without the extension do not appear.
- A chat's plan appears after its next todo change (omp sends the list only on change).
- A crashed chat's file stays behind; the pane hides it after its Rex block fails three status reads.

## Maintaining

Moved out of `dotfiles` (where it was `shared/rex-overview`, commit `5bc953d`) on 25 Dec 2026. Next steps as it grows:

1. Tests: `npm test` covers the rules in `bus.ts` and the omp side in `extension.ts`. Add a `tsconfig.json` and `@oh-my-pi/pi-coding-agent` as a dev dependency when type checks should run in the repo.
2. `config.yml` and `init.lua` point at this folder: if you move the clone, update both.
3. Notifications: choose from what a notice says whether a click opens its link or its chat.
