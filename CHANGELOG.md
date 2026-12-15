# Changelog

All notable changes to `n8n-nodes-sudomock` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.19.1] - 2026-12-15

### Changed

- **Photo Mockup: Delete** answers with
  `message: "Photo mockup deleted successfully"`. The other returned fields are
  unchanged.

### Development

- `npm run lint` runs `n8n-node lint` with the default lint config from
  `@n8n/node-cli`, the same rules n8n applies when it reviews community nodes.

## [0.19.0] - 2026-12-15

### Changed

- New SudoMock nodes use node version 3. Optional settings that sat at the top
  level move into a collection under the required fields: **Additional
  Options** on Photo Mockup: Create, List and Render, PSD Mockup: Upload PSD
  and Render, and Get Job; the existing **Options** on Fix Seams (Idempotency
  Key, Wait for Result, Poll Timeout); **Video Options** on Render Video
  (Webhook URL, Wait for Completion, Poll Timeout); **Additional Fields** on
  Webhook: Create Endpoint (Description, Events); and **Update Fields** on
  Webhook: Update Endpoint (Events).
- **PSD Mockup: Render** in version 3 takes **Text Layers** and **Hidden
  Layers** as rows under Additional Options instead of JSON. A text layer row
  takes the layer UUID, Text or Segments, and Color, Fit, Font, Font Size,
  Stroke Colors and Vertical Align.
- Source Type, Input Mode, Delete By, Event Naming and License Confirmed are
  marked required. Each always holds a value, so saved workflows run as before.
- Workflows saved with node versions 1 and 2 keep these fields at the top
  level, and the JSON inputs, and send the same requests as before. To use the
  new layout, add a new SudoMock node.

### Fixed

- Parameter descriptions write ID in capitals.

## [0.18.2] - 2026-12-15

### Changed

- Width and Height descriptions on saved print area placement explain how a box at the design's own proportions behaves.

## [0.18.1] - 2026-11-11

### Changed

- Wording in some parameter descriptions and README sections.

## [0.18.0] - 2026-11-06

### Added

- **Check Seams** on the Image resource checks whether copies of a pattern
  tile meet without a visible line when it repeats, and where a line appears.
  It takes an image URL or Base64 image and an optional **Crop Aspect**. Seam
  check: free.
- **Fix Seams** on the Image resource takes the same fields and makes the tile
  repeat without a visible line, keeping its size. **Wait for Result** polls
  the fix and returns the finished job with `result_url`, `alternative_url`,
  `result_status` and `changes`. Seam fix: 60 credits, refunded if the fix
  fails.
- **Fix Seams** sends an `Idempotency-Key`: the optional **Idempotency Key**
  field, or one made for the execution, which the node keeps when it retries.
  A retry with the same key returns the same job and is not charged again.
- **List Jobs** filters by the `seam_fix` kind, and webhook endpoints and the
  trigger offer `seam_fix.succeeded` and `seam_fix.failed`.

## [0.17.2] - 2026-11-03

### Changed

- Background removal is documented at 5 credits per image, on the **Remove
  Background** operation and on the per-artwork **Remove Background** toggle
  of both render operations (5 credits per artwork).

## [0.17.1] - 2026-10-31

### Changed

- The node and credential icon SVGs name their root layer `layer_1`. The
  icons look the same.

## [0.17.0] - 2026-10-24

### Added

- **PSD Mockup: Render** and **Photo Mockup: Render** take **Tile Spacing**
  beside **Tile**: the gap between tiles, from 0 to 100 percent of the tile
  size, so that percent of the tile width lies between columns and of its
  height between rows. It is used only when Tile is on, and 0 is not sent.
- **Render Video** takes **Custom Width**, **Custom Height**, **Position
  Top**, **Position Left**, **Tile** and **Tile Spacing** under a smart
  object's **Additional Options**, the same fields as **PSD Mockup: Render**.
  A field left empty is not sent, so a saved workflow sends the same request
  as before.
- **Photo Mockup: Set Print Areas** takes a **Print Area ID** on each area. An
  area that carries the id of one of the mockup's print areas keeps that id;
  an area without one gets a new id.

## [0.16.0] - 2026-10-23

### Added

- **PSD Mockup: Render** takes **Tile** under Additional Options: the artwork
  repeats as a pattern across the whole smart object. **Custom Width** and
  **Custom Height** are one tile, **Fit Mode** places the artwork inside each
  tile, and **Position Top** and **Position Left** set where the grid starts.
  A tile needs a size.
- **Photo Mockup: Render** takes **Tile** in the placement of a saved print
  area and of a surface: the sizing you set is one tile. It is sent only when
  it is on.

## [0.15.1] - 2026-10-08

### Fixed

- **Position Top** and **Position Left** under Additional Options on **PSD
  Mockup: Render** send 0, which puts the artwork against that edge. A 0 used
  to be left out of the request, so the artwork kept its default placement.
  Both fields now start empty when you add them, and an empty field is not
  sent. A workflow saved with 0 in either field sends it from this version on;
  clear the field to keep the earlier placement.

## [0.15.0] - 2026-10-06

### Added

- **PSD Mockup: Render** takes **PSD's Own Size and Resolution** under Export
  Options. When it is on, the render comes out at the template's own width,
  with the height following its proportions, and the file carries the
  resolution the PSD was saved with unless DPI is set. It is sent as
  `image_size` `original` in place of **Image Size (Width)**. A template
  uploaded before this option existed needs to be uploaded again to use it. A
  workflow that leaves it off sends the same request as before.

## [0.14.0] - 2026-10-06

### Added

- **PSD Mockup: Get Layers** lists every layer of a PSD mockup, nested the way
  Photoshop's Layers panel shows them and front-most first, with each layer's
  `uuid`, `name`, `kind`, `visible` and `children`. A smart object whose
  contents hold layers you can fill lists those layers as its children. An
  artboard has `kind` `artboard`, and its own layers are listed right before
  it at the top level. It reuses the **Mockup UUID** field of **PSD Mockup:
  Get** and costs no credits. New nodes group it under PSD Mockup, so the
  node now has 34 operations.
- **PSD Mockup: Render** takes **Hidden Layers**, a JSON array of up to 50
  layer UUIDs to leave out of the render, as **PSD Mockup: Get Layers** lists
  them, including the layers inside a smart object. Hiding a group hides every
  layer inside it, and a layer hidden inside a smart object is hidden in every
  copy of it. It is sent as `hidden_layers` and works without smart objects or
  text layers. A workflow that leaves it empty sends the same request as
  before.

### Fixed

- **Remove Background** describes its result as a public PNG URL that stays
  available for 7 days, which is what the API has returned since 2026-08-13.
  The description and README had called it a signed URL.

## [0.13.0] - 2026-09-30

### Changed

- New SudoMock nodes use node version 2, with a Resource selector grouping the
  33 existing operations into Account, Artwork, Font, Image, Job, Photo Mockup,
  PSD Mockup, Video, and Webhook. Operation values, parameter names, request
  paths, and execution behavior are unchanged.
- Existing workflows retain node version 1 and its original Operation selector.
  No resource value is added to those nodes, so loading a saved workflow does
  not hide or discard its configured parameters. To use the grouped selector,
  add a new SudoMock node and choose its resource; changing a workflow JSON's
  `typeVersion` alone is not a supported migration.

### Fixed

- Added a dark-mode SVG icon and explicit light/dark icon mappings to both
  SudoMock and SudoMock Trigger.
- Translated the trigger's AI-tool compatibility comment into English. The
  trigger remains excluded from the AI tool picker; the regular node remains
  usable as a tool.
- Added the missing final period to the Legacy webhook event-naming help text.

## [0.12.1] - 2026-09-24

### Fixed

- README links to the API reference and to webhook signature verification now
  point at the current documentation pages. The earlier `/docs/api` address
  returned 404. No change to the node itself.

## [0.12.0] - 2026-09-19

### Changed

- The node calls the two mockup families on their own paths:
  `/api/v1/photo-mockups` for Photo Mockup: Create / Get / List / Set Print
  Areas / Render / Delete, and `/api/v1/psd-mockups` for PSD Mockup: List /
  Get / Update / Delete. The earlier paths (`/api/v1/sudoai/2d-mockups` and
  `/api/v1/mockups`) are still served by the API, so nothing built against
  them stops working; this package simply no longer sends them.
- **Get Job kind.** A photo mockup created or rendered asynchronously through
  this version reports `kind: photo_mockup_create` / `photo_mockup_render`,
  where earlier versions reported `2d_create` / `2d_render`. A workflow that
  compares `$json.kind` against the old spellings after Get Job should compare
  against the new ones. List Jobs already accepts both spellings and returns
  the same jobs for either.
- The operation dropdown names the families. The six `2D: ...` entries read
  `Photo Mockup: Create / Delete / Get / List / Render / Set Print Areas`, and
  Upload PSD, List Mockups, Get Mockup, Update Mockup, Delete Mockup and
  Render Mockup read `PSD Mockup: Upload / List / Get / Update / Delete /
  Render`. Operation values and parameter names are unchanged, so a saved
  workflow opens on the same operation with the same fields and keeps running
  without edits. Photo Mockup: Delete now answers with
  `message: "Photo mockup deleted successfully"`.

## [0.11.0] - 2026-09-18

### Added

- The five Photo Mockups event names (`photo_mockup.ready`,
  `photo_mockup.rejected`, `photo_mockup.failed`,
  `photo_mockup_render.succeeded`, `photo_mockup_render.failed`) can be
  selected in the SudoMock Trigger, in Webhook: Create/Update Endpoint and in
  the delivery/event feed filters, next to the legacy `2d_mockup.*` and
  `2d_render.*` names.
- **Event Naming** on Webhook: Create Endpoint (`current`, the default, or
  `legacy`). It pins which spelling of the five Photo Mockups events the
  endpoint receives, and the payload `kind` follows the pin. The node now
  sends the pin explicitly on every create; a workflow saved before this
  option existed sends `current`, which is what the API already gave it.
- **Event Naming** under Update Fields on Webhook: Update Endpoint, to re-pin
  an existing endpoint to `current` or `legacy` once its receiver is ready
  for the other spelling. An update that leaves the field out does not touch
  the pin.
- **List Jobs** accepts the Photo Mockups job kinds `photo_mockup_create` and
  `photo_mockup_render` in its Kind filter, next to `2d_create` and
  `2d_render`. A Photo Mockup kind and its 2D spelling name the same jobs:
  filtering by either returns both.

### Changed

- The SudoMock Trigger registers its webhook endpoint with
  `event_naming: current`, so the deliveries it receives carry the Photo
  Mockups names: `type` is `photo_mockup.ready` instead of `2d_mockup.ready`,
  `photo_mockup_render.succeeded` instead of `2d_render.succeeded`, and the
  payload `kind` is `photo_mockup_create` / `photo_mockup_render` instead of
  `2d_create` / `2d_render`. This applies when the trigger creates a new
  endpoint (a new trigger node, or one whose endpoint was deleted and
  re-created on activation). An endpoint created by an earlier version keeps
  its legacy pin and keeps delivering the old names until it is re-created.
  Workflows that compare `$json.type` or `$json.kind` against the old
  spellings should compare against the new ones once the trigger's endpoint
  has been re-created.

## [0.10.1] - 2026-08-20

### Fixed

- Removed `usableAsTool` from the SudoMock Trigger node description. Trigger
  nodes cannot be invoked as AI tools, and the flag polluted the tool picker
  (n8n verification review feedback on 0.10.0). The regular SudoMock node keeps
  the flag; only the trigger lost it.

## [0.10.0] - 2026-08-19

### Changed (BREAKING)
- The three fit modes are now spelled the same way everywhere: `fill`, `fit`
  and `crop`, with the node's own labels reading Fill, Fit and Crop. Before
  this the label and the value could disagree: a Fill button in the editor
  sends `cover`, which keeps proportions and crops, while this node's Fill
  sent `fill`, which does not keep them. No error was returned and no warning
  shown, only a squashed design, and in print on demand that can reach a
  physical print.
- `contain` and `cover` are the older names for `fit` and `crop`. The API
  still accepts them and will keep accepting them, so a workflow saved before
  this release keeps rendering exactly as it did. Only the words this node
  writes have changed.


## [0.9.0] - 2026-08-19

### Changed (BREAKING)
- The fit mode whose value is `fill` is now labelled **Stretch**, not Fill. The
  same word meant the opposite thing in two places: in the Studio and the
  dashboard editor a Fill button sends `cover`, which keeps proportions and
  crops the overflow, while here it sent `fill`, which does not keep them. No
  error was returned and no warning shown, only a squashed design, and in print
  on demand that can reach a physical print. The values are unchanged, only the
  label. `cover` is also no longer described with the verb "fill", which had
  been joining the two ideas this rename exists to separate.
- Placement is split by target kind. A surface target takes Coverage, or an
  explicit Width and Height pair. A print area target takes Fit, or an explicit
  Width and Height pair. Sending a percentage to a print area, or a fit to a
  surface, is answered by the API with a 422, so the two sets of dials now
  appear only under the target they belong to.
- Coverage and Fit no longer carry a client-side default onto the wire. Every
  render this node produced used to travel with `coverage: 70` and
  `fit: "contain"` whether or not anyone had asked for them, which silently
  sized artwork nobody had sized. What is not filled in is not sent, and the
  endpoint's own default applies.
- A render with no placement now covers the whole print area rather than 70
  percent of it. This is the intended growth, not a regression.
- The Target Type value `fullSurface` is renamed to `surface`. Workflows saved
  before this release still hold the old value and keep working: it is accepted
  on read and never written again. Dropping it would not have failed loudly, it
  would have sent those workflows down the print-area branch and rendered the
  wrong target while reporting success.
- A percentage left behind on a print area by an older workflow is dropped
  rather than forwarded. Its author has no control left to remove it through,
  so forwarding it would earn a 422 they could not trace to a field they can no
  longer see.
- `surfaces[]` in a mockup response holds one entry per printable product, not
  only the ones covering a whole object. A product can carry both a surface and
  saved print areas, and they are separate render targets.

### Removed (BREAKING)
- `surfaces[].coverage` is gone from the API. It was always the fixed string
  `"full"`, so it stated nothing a caller could act on while reading exactly
  like a dial they could turn.


### Fixed
- The account-monitoring recipe told integrators to alert on `credits_remaining`
  alone. An account paying as it goes has no monthly allowance, so it reports
  `credits_limit: 0` and `credits_remaining: 0` permanently and those numbers
  never reset. A funded account therefore raised that alert forever. The recipe
  now branches on how the account is actually funded and watches
  `prepaid_balance` when there is no allowance.

### Changed
- The documented **Get Account Info** response now matches what the API returns:
  `subscription.plan` is a slug string with `tier` beside it, not a nested
  object, and `usage` includes `prepaid_balance` and `prepaid_balance_currency`.
  A second example shows the funded account whose credit fields are all zero.

The node itself returns the account response unchanged, so the new fields were
already reaching workflows; only the documentation had to catch up.
