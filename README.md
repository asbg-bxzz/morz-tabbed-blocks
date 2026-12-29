# Tabbed Blocks

Switchable content tabs written as `@tab` declarations inside a 4-backtick `tab` code block (see Syntax below).

## Syntax

The whole tab group lives inside one `tab` code block wrapped in **4 backticks** — CommonMark requires the outer fence to be longer than any inner fence, otherwise the first ` ``` ` inside would close the block early:

````markdown
````tab
@tab JavaScript
```js
console.log("hello");
```

@tab Python
```python
print("hello")
```

@tab Markdown
Here is **Markdown**, including:
- a list item
- inline `code`
@/tabs
````
````

Each `@tab Title` line starts a tab; everything until the next `@tab` (or `@/tabs`) is that tab's content.

**Rendering (v5.0):** On Morz 0.3.20+ (SDK v1.29), each tab's content is rendered by the **host's own Markdown pipeline** via `ctx.markdown.render()` — inner code blocks become the host's native `.md-code-embed` component, so syntax highlighting, line numbers, language badge, copy button and theme are **pixel-identical to a normal code block in the document**. On older hosts (no `ctx.markdown.render`), the plugin falls back to its built-in renderer (custom regex highlighting + CSS-counter line numbers), so the plugin still works. Nesting conflicts never happen either way.

**Two ways to write code inside a tab:**

1. **Fenced** (`` ```js ``, as above) — requires the outer fence to be **4 backticks** (```` ```tab ````).
2. **Indented** — 4-space indented lines render as a code block, no fences at all. This form is immune to outer-fence cutting, so it also works when the outer fence has only 3 backticks:

````markdown
```tab
@tab JavaScript
    console.log("hello");
    const x = 1;
@/tabs
```
````

> **Note:** writing the outer fence with only 3 backticks (`` ```tab ``) breaks fenced inner blocks — the first inner code fence closes the block early and the remaining tabs leak out as plain text. The plugin detects this and puts a **Fix fences** button right in the warning banner, upgrading the outer fence to `max(inner fence) + 1` (usually 4 backticks) in one transaction. You can also switch the outer fence manually or use the indented code form.

## Commands

Only two practical commands (shown only when relevant, no debug scaffolding):

| Command | When available | Action |
|---|---|---|
| **Tabbed Blocks: Insert tab group** | Editable document | Inserts a 4-backtick empty skeleton (two empty tabs + `@/tabs`) at the cursor and moves the cursor into the first tab |
| **Tabbed Blocks: Fix truncated tab fences** | Only when the document has a truncated tab block | Upgrades the outer opening/closing fences of every broken block to `max(inner fence) + 1` in a single undoable transaction |

Add, rename, delete and drag-reorder are handled directly on the tab bar (see Behavior below), not via commands.

## Settings

Open **Settings → Plugins → Tabbed Blocks** — the host auto-generates the form. All options apply instantly to every rendered tab block (no restart needed):

- **Label text (idle / active)**, **Label background (idle / active)**, **Tab bar background** — CSS color values (e.g. `#0969da`, `var(--text-primary)`, `rgba(...)`); leave empty to use the theme default. Idle labels get a subtle background and border by default so they stay clearly visible in the editor.
- **Accent (active underline)** — color for the active tab's border and bottom underline.
- **Label radius / font size**, **Panel padding** — numeric values in px.
- **Show active underline**, **Bold active label** — toggles.
- **Show tab editing controls** — toggle (default on). Turning it off hides the `+` / `×` buttons and disables rename and drag-reorder, leaving a view-only tab bar.
- **Add/delete button size (px)** — size of the `+` / `×` buttons, 12–32 px.
- **Delete button hover color**, **Add button accent** — CSS color values; leave the add button color empty to follow the accent color.
- **Edit modifier** (advanced, default `Ctrl`) and **Drag modifier** (advanced, default `Shift`) — choose `Ctrl / Alt / Meta / Shift / Off`; changes apply instantly. If both are set to the same key, rename takes priority.

Colors are applied as CSS variables on each tab container, so they adapt to light/dark themes and don't touch the host's own code-block DOM. All options apply instantly, no restart needed.

## Behavior (interaction layering)

**Switching and writing back to source are strictly separated:** clicking a label (and ←/→/Home/End keys) only switches the visible tab — it never writes to Markdown and never starts a drag or rename (roving `tabindex` + `aria-selected` for a11y). Every mutating action requires either the explicit edit mode or its configured modifier key, and uses a single replacement (one Ctrl+Z step in edit mode).

- **Explicit edit mode:** click the `✎` button at the far right of the tab bar to enter/exit. The bar gets an accent outline and enables all management actions below; edit mode is remembered per document path and survives the host re-render triggered by a write-back.
  - **Add tab:** in edit mode, `+` appears at the far right; click to append an empty tab (default name "Tab N", auto-deduplicated and selected). With many tabs the `+` scrolls with the bar instead of staying pinned.
  - **Rename:** in edit mode, double-click a label's text to edit in place, or press F2 on a focused label; Enter or blur saves, Esc cancels; blank names are ignored.
  - **Delete:** in edit mode, hover a label to reveal `×`; **click it twice** within 2.5 s to delete (the armed `×` highlights after the first click; works on touch too). At least one tab is always kept. Delete on a focused label also works.
  - **Drag to reorder:** in edit mode, press a label and move more than 5 px to start dragging; a ghost follows the pointer and a 2px marker shows the insertion point; releasing writes the new order back. When the bar overflows, dragging near its left/right edge auto-scrolls. Keyboard: focus a label and press **Alt+←/→**.
- **Modifier shortcuts (no edit mode needed):**
  - **Ctrl + click a label**: rename in place (does not switch; writes back only on confirm).
  - **Shift + press and drag a label**: drag-reorder; a press without movement does not switch tabs.
  - Both keys are configurable in settings, and matched strictly (e.g. Ctrl+Shift together triggers neither action).
- **A11y:** visible focus ring on labels; F2 to rename in edit mode; keyboard focus is preserved on the corresponding label after an action.
- Read-only documents are rejected with a notice; export mode (`meta.mode === 'export'`) hides the tab bar and all editing controls; turning off "Show tab editing controls" hides `✎` as well for pure view-only mode.
- Export mode (`meta.mode === 'export'`): the tab bar is hidden and all panels render expanded.
- An empty tab renders a placeholder instead of failing.
- `@/tabs` closes the group; anything after it is ignored.

## License

MIT — native Morz port of the Obsidian plugin by lazyloong.
