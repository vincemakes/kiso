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
| 1. Window | sidebar, Overview, Workbench | the Mac's translucent material, lightly tinted (**app only**); solid `#e9ecf1` in a browser |
| 2. Sheet | the conversation, home, a Settings page | white, in dark `#212226`; 8 px in from the window's edges, radius 12 |
| 3. Card | Overview sections, outputs, tables, file chips, settings groups | white, in dark `#2a2b30`; radius 12, a hairline ring and a small shadow |

In dark the window's material is tinted `rgb(14 15 18)` at about 74%, so that it stays darker than the sheet over a light wallpaper too, and a browser shows a solid `#18191d`. Nothing is pure black.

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

Glass is for what floats over moving content. That is the two composers, and nothing else.

- Half-clear white, a blur of 9 to 12 px, colours a little stronger behind it, a bright inner edge at the top, a wide soft shadow.
- Words on it keep the contrast below, whatever is scrolled under it. For that the conversation's tray is about 85% solid.
- In dark the glass is a lighter veil (white at 7 to 13%) and the bright top edge does most of the work.
- It must not slow scrolling. If a long conversation drops frames, the glass gets more solid; the scroll does not get slower.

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
is one quiet line that opens ("Edited a file, ran 2 commands"), never a card.

**The conversation's composer.** A white box in a glass tray. The tray's lower edge holds the model, its effort and the access level. The text
scrolls under it. A menu opens above the box, so that what is being written stays in sight; on home it opens down, away from the question. "↓ Latest" stands at the right end of the tray,
where it covers no words.

**Overview.** One card per subject: environment, context, background tasks, changes, outputs. A title folds its card. Up to four changed files are
listed; more, or any that can be committed, fold under one row with its button. A count of zero is not shown.

**Workbench.** What was made, shown as pictures of itself: the running page first and large, then the outputs, then the ways into changes, the
terminal and files. The field at the top is a groove in the window, not a card.

**Settings.** The sidebar turns into "Back to Kiso" and three pages: General, Models, Devices. Each page is groups of rows; a row says what it is
on the left, with one line on what it does, and holds its control on the right. A choice with consequences, such as the access level, shows
all its options with their notes instead of hiding them in a menu. Opening Settings shows the sidebar; going back leaves it as it was.

## Parts

- **Main button:** black, in dark white with black words; at most one in a view. **Other buttons:** white with a ring. **Delete and its like:** red words, and it asks first.
- **Send:** grey while there is nothing to send, ink-coloured when there is, a square while a run can be stopped.
- **Switch** for on and off, a **menu** for one of many, **round marks** for one of a few that need explaining.
- **Icons:** one line weight (1.75 on a 24 grid), 14 to 17 px, never filled. An icon without words has a name on hover.
- **Chip:** a file or an output. A click opens it.
- **Menu:** a white card, radius 12, that floats; rows as in the sidebar, a check at the chosen one, a short note under a name that needs one.
- **Dialog:** a white card, radius 14, over a veil. Its buttons are at the bottom right, the one that goes on last.
- **Approval and question:** a card in the column, since it waits for you. The command or the options first, then the buttons.

## Every state is drawn

Empty, loading, failed, blocked, switched off and very long are part of a design, not an afterthought. An empty place says what will appear
there. A failure says what happened and what to do, where it happened.

## Motion

Things move to show where they came from or went: 0.12 to 0.2 s, easing out, no bounce. Nothing moves for decoration.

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

- tool steps as cards
- the open sidebar row as a white card with a shadow
- everything white, told apart by grey lines
- a double-edged tray around home's box
- bright patches of colour behind home
- a logo beside the traffic lights
- a mark on the Context bar: the row under it already says the number

## Not settled yet

- **Menus, dialogs, approval and question cards, the diff view, phone width.** They follow the rules above, but nobody has drawn them.
