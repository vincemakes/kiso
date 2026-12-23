# Kiso: how it looks and why

The design of the Mac app and of the page it shows. `kiso web` draws the same page, so everything here holds in a browser too,
except where it says **app only**.

Settled on 2026-12-17. A change to this look is a change to this file first.

## The idea

Kiso should feel like a well-made Mac tool: quiet, layered, quick to read. Three things carry that.

1. **Depth, not lines.** Areas are told apart by what they are made of. A line is used only inside one surface, between rows.
2. **The work is the brightest thing.** The conversation is white paper. Everything around it is a tone darker and steps back.
3. **One loud thing per view.** Black is for the next action: Send, Open page. Everything else is grey on white.

Dark keeps all three: the window is the darkest, the sheet a step lighter, a card lighter again, and the loud thing is white.

## Three depths

| Depth | What stands on it | Made of |
|---|---|---|
| 1. Window | sidebar, Overview, Workbench | the Mac's translucent material, tinted (**app only**); solid `#e9ecf1` in a browser |
| 2. Sheet | the conversation, home, a Settings page | white, in dark `#212226`; 8 px in from the window's edges, radius 12 |
| 3. Card | Overview sections, outputs, tables, file chips, settings groups | white, in dark `#2a2b30`; radius 12, a hairline ring and a small shadow |

The window's material is `popover` with a tint over it: `rgb(241 239 245)` at 40% in light, `rgb(21 19 23)` at 38% in dark. The two belong together.
Grey words that stand on it are `#45474f` in light and `#caccd4` in dark, a step further from the ground than on a sheet: with them they keep 4.5 to 1
over a vivid, a light and a dark wallpaper, a white window behind, and a black desktop, in both looks.
`sidebar`, `under-window` and `tooltip` are nearly opaque greys, and no tint brings the desktop's colour back through them; `popover` lets it through, so
the top and the foot of the sidebar take the colour behind them. The material stays active when another window is in front: the system's inactive one is a
flat grey for every material. A browser shows a solid `#e9ecf1`, in dark `#18191d`. Nothing is pure black.

Grey words that stand on the window itself (a group's name, a tab's icon) are the second grey, not the third: over a black or a white desktop the third
falls to about 3.5 to 1. The third grey is for cards and the sheet.

A card never holds another card.

## Colour

| Name | Light | Dark | For |
|---|---|---|---|
| ink | `#1b1c20` | `#ececf0` | text, icons that are on, the main button |
| text 2 | `#4c4e56` | `#c3c5cd` | sidebar rows, table heads |
| text 3 | `#62656f` | `#a2a5b0` | notes, times, counts, placeholders |
| icon | `#7d808a` | `#a2a5b0` | icons and other marks that are not words |
| hairline | `rgb(22 26 38)` at 8.5% | white at 8% | between rows of one card |
| selected | the same at 6.5% | white at 10% | the open sidebar row, a pressed key |
| blue, a dot | `#2f6bff` | `#6b98ff` | the unread dot |
| blue, a word | `#245be0` | `#8db0ff` | links |
| green, a mark | `#1f9d57` | `#2ba565` | a switch that is on, the "running" dot |
| green, a word | `#13703e` | `#5cc98b` | added lines |
| red | `#b83232` | `#f08a84` | removed lines, failures |

Colour means something or it is not there. The one exception is the wash behind home (below). Pictures the model made keep their own
colours; they are the only strong colour on a page. In dark a page or a picture is never recoloured, and a picture with a clear background is
shown on white, so that dark words in it can still be read. Text that Kiso draws itself, such as a Markdown file, follows the theme.

## Type

The system font throughout (`system-ui`); `ui-monospace` for code, paths and addresses.

| Use | Size / weight |
|---|---|
| home's question | 38 / 600, spacing −0.02em |
| a Settings page's title | 24 / 600 |
| conversation text | 14.5 / 400, line height 1.65 |
| the conversation's title, a card's title | 14 / 600, 13 / 600 |
| sidebar rows, buttons, card rows | 13 to 13.5 / 400; 500 when open |
| notes | 12.5 / 400 |
| the turn's numbers, group labels | 12 / 400, 11.5 / 600 |

Nothing is smaller than 11.5. Numbers that change have fixed-width digits, so they do not shake.

## Shape

- **Spacing:** steps of 4. Cards are 10 apart; a card's inside is 12 to 16.
- **Rows:** 32 high in the sidebar, 30 in Overview, at least 58 in Settings.
- **Corners:** a small key 8, a chip 9, a card or the sheet 12, the message bubble 18, the composers 24 to 26. An inner corner is the outer
  one less the gap between them.
- **Shadows:** three and no more.
  - card: ring 12%, `0 1px 2px` at 6%
  - sheet: ring 13%, `0 1px 1.5px` at 5%, `0 6px 20px` at 5.5%
  - float (composers, menus, dialogs): ring 13 to 16%, then one wide soft shadow of at most 20%
  - in dark a shadow hardly shows: the ring is white at 9 to 10% with a slightly brighter top edge, and the shadows are black at 25 to 50%

## Glass

Glass is for what floats over moving content. That is the two composers, and on a phone the keys and the title that float over the
page (A phone, below). Nothing else.

- Half-clear white, a blur of 9 to 12 px, colours a little stronger behind it, a bright inner edge at the top, a wide soft shadow.
- Words on it keep the contrast below, whatever is scrolled under it. For that the conversation's tray is about 85% solid.
- In dark the glass is a lighter veil (white at 7 to 13%) and the bright top edge does most of the work.
- It must not slow scrolling. If a long conversation drops frames, the glass gets more solid; the scroll does not get slower.

## The logo

Four lobes around a star, the same on all four sides, in home's blue, lavender and warm orange from corner to corner.
(Owner, 2026-12-23. Before it: white glass on that wash, too faint in a row of other icons; ink on that wash, crowded and muddy when small.)

- **Large, 48 px and up:** on a white tile, with a soft shadow, the mark at 69% of it. The app's icon in the Dock and the Finder. A phone's
  home screen has it without the tile's own corners, as the phone cuts them, and the mark stays inside the circle that no phone cuts.
- **Small, 32 px and under:** the mark alone, no tile. The browser's tab, and beside the word Kiso at the top of the page's sidebar on a
  wide screen: never in the app's window (The pages), and never where the sidebar is a drawer, as on a phone.
- **One colour:** the outline alone, in the text's colour. Print, the files in `assets/`, the terminal's sign-in page and an empty Workbench.
- **Light and dark:** in the sidebar the colours are deeper on light and paler on dark; the files have one set, between the two, for both.
- **What moves during a run** is one colour: four dots where the lobes are, never the tile.

`apps/web/scripts/make-icons.mjs` holds the outline and draws every file from it. The page's and the sign-in page's copies are written by hand from it.

## Light and dark

- Settings, General, Appearance: System, Light or Dark. System is the default and follows the Mac while Kiso is open.
- The choice belongs to the device it is made on, like the width of the sidebar; a phone and a Mac can differ.
- The page opens in the right one: no white flash, in the window or in the browser.
- Every colour comes from the table through a token. A colour written straight into a rule is a mistake, since it has no dark half.

## The pages

**Top row.** The traffic lights, the sidebar key, the title and the Workbench tabs share one centre line. There is no logo in the window
(**app only**; a browser keeps it at the top of the sidebar). The empty parts drag the window.

**Sidebar.** New Conversation, then conversations under their folders, Settings at the foot. The open row is a grey fill, never a white card.
A long title fades out at its end. One dot at the right says a row's state.

**Home.** One question, one box. The box holds the text, +, the model and Send; a narrower strip under it holds the folder and the access
level. Behind them is a very light wash from blue to warm, so that the glass has something to show.

**Conversation.** A column of at most 640 px. Your message is a grey bubble on the right, 25 px above what follows; Kiso's answer is plain text on the paper. What Kiso did
is one quiet line that opens ("Edited a file, ran 2 commands"). See "What Kiso did" below.

**The conversation's composer.** A white box in a glass tray. The tray's lower edge holds the model, its effort and the access level. The text
scrolls under it and ends behind its lower row: nothing shows again below the tray, which stands 8 px over the sheet's foot (owner, 2026-12-23). "↓ Latest" stands at the right end of the tray,
where it covers no words.

**Overview.** One card per subject: environment, context, background tasks, changes, outputs. A title folds its card. Up to four changed files are
listed; more, or any that can be committed, fold under one row with its button. A count of zero is not shown.

**Workbench.** What was made, shown as pictures of itself: the running page first and large, then the outputs, then the ways into changes, the
terminal and files. The field at the top is a groove in the window, not a card.

**Settings.** The sidebar turns into "Back to Kiso" and three pages: General, Models, Devices. Each page is groups of rows; a row says what it is
on the left, with one line on what it does, and holds its control on the right. A choice with consequences, such as the access level, shows
all its options with their notes instead of hiding them in a menu. Opening Settings shows the sidebar; going back leaves it as it was.

## A phone

A finger on a screen under 864 px wide; with a mouse, at any width, and in the app nothing here applies.

- **The list is the first page,** not a drawer: Needs you, Running, Earlier, on the wash. Each conversation is a row of a card, with its folder
  and when it last moved under its title. What the drawer could do is still there: the ways to group, folders, a row's menu, nested sessions,
  pull requests. Where the page does not hold what waits in a conversation, its row says that it waits and opens it.
- **No bottom menu, no logo and no word Kiso.** At the top left the computer's name with a dot for the connection, a label and not a menu; at
  the right the key for Settings. At the foot the composer's box: a tap opens a new conversation.
- **Floating keys.** Round keys of 44 px and the conversation's title float over the page in glass; the page runs under them. This is the one
  use of glass a phone adds. Words on it keep 4.5 to 1; with reduced transparency it is solid.
- **Back** is the browser's and the phone's own back, one step at a time: a sheet, a menu or a panel closes, then the conversation goes back to
  the list, Settings' page to its list of pages. A reload stays where it was; a link that opens a conversation has the list behind it.
- **A sheet** comes up from the bottom over a veil: a menu, a dialog. A tap on the veil or back closes it.
- **A conversation.** Three pieces of glass float over the text, which runs under them: back, a capsule with the title and "folder ·
  branch" under it (the folder alone when there is no branch), and one key for what the run did. A tap on the title renames it. Behind the
  text a paper wash, quieter than the list's, for long reading. The composer is the same box as everywhere, with its strip of choices 34 px
  high; each choice still takes a finger's 44 px. A question's two buttons share the card's width, in the product's order.
- **What the run did** is one sheet from the bottom, in place of the Overview and the Workbench: Context, Changes, then what it made, the
  terminal and the files. It closes by a pull down, a tap outside, Esc or back. A panel opened from it fills the page, and back goes to it.
- **Changes** on a phone: one file after another down the page, full width.
- **A new conversation** is the same page as on a desktop: its question, then the box. On a phone the box stands at the foot, as in a
  conversation, and with the keyboard up it rides on it and grows as it fills. Its strip keeps every choice: the folder, where it runs,
  the access, and the model with its effort.
- **Settings** is one page: App's choices change in place (appearance, each step, notifications); Permissions, the model and Devices are
  rows that open their page, and back comes to this one. Updates and the version stay in place at its foot.
- **Can't reach the computer.** After 30 s without an answer the list says so in place of its rows: that it can't reach this computer,
  when it last answered, when it tries again, and Retry now. When the computer answers the rows come back by themselves. A conversation
  keeps its line above the box.


Quiet by default, with a switch for every step: Settings, General, App, **Show each step while Kiso works**, off, kept on the device like the theme.

- **Off.** While Kiso works, one line says what it is doing now: the moving mark, then the step running, then the run's clock. A command the model
  described is its description as written, never reworded and with no verb put before it; any other step is a verb and its object
  ("Reading backoff.ts"); more than one at once adds "· 3 running". While
  the model thinks it says "Thinking". A step that has ended stays until then, and for 1.2 s at least, so that a quick one can be read. It never says "Working".
  Narration is not in this line: it is text of the conversation. When the run ends the line gives the
  counts, failures with them.
- **Opened by hand,** the group has **one frame** round its rows, with a hairline between them: icon, what was done, the changed lines,
  pictures at the end, a time from 1 s on. Reads that stand together are one row. A failed row is red and says why at once. A row opens to
  its output or diff, as before. A long group shows its last 30 rows, the rest behind one button.
- **On.** The page as it was before the switch: groups open while the run is live and folded at its end, each step's output under it, no frame.
- **Never folded away,** in either form: approvals, questions, session and page cards, messages held or sent, narration, and the group an
  interrupted run stopped in.
- In both forms a closed group or row is not in the page at all, so a long conversation stays light; what was opened by hand stays open.

This reverses "tool steps are never a card" to that extent only: an opened group has one frame round its rows. A step is still a row,
never a card of its own, and a closed group is still one line.

## Parts

- **Main button:** black, in dark white with black words; at most one in a view. **Other buttons:** white with a ring. **Delete and its like:** red words, and it asks first.
- **Send:** grey while there is nothing to send, ink-coloured when there is, a square while a run can be stopped.
- **Switch** for on and off, a **menu** for one of many, **round marks** for one of a few that need explaining.
- **Icons:** one line weight (1.75 on a 24 grid), 14 to 17 px, never filled. An icon without words has a name on hover.
- **Chip:** a file or an output. A click opens it.
- **Menu:** see below.
- **Dialog:** a white card, radius 14, over a veil. Its buttons are at the bottom right, the one that goes on last.
- **Approval and question:** a card in the column, since it waits for you. The command or the options first, then the buttons.

## Menus

- **One frame, one row.** A white card, radius 14, padding 5. A row is 30 high, 13.5 px: an icon, a name, a short grey note, an ink check on the
  choice in use. A row is 42 high only where a note needs a line of its own (the access level). A line parts what is not a choice. No header:
  the button already says what the menu is about.
- **Beside its own button.** 6 px from the button, not from the box the button stands in; it may cover part of that box. The
  composer's open up, home's too, and turn only where there is no room above. Left edges line up; the model's on home and a field's in Settings line up at the right.
- **The button stays filled** while its menu is open. Pressing it again closes; pressing another goes straight to that one.
- **One highlight,** for the mouse and the keyboard, starting on the choice in use. No ring stands round an open menu.
- **What cannot be picked** stays in the list, grey, with the reason in a few words.
- **A model has its channel** beside it, at the row's end, so the channels stand in one line. The same model on the same channel is one row.
- **Plus** has three rows and no limits: a limit is said when a file is refused.
- **Model and effort** open on the effort: its name in plain ink, the model's name and channel under it (it opens the list in the same place), and a slider
  with one stop for each level. It follows the hand, rests on the nearest level and is saved when let go.
  Where none was chosen and the route states no default it says Default, with its stops, no fill and no thumb.
- **The slider's colour,** blue through violet to pink with a faint glow, is the one place with more than one colour. The run of colour is as
  long as the track, so a higher level shows more of it.
- It fades in over 0.13 s. On a phone a menu is a sheet at the bottom, with rows of 44.

## Every state is drawn

Empty, loading, failed, blocked, switched off and very long are part of a design, not an afterthought. An empty place says what will appear
there. A failure says what happened and what to do, where it happened.

## Motion

Things move to show where they came from or went: 0.12 to 0.2 s, easing out, no bounce. Nothing moves for decoration.

- **The sidebar, Overview and the Workbench** open and close alike: 0.3 s on one curve that starts gently, so the eye can follow the edge. The
  Workbench slides in while the conversation gets narrower with it; its cards have their last width from the start. A second press turns the
  movement round where it is. Switching conversations moves nothing.
- **What moves for as long as a run goes on** (the mark, the light over "Working", the sidebar's dot) shares one beat of 30 a second: every
  frame costs the whole window, and more of them look no different at these sizes.

## For everyone

- Words reach a contrast of 4.5 to 1 on the surface they stand on. Check on the window's material, the darkest of the three, over a light and
  a dark wallpaper, in both themes.
- "Reduce transparency" turns the material and the glass into solid surfaces. "Reduce motion" stops the movement.
- Everything a mouse can do, a keyboard can. The focused control has a visible ring.
- Colour is never the only sign: a dot has a name, a removed line has its minus.

## Words

Short and plain, in sentence case. Say what a thing does, not how it is built. A button is a verb. No exclamation marks, no apology, no praise.

## Turned down

Kept here so that they are not tried again:

- tool steps as cards (each step its own card; an opened group's one frame is allowed, see "What Kiso did")
- the open sidebar row as a white card with a shadow
- everything white, told apart by grey lines
- a double-edged tray around home's box
- bright patches of colour behind home
- a logo beside the traffic lights
- the effort's name in colour
- a slider of one solid blue
- menus placed by the input box, away from their own button
- a mark on the Context bar: the row under it already says the number

## Not settled yet

- **Dialogs, approval and question cards, the diff view.** They follow the rules above, but nobody has drawn them.
- **A phone's search and switching computers.** Drawn, but the product has neither.
