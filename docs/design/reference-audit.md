# Reference audit

[Visual language](visual-language.md) sets the rules for Ghost. This audit records where the design
decisions came from. See the [website review](checkpoint-2026-12-28-site.md) for the redesign,
the [rebrand review](checkpoint-2026-12-24-rebrand.md) for the app and the
[reference history](reference-history.md) for earlier work.

| For | Its references |
| --- | --- |
| The website | [Vercel, Cash App, The General Intelligence Company and Titan](#the-website-28-december-2026) |
| The typeface, scale and white with one blue | [The December rebrand](#aside-venice-jack--jill-and-attio-offsite-23-and-24-december-2026) |
| Gruvbox and the Appearance page | [Gruvbox and Appearance](#gruvbox-and-appearance-14-december-2026) |
| The colorways, Settings and Remote access | [Ghost](#ghost-9-december-2026) |
| The desktop's shape, density and details | [Main](#main-25-november-2026), with [Synara](#synara-the-desktops-second-model), and [the Grok Bot app](#the-grok-bot-app-17-november-2026) |

Ghost uses its own code, colours, icons, artwork and copy. The licence for Aside’s Timeless Sans
ships alongside the font in `packages/ui/src/fonts/timeless-sans`.

## The website, 28 December 2026

The order below is the owner’s priority. Each reference answers a different design question.
Measurements describe the reference sites at the time of review. Ghost’s own sizes come from
the shared tokens and `apps/web/app/styles/base.css`.

### Vercel

[Vercel](https://vercel.com/) sets the opening composition, the navigation and the rhythm of the
controls. At 1440 by 900, the 64px header has 24px gutters, 14/20 type and compact 32px controls.
The title starts at x24, set at 64/64 with tight tracking. Below it sit two 40px pills, 12px apart.
The animated mark holds the center near x720, y420. Three lines of copy start near x1060. A row
of logos is centered around y838. Related blocks stay close together lower on the page, with
short descriptions returning to 14/20. At 390px the menu target is 44px.

Ghost adopts that three-column opening and the same horizontal alignment. The two-line title is
“Ecosystem for all your agents”. The central mark is the shared flat light blue ghost, and the six marks
below name agents Ghost runs. At phone width the ghost leads the centered stack and the six links
form one swipeable row. The opening and section headings keep Ghost’s limits of 64px and 44px.

Two compositions lower on Vercel’s page guide the demonstrations.

- **Notion** informs the overlapping plan and conversation at `#agents`. A broad product example
  sits to the left of a short explanation and the nine agent choices. The plan stays visible
  behind the chat. Changing the recipient shows another turn on the same keyboard shortcut
  project, including the agent’s proposed code change.
- **Zapier** informs Software Factory at `#factory`. A short request and three controls sit
  beside a wide routing diagram. The heading starts on the diagram’s left edge. One line
  from Ghost branches into three workers and their paths meet again at the result.

### Cash App

[Cash App](https://cash.app/) places one handset close to the centerline of a solid full-width
field. At 1440 by 900 the phone is about 435px wide, starting near x502. The headline sits near
the left edge and the shorter explanation and action occupy the right column. The handset acts
as a fixed point of reference while the content changes.

Following the scroll with a wheel shows two other details. The color withdraws toward the
handset to expose white space. Further down, illustrated cards rise against a dark field.

Ghost uses movement around a fixed subject in the ecosystem map. “Nine agents. One project.”
starts on white, with the blue ghost at the center. The nine marks gather around it, then
move into rows where the reader can see each sign-in option. Lines connect the rows through
the mark to the seven groups of features. Selecting an agent continues into the handoff.
Selecting a workflow opens the matching group. The links work from the settled composition.

The phone section uses cobalt. On desktop the screen rises into view from a cropped position,
then fits under the navigation for interaction. On departure the copy moves up first, followed
by the phone as the blue field retreats. Scrolling back reverses the sequence. The right
column has three controls and one explanation at a time. With reduced motion or without
scripts the full phone stays still and both approval outcomes remain available.

### The General Intelligence Company

[The General Intelligence Company](https://www.generalintelligencecompany.com/) uses a 1040px
column at 1440px wide. Around scroll positions 2600 through 5400, a large statement stays above
a short explanation on the left and a finely framed diagram about 640px wide on the right.
The marks change from isolated squares into coordinated groups as the explanation changes.

Ghost follows this progression in Software Factory. When there is room for the whole diagram,
scrolling moves the explanation and the three worker labels through Assign, Build and Review.
Scrolling back retraces the steps. A direct choice takes precedence. The three controls
remain available in smaller windows and with reduced motion.

The same principle of keeping related information together guides the feature directory.
Search covers all 92 entries and keeps matches under the seven original group headings.
Three illustrations lead to individual entries. A reader can follow one group to the next,
then return to the ecosystem map. The tour, questions, release history and installers stay
on the same page.

### Titan

[Titan](https://www.titan.com/) staggers short arrivals by about 100ms. Ghost uses this detail
only for related marks, including the brief interval between paths in the routing diagram.
The controls are available throughout.

## Aside, Venice, Jack & Jill and Attio Offsite, 23 and 24 December 2026

These notes describe the [24 December design](checkpoint-2026-12-24-rebrand.md). The typeface,
small type scale, white ground and blue ghost carry forward. The 28 December references above
now guide website composition and motion.

All four were walked from top to bottom in light at 1440 pixels, as they load and as they are scrolled, with the inner pages of Aside, Venice and Jack & Jill. The figures below were read from the live pages on 24 December 2026, at 1440 and 390 pixels wide.

### Aside

[aside.com](https://aside.com/), and its [developers page](https://aside.com/developers) for the questions.

- **Read.** A white page under a 56px bar: the logo, four links in the middle, one black pill. A headline in two centred lines at 48/52, weight 470, tracked in by 0.04em; one black pill; then the app's window, 1320 wide, rising out of a painted sky that cuts its foot. Headings are 44/48 at 500, tracked in by 0.03em, in an ink of `#08182c`, and 28/34 on a phone. Three stages stand in a row, 346px each with 24px between them, on `#ededed`, with a 16/24 title and two or three lines under each; on a phone the row scrolls sideways. A split puts the words at the left at 30/32 and one stage of 622px at the right. Questions are a title at the left over plain rows of 68px at 18/28, with hairlines and a small chevron. It closes on a band with one statement and one pill, then five columns of links, a hairline and a legal line.
- **Taken.** The typeface, and how its two cuts share the work: Sans for headings, Grotesk for the rest. The opening. The split. Three stages in a row. The centred heading over the privacy cards. The questions as plain rows.
- **Left.** The painted sky, the lines and dots that frame its sections, square corners, 3D mascots, the logos and words of customers (Ghost names none), and the label over a heading.

### Venice

[venice.inc](https://venice.inc/), with its companies and case pages.

- **Read.** The opening is a list of eleven names at 64/64 in near black on white, with pale commas between them; the one under the pointer goes darker and the rest step back. Then a field as wide as the window and 900px tall holds one whole phone in its middle, over a few very large flat shapes in solid blues. The rest is quiet: 14/22 text in a narrow column, pills 30 to 36px tall, one small line drawing over the last ask.
- **Taken.** The names as the way to choose an agent, all of them in solid ink at rest. The whole phone in a field of solid cobalt with large flat shapes. The scale: one very large thing, then quiet.
- **Left.** Its serif, its black part, photographs, and names that fade.

### Jack & Jill

[jackandjill.ai](https://www.jackandjill.ai/), and its [page for candidates](https://www.jackandjill.ai/jack) for the chapters.

- **Read.** A 68px bar; a centred serif headline at 72/88; headings at 40/45 and 32/38 in a grotesque at 500. A switch with a solid track and a solid white capsule changes a whole part. "From conversation to introduction" is a heading, three chapters at the left (24/28 at 500; the current one in ink with its sentence, the others at 40%) under a rule that fills as the current one plays, and one stage of 608px square at the right. The footer is one solid panel: an ask and its pill on one line, a hairline, the name, columns of links, and small solid blocks of colour along its foot.
- **Taken.** Chapters beside one stage, with the rule that fills in step. The footer as one solid panel that begins with the ask.
- **Left.** Warm paper grounds, the serif, films of people, counters, and chapters that are pale until their turn: Ghost's can all be read all the time.

### Attio Offsite

[offsite.attio.com](https://offsite.attio.com/).

- **Read.** Sentences at 106/98, weight 700, tracked in by 0.02em (42/40 on a phone), that ink in word by word from `#cfcfce` to black as they are scrolled, with small tilted pictures set in the line and one word in solid blue. Heavy black headings on plain white. Flat tiles in cobalt and light blue.
- **Taken.** The sentence that inks in, with pieces of the app in it and one word in blue. Blues that are solid and flat.
- **Left.** The numbered labels over its headings, photographs, dark scenes, and a page 18,000px tall.

### Grok

[x.ai/grok](https://x.ai/grok) and [x.ai/bot](https://x.ai/bot), read on 24 December 2026 after the owner's "i hate hwo eveything is so big. zoom out damn" and "copy the font from aside and grok".

- **Read.** Both pages are set in X VF. The opening is 68/69 at weight 525, tracked in by 0.01em, and 44 on a phone; a part's title 52, or 34/39 where it stands beside something; a card's title 24/28 at 500; a lead 18/30 whose first words are ink and the rest a grey of `#7d8187`; text 15/22 and 14.5/22; the bar 14 at 550; the footer 13.5/24. Buttons are 36 to 40px pills.
- **Taken.** The sizes and the weight, with Aside's: a title is medium, never heavy, and text is 14 to 15px. The site's scale lies between the two pages, and nothing on it is larger than their openings.
- **Left.** The typeface. X VF is X's own and is licensed to nobody; Timeless Sans is Aside's, and free to ship. Black pages.

### Tried on the way, and turned down

So that nobody proposes them again: a painted sky with clouds behind the opening and the close; the ghost shaded like satin; a serif for statements; app pictures scattered over the page as Attio scatters photographs (the film took their place); pale blue tints as grounds, and a blue stage in every part; a field and then a band of the ghost's blue behind the opening's window (Aside has its painted sky there, and none of the four a flat colour); titles of up to 176px at a weight of 650, larger than Aside or Grok sets anything; windows that fade over one another; the handoff and the factory as stories several screens tall; a wall of sixteen themes, a part for games and a list of what shipped; a ring of agents' marks round the last statement; and a dark part.

## Gruvbox and Appearance, 14 December 2026

The owner asked for a Gruvbox theme "all around, every minute detail", and for Settings > Appearance to look better (it "looks like straight buns"). Both appearances, medium contrast only, worn whole, the Appearance page alone (owner's choices, the same day).

- **Gruvbox** (github.com/morhetz/gruvbox, MIT, by Pavel Pertsev), its palette as the README and the Vim colour file set it: the grounds (bg0_h `#1d2021`, bg0 `#282828`, bg0_s, bg1 in dark; `#f2e5bc` to `#fbf1c7` in light), the ink (`#ebdbb2`, `#3c3836`), the bright accents in dark and the faded ones in light, the neutral ones for the terminal's normal eight, and the syntax map of the Vim file (statements red, strings and functions green, types yellow, constants purple, identifiers blue, specials orange, comments grey). Taken: every colour, where it means the same thing in Ghost. Changed: nine colours moved the least step along their own hue that clears the 4.5:1 every theme keeps for text (listed beside the palette in `themes.ts`); the terminal's sixteen are exact. Not taken: hard and soft contrast, and Gruvbox's italic and bold, since a theme changes colour only.
- **macOS's and Windows' appearance settings** and the theme pickers Mobbin returned for "appearance settings": light or dark shown as pictures of a window, System as the two cut on the diagonal, and themes as small pictures of themselves rather than discs. Taken as an anatomy; the pictures are Ghost's own drawing of its window, painted from each theme's tokens.

Kept apart on purpose: a coloured primary button in Gruvbox (it stays Gruvbox's ink, like a colorway's), group labels in capitals over the tiles, and any glow or coloured ring around the chosen theme.

## Ghost, 9 December 2026

The owner asked for Ghost's own theme in colorways, for every part of the app to be styled to one standard, and for Settings and Remote access to be reorganised ("just do as much research as you can, come up with a design plan and implement it"). The pass keeps Main's two models, the Grok Bot app and Synara, both below. Since the rebrand of 24 December the default colorway is neutral instead of warm, and the serif and the pill's raised edge are gone; the colorways, the anatomy of a page and the boiling line stand. What follows is what was opened beside them, in Ghost's own browser beside the chat, and what each was read for. Nothing of any of them ships: no code, colour value, font, icon, artwork or copy.

- **Ghost's own website** (onghost.dev, as it stood from 8 to 23 December 2026; of what follows only the boiling line still stands). The app had none of the site's identity: the site stands on a warm black with a serif for its statements, tactile pills and drawings in a boiling line, and the app was a neutral grey. Taken, all of it Ghost's own: the warm black as the default ground (`#131211` on a `#0e0d0c` window), Source Serif 4 for the few statements the app makes, the pill's bright top edge and shaded foot for the one filled button, and the boiling line for empty places and the head of Remote access. The kit that draws the line moved into `packages/ui/src/art`, so the site and the app draw with one hand.
- **Radix Themes** (radix-ui.com/themes/playground), for how a family of neutrals is built. Its greys come as six families (gray, mauve, slate, sage, olive, sand), each a neutral leaning toward one hue, and the accent is chosen apart from the grey. Read from the page in dark, the first step of each is within a few units of the next: gray `#111113`, mauve `#121113`, olive `#111210`, sage `#101211`. Taken: a colorway is a ground that leans (a blue-black, a green-black, a plum-black, espresso) and one colour chosen apart from it, and the lean is slight. Not taken: its scales, its steps or its names.
- **Catppuccin** (catppuccin.com/palette) and **Rosé Pine** (rosepinetheme.com/palette), for how one theme is offered in variants. Catppuccin is four flavours of one palette and Rosé Pine three, and in both every variant fills the same named roles (Base, Mantle and Crust; Base, Surface and Overlay, then Muted, Subtle and Text). Taken: every colorway fills the same roles in both appearances (window, pane, raised, four text strengths, one mark), so no surface has a special case for any of them. Not taken: their colours. Each of them has a dozen accents in view at once; a Ghost colorway has one, and it is small.
- **Claude's connectors page** (claude.com/connectors), for how things that connect are listed. Each is a mark, a name and one line, with one action. Taken as an anatomy, which the shared row now is: a tile with the mark, the name, one line, one control, and how the thing stands said in words. The assistants' own logos in the empty Bots tab were there already (21 and 23 November 2026).
- **Zed's settings editor** (zed.dev/blog/settings-ui), for how a code editor lays out a settings window: categories at the left, controls at the right. It confirmed the screen Ghost had; nothing else was taken from it.
- **WhatsApp's help page on linking a device** (faq.whatsapp.com), for the order of linking: a code to scan, then the linked device listed by name. Ghost's pairing already had the code; what it gained is the end: the dialog now says which device paired, by name, and the device's row says when it was last seen.
- **Mobbin**, searched for settings pages, for appearance settings with a theme picker and an accent colour, and for integrations pages that list connected apps. What the results had in common became the anatomy in "The Ghost standard": navigation in a few unlabelled groups, a page as a title and one line, a section as a heading over one card of rows, and a theme picker that shows the theme it is about to apply.

Kept apart on purpose: a second accent, a coloured primary button in a colorway (that is what an agent's theme is), eyebrows over sections and group labels in the navigation, any glow behind a chosen theme, and a light behind the pairing code.

## Main, 25 November 2026

The owner asked for "the greatest styling pass of all time": a default look for the desktop called Main, a new website, and the remote page to match. For the desktop the models are the Grok Bot desktop app, audited below on 17 November, and the Synara ADE. For the website, whose part is in [reference-history.md](reference-history.md#the-websites-part-of-main-25-november-2026): polar.sh ("look how clean and sleek"), linear.app, ghost.ai ("the attention to detail is awesome") and x.ai/bot. Every page was walked from top to bottom in Ghost's own browser, section by section, at the owner's word ("make sure u actually scroll through the whole landing pages"), with computed styles read from the page. Nothing of any of them ships: no code, font, icon, artwork or copy.

### Synara (the desktop's second model)

Synara is a desktop workspace for coding agents (trysynara.com). The owner believes the program is unsafe and asked that it never be installed or run, so its look was read from its public pictures and from the stylesheet in its public repository, as text.

- **Palette.** Dark is one near-black (`#0e0e0e`) with `#f5f5f5` ink; a card is that black plus 1% white, and fills and borders are white at 4 to 5%. Light is `#fcfcfc` with borders at 5% black. Colour appears only where it means something: diff counts, a status dot, an agent's mark.
- **Shape.** A 10px base radius (6, 8, 10, 14, 18, 22); the sent message 16px; the message box 19px, with a tray behind its top edge a few pixels larger; the content block inset 3px with a half-pixel hairline.
- **Type and controls.** A system grotesque at about 13px with a mono face for code. Buttons 24, 28 and 32px, flat, no shadows. Icons 14 to 16px in a thin stroke, at 80%.
- **Rows.** The thread list is dense: the agent's mark, the title, then project, pull request and branch in grey on a second line.
- **Transcript.** "Worked for 25s" folded on a hairline, answers unframed, a row of tiny ghost icons and a time under each answer, a soft right-aligned bubble for what was sent, and a card listing the files a turn edited with their counts, Undo and Review.
- **Message box.** A tall soft rectangle: the words on top, one row of bare controls under them (a plus, the access level, a context ring, the model with its effort, a microphone) and a round Send. Notices sit in a tray tucked behind its top edge. The command menu is a panel above it, the box's own width: icon, name, grey description, the command at the right.
- **Settings.** A sidebar with a search field, a page title with one line under it, and one bordered card of hairline rows with the control at the right of each.
- **Its own website** is weaker than its app, as the owner said, with one idea worth keeping: each feature is shown as one crisp fragment of the real interface over the rest of the app drawn as grey skeleton bars.

Taken for Main: the inkier dark layers, the thin icon stroke, three control heights and a 30px row, the agent's mark on every chat row, the soft sent message, the message box's bare controls and its tray, quiet menus with grey descriptions on the row, and hairline cards of rows. Not taken: its icon rail and thread tabs (a change of structure, not of look), its second line of Git details on a row (fewer chats would fit), its rectangular buttons (Ghost keeps the Grok Bot app's pills), its orange accent.

## The Grok Bot app, 17 November 2026

The owner asked for the real app, not its page: "you need to open up Grokbot on my computer ... Go through everything ... and essentially just copy it and adapt it to each of the styles that we offer". Grok Bot 1.2.0 is installed on the owner's machine as an Electron AppImage. Its values were read from its own bundled stylesheet and scripts, read-only, without signing in; nothing of it ships (no code, font, icon or image). The monitor was asleep that night, so the app was not compared on screen; that comparison waits for the owner's screen.

- **Layers.** Flat and solid. Light: raised `#ffffff`, pane `#ffffff`, window `#fcfcfc`, sidebar `#f5f5f5`, ink `#1c1c1c`. Dark: raised `#1f1f1f`, pane `#161616`, window `#121212`, sidebar `#0e0e0e`, ink `#f5f5f5`. Accent and focus blue (`#1680f3`, `#1e86fc` light; `#116dd2`, `#1884fc` dark).
- **One ink at set strengths** (light / dark). Text 100, 68, 56, 40 / 100, 66, 54, 38; icons 92, 66, 52, 32 / 90, 64, 50, 30; borders 24, 12, 8, 6 / 22, 10, 6, 4; hover 6, active 8; secondary fills 6 to 18 (dark 4 to 20); a disabled primary 15 / 13; the agent's bubble 6 / 4, the person's solid ink in light and ink at 18 in dark; status tints 9 / 7; scrim 50 / 70.
- **Depth.** Light: a control `0 1px 3px` at 12%, an inline surface `0 4px 12px -1px` at 8% with `0 2px 4px -2px` at 6%, a popover `0 10px 20px -3px` and `0 4px 6px -4px` at 10%, a modal `0 20px 32px -5px` and `0 8px 12px -6px` at 10%. Dark: no shadows; a lit top edge and the border ladder.
- **Type.** X VF by Basement.studio, Geist's makers, with Geist's proportions (x-height 0.526em, cap 0.72em; weights 200 to 800). Roles: caption 11/16, label 12/16, body 13/18 and 14/20, chat 15/22, headings 17/24, 22/28 and 26/32 (tracking -0.008em to -0.015em); body tracking 0. Weights 400, 500 and 600, graded at runtime per platform (regular 420 to 425 on macOS). Features "case" and "calt".
- **Shape and motion.** Radii 6, 8, 10, 14, 16, 18 and pill. Menus 16 with 32px rows at 10, 6px apart; bubbles 18; tooltips 6 with a 0.5px edge. Durations 50 to 300ms, drawers 500; easing `cubic-bezier(.2, 0, 0, 1)`, arrivals `cubic-bezier(.22, 1, .36, 1)`, drawers `cubic-bezier(.32, .72, 0, 1)`.
- **Composer.** Send is solid ink with the page's colour on it; attach is the secondary fill with a 0.5px inset edge; the toolbar is the window's colour fading out over content. New chat is a full stage around the message box.

Taken, in every theme and both appearances (each theme keeps its own colours and cuts its layers from these seeds): the four solid layers and the one-ink ladders; no shadows in dark and the reference's soft ones in light; the type roles and graded weights (Geist stays, being the same studio's face with the same proportions; Linux takes heavier grades, since it draws text at twice its size and lets the compositor scale it); the radii; the flat open row; the message box at 18 with the faint disabled Send; the header with no line over a fade; the sent message as a bubble at 18. Not taken: the accent blue (each theme keeps its own mark), its typeface (not licensed to us), bubbles around agents' replies (answers run the column), avatars in the chat list.
