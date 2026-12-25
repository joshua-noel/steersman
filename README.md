# steersman

A Rex pane that shows Claude usage and every open omp chat: status, one-line goal, plan progress and running subagents. **Ctrl+Shift+H** opens it to the right of the current pane, or closes it. Any key works; avoid ones other apps grab system-wide (AMD Radeon Software takes Ctrl+Shift+O, E, G, S and others by default).

| File | What it is |
|---|---|
| `extension.ts` | omp extension. Each main chat writes `~/.omp/agent/overview/<session id>.json`: Rex block, title, goal, plan, running jobs. Adds the `set_goal` tool (hidden from subagents) and reminds a new chat once to set its goal. Mirrors the todo list through a todo backend named `overview`, selected at runtime unless `todo.backend` is set. |
| `pane.ts` | The pane. Node 24 or newer runs it directly (`node pane.ts --anchor <block>`). Reads the chat files, Rex `program_status` for each chat's block every 3 s, and `omp usage --json` every minute. Keeps 5 hours of 5-hour-limit readings in `~/.omp/agent/overview/usage-history.json` for the sparkline. |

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

`node`, `rex` and `omp` must be on `PATH` (the pane also checks the usual Windows and Mac install folders).

## Use

| Key | Overview | Detail |
|---|---|---|
| ↑↓ ←→ / jk hl | Move between chat cards | |
| Enter, click | Open the chat | |
| Esc | | Back to the cards |
| g | Go to the selected chat's pane | Go to this chat's pane |
| Tab | Switch to "this chat" (the chat beside the pane); remembered | |
| q | Close the pane | Close the pane |

Cards sort needs-you first, then failed, working, done, idle. Two columns when the pane is 118 columns or wider.

## Known limits

- Only chats started after the extension is loaded report; restart older ones.
- A chat's plan appears after its next todo change (omp sends the list only on change).
- A crashed chat's file stays behind; the pane hides it after its Rex block fails three status reads.

## Maintaining

Moved out of `dotfiles` (where it was `shared/rex-overview`, commit `5bc953d`) on 25 Dec 2026. Next steps as it grows:

1. Add `package.json` with `"type": "module"`, a `tsconfig.json` (`erasableSyntaxOnly`, `noEmit`) and `@oh-my-pi/pi-coding-agent` as a dev dependency for types, and `node --test` tests for the pure parts (`cut`, `width`, `until`, `bar`).
2. Split `pane.ts` into `data.ts` (reads), `render.ts` (pure drawing) and `main.ts` (input and timers) once it passes about 600 lines.
3. `config.yml` and `init.lua` point at this folder: if you move the clone, update both.
