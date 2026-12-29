# ADR 0012: Group avatars stored inline in group.json

Date: 2026-12-29 (feature shipped v2.38.0; size tiers and migration v2.40.9)
Status: Accepted

## Context

A group needs a face in the sidebar and the group header. The photo has to reach every member, including members who joined through the file Picker and hold grants on the group's files but not on any folder of the creator's — under `drive.file`, a member's app cannot see the creator's folders at all, only the files it picked.

The obvious homes do not work. A separate image file inside the group folder would have to join the required join set — every existing member's grant predates it, so the photo would be invisible or force a re-pick — and would add a file every surface that enumerates the folder (poll, snapshot, flush) must learn to carry. An external URL (a Drive sharing link, a hosted image) makes a member-writable file able to point every member's app at an arbitrary address: tracking, hotlink rot, and a rendering surface the app does not control.

## Decision

The group photo is stored **inline in `group.json`**, as a data URL produced by the shared crop pipeline (`js/avatar-crop.js`):

- `setGroupAvatar` is creator-only, like the rename, and follows its shape: validate, refresh the standing `group.json` from Drive and adopt it wholesale, re-apply only the avatar, save, mirror onto the local `groups` row (the poll mirrors a remote change onto the row the same way). The refresh-before-write mechanics are ADR 0005's 2026-12-29 amendment, not restated here. `null` clears the photo.
- Because `group.json` is remote content for every member — any member can write the file in Drive directly — the data-URL allowlist in `js/sharing-interface.js` is the trust boundary, in two tiers. Setters enforce `isGroupAvatarDataUrl`: the `data:image/jpeg;base64,` prefix, strict base64, at most **40,000 characters**. Renderers accept `isRenderableGroupAvatarDataUrl`, up to the legacy ceiling of **150,000 characters**, so a photo stored under the earlier 384×384 limits keeps showing instead of vanishing. Anything beyond either tier is no avatar: a crafted `group.json` can never point a member's app at an external URL or an SVG.
- New photos are cropped at 192×192, JPEG q0.7. A legacy oversized photo is migrated down by the **creator's** client only — on group load, or when a poll brings the oversized value into memory — downscaled and saved back through `setGroupAvatar`. It is best-effort: any failure leaves the legacy photo working, it is attempted once per value per session, and a member's client never attempts the write.
- The header avatar is the creator's edit entry point (a preview modal with upload/remove); everyone else sees the plain image, and the sidebar row shows the photo in place of the generic icon.

## Consequences

- Positive: the photo travels with the file every member already holds a grant on — no new file, no join-set change, no re-pick, and the offline snapshot carries it by construction.
- Positive: the trust boundary is one pure predicate pair in the interface module, testable without a browser, and the two tiers let the size policy tighten without breaking photos already in the wild.
- Negative: the photo is re-downloaded and re-uploaded with every `group.json` write, so its size is a tax on the roster's most-written file — the reason the setter cap exists at all, and why the crop shrank from 384×384 to 192×192.
- Negative: migration writes are one more creator-side write to `group.json`; they ride the ordinary setter path (refresh-before-write included) and retire themselves once the stored value satisfies the limits, but a creator with many legacy groups pays one extra write per group on first load.
- Neutral: birthday photos are a different pipeline (personal data; they adopted the same 192×192 crop and a load-time migration in v2.40.11) and are not covered by the allowlist — they are the user's own data, not remote content.

## Amendment — 2026-12-29: the migration's write is conditional

An external audit of the squash that carried the migration found the stale-write race the refresh-before-write does not cover: the refresh protects the roster, but the setter then applied the migration's downscaled value unconditionally, so an avatar the creator set from another tab *during* the downscale was overwritten by the downscaled legacy photo. `setGroupAvatar` now takes `opts.expectedAvatar` (the migration passes the exact value it downscaled): after the refresh, a standing avatar different from it aborts the write — nothing is uploaded, nothing is thrown, and the group is returned as refreshed. The newer avatar wins; if it is itself oversized it becomes its own migration candidate on the next load/poll trigger, because the attempts record names the value that was shrunk, never the one that replaced it. The same conditional-write rule was applied to the birthday migration (a live re-read plus an update conditioned on the shrunk value) and recorded as a general rule in AGENTS §4. The UI's own set/clear calls pass no expectation and are unchanged.

## Alternatives considered

- A separate image file in the group folder — rejected: it would have to join the required file set every grant was issued against, and every folder-enumerating surface would carry a special case forever.
- An external or Drive-shared URL — rejected: a member-writable file must not be able to aim every member's renderer at an arbitrary address.
- No photo (initials/icon for every group) — rejected: the sidebar is a list of near-identical rows without it, and the creator-only inline shape costs one field.
