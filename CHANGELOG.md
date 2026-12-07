# Changelog

All notable changes to this project are documented here. Versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Sample entries `ac-3`, `ec-3`, `ac-4`, `Opus`, `fLaC`, MPEG-H, DTS, PCM, ALAC, Dolby Vision, VVC, `stpp` and `wvtt`, so their child boxes are decoded
- Configuration boxes `dac3`, `dec3` (Dolby Atmos JOC flag), `dac4`, `dfLa`, `mhaC`, `dvcC`/`dvvC`/`dvwC` and `vvcC`
- Sample entry extensions `btrt`, `pasp`, `clap`, `colr`, `clli`, `mdcv` and `chnl`, with hex field maps for the fixed-size ones
- Readable names for colour primaries, transfer (PQ/HLG), matrix, AC-3 channel modes, sample rates and bitrates
- Codec strings for AC-4, Dolby Vision, VVC and MPEG-H
- Sample groups: `sgpd` with decoded `seig`, `roll`/`prol`, `sap `, `rap `, `tele`, `drap` and `sync` entries, and `sbgp`
- Groups column in the `trun` sample table, resolving fragment-local and init (`stbl`) descriptions and the `sgpd` v2 default
- Warnings for `sbgp` sample totals that differ from the truns and for dangling fragment-local group indexes
- `seig` KIDs (key rotation) take part in the DRM tab's segment KID check
- DASH segment-format checks (ISO/IEC 23009-1 6.3.4, 6.3.5.2–6.3.5.5, 6.3.2.1) with the clause in each warning
- `stsc`, `stco`/`co64`, `stsz` and `stz2` readers
- Filter keywords `dash` (DASH warnings) and `lmsg` (last segment)
- **Manifest** view: captured DASH MPDs (detected by their `MPD` root element) with refresh history, main attributes, an element outline linked to the syntax-highlighted source, and well-formedness errors with their line
- **Save all** includes the captured MPD versions under `mpd/<host>/`
- **Report** view: all findings from MPDs and segments in one list, grouped by rule with severity, clause, rule id and count; clicking an occurrence opens the segment box or MPD line
- Segment checks now have rule ids and severities (DASH segment-format rules are errors)
- DRM: EME calls are recorded without a reload. The hook is attached when DevTools opens and after every navigation; **Reload & capture EME** remains for a capture from the first page script

### Changed

- Renamed from "ISOBMFF Box Inspector" to **Media Stream Inspector**; the DevTools tab has the same name, and saved archives are named `media-stream-capture-<time>.zip`
- Opus and FLAC codec strings are now `opus` and `flac` (as their ISOBMFF bindings specify) instead of the sample entry type
- Boxes are parsed with `@svta/cml-iso-bmff` 2.1.0. Field names follow the library (`channelCount`, `sampleRate`, `horizResolution`, …), `reserved` fields are gone, `matrix`, `rate` and `volume` show their decoded values, and `sidx` references their decoded fields
- A box whose reader fails stays undecoded, with the error in the fields pane; the rest of the segment is still parsed
- The init diff also compares table entries (`elst`, `stts`, `sgpd`, `sbgp`, …)
- Segments are cleared when the page navigates or reloads; tick **Preserve log** to keep them
- Response bodies are only fetched for requests that can be a segment (not for images, fonts, scripts, stylesheets, documents or textual MIME types)
- The EME poll slows down while the page has no hook and stops while the panel is hidden
- Manifest: store-ready description and `minimum_chrome_version` 110

### Fixed

- Segments and license requests downloaded before the panel's tab was first selected were missed; capture now starts when DevTools opens

## [1.0.0] - 2026-11-04

First release.

### Segments

- Captures ISOBMFF/CMAF init and media segments by content sniffing, grouped by URL template, with codec strings per group
- Box tree, decoded fields and hex view with field ↔ byte highlighting; extra decoders for `senc`, `saiz`, `saio`, `avcC`, `hvcC`, `av1C`, `vpcC`, `esds`, `dOps`, and `pssh` / `tenc` with DRM system names and KIDs
- Structural and timing checks: mdat vs. `trun` sizes, missing `tfdt`, gaps and overlaps, CMAF chunk continuity, segments not starting on a sync sample
- Timeline with one lane per track, `emsg` markers, sync ticks, A/V offset and `prft` wall-clock time
- `trun` sample statistics and frame types read from `mdat` (AVC, HEVC, AV1)
- Init segment diff and **Save all** as a zip

### DRM / EME

- **Reload & capture EME** injects a hook that records every EME call, result and event
- Decodes init data (`cenc`, `keyids`, `webm`, `skd`), Widevine license requests, licenses and service certificates, PlayReady challenges and XMR licenses, ClearKey requests and JWK licenses, and FairPlay SPC headers
- Matches license messages to their network POST, with URL, status, headers and bodies
- Overview of granted configurations, sessions, key statuses (with Widevine track labels and security levels) and all KIDs with where they were seen; clicking a KID opens the segment box
- Checks for rejected calls, failed license requests, SOAP faults, non-usable key statuses, missing `update()`, `waitingforkey` without a usable key, missing robustness and segment KIDs without a key
- Sequence diagram (App · Browser/CDM · License server)
- `eme/eme-log.json` in **Save all**, limited to matched license exchanges with credential headers redacted

[1.0.0]: https://github.com/dsilhavy/isobmff-parser-chrome/releases/tag/v1.0.0
