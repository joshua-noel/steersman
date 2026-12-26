# steersman

A control room for coding agents inside Rex. A pane shows Claude usage and every open omp and Codex chat: who needs you, one-line goal, plan progress and running subagents. Chats can ask each other questions, and start new agents in their own git worktrees. **Ctrl+Shift+H** opens it to the right of the current pane, or closes it. Any key works; avoid ones other apps grab system-wide (AMD Radeon Software takes Ctrl+Shift+O, E, G, S and others by default).

| File | What it is |
|---|---|
| `pane.ts` | The pane. Node 24 or newer runs it directly (`node pane.ts --anchor <block>`). |
| `extension.ts` | omp extension. Records each main chat for the pane, delivers messages to it, and adds the tools `set_goal`, `list_agents`, `ask_agent`, `answer_agent`, `start_agent` and `review_changes` (hidden from subagents) and the `/project` command. |
| `codex.ts` | A Codex chat in a Rex pane that other agents can talk to. Runs the official `codex` command, one turn at a time, restricted to its folder whatever `~/.codex/config.toml` says. |
| `steersman.ts` | Command: `agents`, `ask` (used by Codex), `next`, `stop`, `resume`. |
| `bus.ts` | Shared core: agent records, the rules, messages and their log. |
| `start.ts`, `rex.ts` | Opening agents and reviews in new tabs; talking to Rex. |
| `changes.ts` | What a chat has changed in its folder. |

Data is in `~/.omp/agent/overview/` (`STEERSMAN_DIR` moves it): one record per chat, messages under `mail/`.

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

`node`, `rex` and `omp` must be on `PATH` (the pane also checks the usual Windows and Mac install folders).

## Use

| Key | What it does |
|---|---|
| n | Go to the chat that has needed you longest; again for the next one |
| ↑↓ ←→ / jk hl | Move between chat cards |
| Enter, click | Open a chat's plan and messages; Esc goes back |
| g | Go to the selected chat's pane |
| r | Review the selected chat's changes yourself |
| v | Have an agent of the other provider review them |
| m | Messages between agents |
| s | Stop messages between agents, or allow them again |
| Tab | Switch to "this chat" (the chat beside the pane); remembered |
| q | Close the pane |

Cards sort needs-you first, then failed, working, done, idle. Two columns when the pane is 118 columns or wider.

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

## Known limits

- A Codex chat here shows its answers and commands, not the full Codex screen. To continue it there: `codex resume`.
- Codex cannot commit in its sandbox; it leaves changes in its folder.
- Worktrees and branches (`steersman/<name>`) stay until you merge or remove them.

- Chats opened before this version was installed are listed but cannot receive messages; restart them. Chats without the extension do not appear.
- A chat's plan appears after its next todo change (omp sends the list only on change).
- A crashed chat's file stays behind; the pane hides it after its Rex block fails three status reads.

## Maintaining

Moved out of `dotfiles` (where it was `shared/rex-overview`, commit `5bc953d`) on 25 Dec 2026. Next steps as it grows:

1. Tests: `npm test` covers the rules in `bus.ts` and the omp side in `extension.ts`. Add a `tsconfig.json` and `@oh-my-pi/pi-coding-agent` as a dev dependency when type checks should run in the repo.
2. Split `pane.ts` into `data.ts` (reads), `render.ts` (pure drawing) and `main.ts` (input and timers) once it passes about 600 lines.
3. `config.yml` and `init.lua` point at this folder: if you move the clone, update both.
