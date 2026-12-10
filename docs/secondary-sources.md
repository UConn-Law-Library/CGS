# Secondary legal-source ingestion

Phase 7 adds two official, PDF-derived datasets without introducing a database or changing canonical statute chapters:

- the Connecticut Judicial Branch Mail-In Violations and Infractions Schedule;
- the Legislative Commissioners' Office Index to the General Statutes of Connecticut.

The extraction algorithms began with the proven parsers in the legacy repository. The migrated versions are now extraction-only modules. Acquisition, provenance, canonical statute resolution, sharding, reverse links, validation, and transactional publication belong to this repository.

## Source acquisition

Capture the current three index volumes and infractions schedule into a content-addressed staging directory:

```sh
npm run secondary:acquire -- --output .crawl/secondary/sources
```

TLS verification is required for production acquisition. Build the reviewed CGA bundle with `python -m crawler.cgs_crawler.tls`, then pass `--ca-bundle .crawl/ca-bundle.pem` or set `CGS_CA_BUNDLE`. See [authenticated acquisition](corpus-refresh.md#authenticated-cga-acquisition). Judicial Branch verification remains enabled independently. Downloads retry with backoff and fail if authentication or acquisition fails.

The standalone refresh pins `ubuntu-24.04` and uses system curl for the Judicial PDF. CGA discovery and index acquisition continue to use the Python client. To reproduce the workflow with curl installed:

```sh
npm run secondary:acquire -- --output .crawl/secondary/sources --judicial-client curl --ca-bundle .crawl/ca-bundle.pem
```

The Judicial endpoint negotiated TLS 1.2 with `AES256-SHA256` in the [hosted-runner diagnostic](https://github.com/UConn-Law-Library/CGS/actions/runs/35741641573). Ubuntu system curl verified the certificate and downloaded the PDF from both official hosts; the Windows Server runner reset both connections. Changing the runner to Windows alone did not fix acquisition. Python's default TLS context excludes ciphers without forward secrecy, including this RSA key-exchange suite ([Python SSL documentation](https://docs.python.org/3.12/library/ssl.html#ssl.SSLContext)). This compatibility choice is limited to the public Judicial PDF client; it does not change system TLS policy or disable certificate checks. The older suite lacks forward secrecy and should be retired when the publisher supports a compatible modern suite.

The curl client requires TLS 1.2 or newer, verifies certificates, accepts only HTTPS URLs and redirects, ignores local curl configuration, and checks both the response content type and PDF signature before capture. It uses the same retries and official-host fallback as the default Python client. It does not fall back to insecure TLS or a previously captured PDF when the current download fails. `windows-curl` remains available for compatible Windows installations, but is not used on hosted Windows runners.

If the official endpoints are unavailable, a manually retrieved official PDF can still be supplied explicitly:

```sh
npm run secondary:acquire -- --output .crawl/secondary/sources --infractions-file <infractions.pdf>
```

Every captured PDF is stored by SHA-256. The URL manifest records its official URL, name, byte length, digest, capture time, and the LCO revision label. HTML error pages and other non-PDF responses fail closed.

## Canonical import

Import directly from the capture manifest:

```sh
npm run secondary:import -- \
  --sources .crawl/secondary/sources/manifest.json \
  --base public/data \
  --output .crawl/secondary/canonical \
  --generated-at 2026-07-14T00:00:00Z

npm run validate:secondary -- \
  --data .crawl/secondary/canonical \
  --base public/data
```

The import is transactional and binds every derived artifact to the exact canonical base manifest. A later statute refresh therefore requires a new resolution and review pass.

## Rebinding after statute changes

Refreshing statute links does not require downloading or parsing the PDFs again:

```sh
npm run secondary:rebind -- \
  --input public/data/secondary \
  --base .crawl/refresh/canonical \
  --output .crawl/refresh/canonical/secondary

npm run validate:secondary -- \
  --data .crawl/refresh/canonical/secondary \
  --base .crawl/refresh/canonical
```

Rebinding verifies the published artifact hashes and counts before rebuilding citation resolutions, title shards, reverse links, and the base-manifest binding. Printed text, integer-cent amounts, record IDs, heading order, source revisions, and source PDF hashes remain unchanged. Removed citations become unresolved; newly available citations acquire links. The output directory must be separate from the input. The corpus workflow validates the input and candidate, produces a secondary-link diff, and applies the secondary-source safety policy before creating its draft PR. A validation or policy failure still stops publication.

Monetary values are integer cents. A citation resolution is `exact`, `section-only`, `unresolved`, or `not-applicable`; the importer never trims or guesses its way to a statute. Resolved references contain a canonical reader link, while reverse-link shards let a statute page discover associated infractions and index entries without changing its chapter artifact.

Chart B is modeled separately from the row-oriented Chart A schedule. Each rule retains the printed authority, description, complete affected-statute prose, comments, source pages, and revision. Authority and affected citations are derived without expanding printed ranges; reverse links record whether a statute is the rule's `authority` or is `affected` by it.

## Artifact layout

```text
secondary/
  manifest.json
  infractions/
    manifest.json
    fee-rules.json
    title-14.json
    unresolved.json
  statutes-index/
    manifest.json
    a-01.json
    ...
  links/
    manifest.json
    title-14.json
```

Infractions are sharded by resolved title. The subject index is grouped by initial letter and split at a deterministic two-megabyte target without dividing a heading. Reverse links are sharded by title. All artifacts carry byte length and SHA-256 records in the root manifest.

## Production-scale validation record

The migrated pipeline has completed a full isolated run against the current official PDFs:

- 1,737 Chart A infractions;
- 1,725 resolved infractions;
- 10 Chart B fee rules, including the rule spanning source pages 75–76;
- 234 Chart B affected-statute references, all resolved against the canonical corpus;
- 5,652 index headings;
- 193,922 index entries;
- 166,777 statute references;
- 164,529 resolved statute references;
- 161 derived artifacts, with the largest shard approximately two megabytes.

The first reviewed artifacts are published under `public/data/secondary`; future candidates remain in ignored `.crawl` staging until legal-data review approves their replacement.

## Refresh review

Compare a reviewed snapshot with a candidate and apply the versioned safety policy:

```sh
npm run diff:secondary -- \
  --before <reviewed-secondary> \
  --after .crawl/secondary/canonical \
  --json .crawl/secondary/diff.json \
  --markdown .crawl/secondary/diff.md

npm run review:secondary -- \
  --report .crawl/secondary/diff.json \
  --policy config/secondary-refresh-policy.json \
  --summary .crawl/secondary/review.md
```

The gate rejects implausibly small datasets, excessive removals, any Chart B rule removal, and citation-resolution regressions below the configured floors. Passing the gate does not publish data automatically; the diff and legal-source changes still require human review. The first reviewed dataset is now published under `public/data/secondary`, establishing the baseline for future refresh diffs.

An index entry's ID includes its position under its heading, so one added or split entry gives every later entry there a new ID. The diff pairs those entries by heading, level, text, references, and cross-references, and reports them as **Renumbered**. They do not count toward the removal limit; an entry with no match does.

## Automated refresh runbook

The `Review secondary sources refresh` GitHub Actions workflow runs Wednesdays at 11:43 UTC and can also be dispatched from **Actions → Review secondary sources refresh → Run workflow**. It:

1. acquires the four official PDFs into a content-addressed snapshot;
2. parses and resolves a candidate against the published canonical corpus;
3. validates schemas, provenance, hashes, counts, links, and base identity;
4. compares the candidate with `public/data/secondary` and applies `config/secondary-refresh-policy.json`;
5. runs the complete project check and, only for meaningful passing changes, creates a draft data PR without writing to `main`.

To test workflow changes before merging, select the proposed branch and clear **Create a draft pull request**. This preview performs acquisition, import, validation, diffing, and the safety review without pushing a data branch or opening a PR. Publishing runs still require `main`; scheduled runs continue to publish draft PRs for meaningful passing changes.

Every run retains `secondary-refresh-review-*` reports for 30 days and `secondary-refresh-sources-*` PDFs for 14 days. An unchanged run creates no branch or PR. A policy failure creates no PR and requires review of the uploaded report; legitimate threshold changes belong in a separate policy PR.

The Judicial Branch source fails closed if a hosted runner cannot retrieve a verified PDF. Inspect `acquisition.log` and the partial source artifact, then use the documented local fallback with an official manually retrieved `infractions.pdf` and submit the resulting data as a normal reviewed PR. Never substitute an unofficial mirror or disable Judicial Branch TLS verification.

Only this standalone workflow acquires new secondary-source editions. Primary corpus refreshes rebind the already-published records offline against the candidate statutes and include the link-change report in their draft PR. An unavailable Judicial or LCO PDF therefore cannot block a statute refresh. Rebinding updates artifact generation times and the base binding; it does not represent a new PDF acquisition or change the recorded source revisions.

## Reader integration

The reviewed artifacts are published under `public/data/secondary`. A statute page loads its title-level reverse-link shard on demand, then retrieves only the referenced infraction, fee-rule, and subject-index artifacts. Chart B relationships are labeled as `Fee authority` or `Affected statute`; source dates and official publication links remain visible beside the derived records.

The hash route `#/index` opens the General Statutes index. Alphabetical browsing loads only the selected letter's shards. Search derives the relevant initial letter from the query, searches that letter in memory, and caps the rendered result set at 100. Large headings render 250 entries at a time. These boundaries preserve responsive GitHub Pages behavior without a server or database.

## Superseded editions

A source edition is the publisher's edition: the subject index's "revised to" date or the infractions schedule's effective date, together with the SHA-256 of its PDFs (`sourceEditionIdentity` in `scripts/lib/secondary-editions.mjs`, for example `2026-10-01-d9d37545`). Two different operations follow from that:

- **A link update.** `secondary:rebind` in the corpus refresh rebuilds resolutions, reverse links, and the base binding against new statutes. The printed records and PDFs are the same, so the edition is the same and nothing is archived. Rebinding the published records to the 2023 revision in a rehearsal changed 1,513 of the index's 169,467 resolved references and left both editions' identities unchanged.
- **A new edition.** When `Review secondary sources refresh` acquires a different publication, the **Retain sources and archive replaced editions** step (`scripts/archive-secondary-editions.mjs`) copies the outgoing source's published files, byte for byte with the statute links as they were resolved, to `public/data/editions/secondary/<kind>/<edition id>/` with an `edition.json` record, and the draft pull request has a **Secondary-source editions** section.

The record (`schemas/secondary-edition.schema.json`) has the publisher, name, official URL, revision or effective date, Chart B revision, counts, each source PDF's URL, size, and SHA-256, the edition that replaced it, the digest of every archived file, and the statute snapshot the links were resolved against (revision year, supplement years, base `generatedAt` and manifest SHA-256).

### Source PDFs

Source PDFs are kept by digest in `public/data/editions/secondary/sources/<sha256>.pdf`, published with the site so an archived edition can link its own PDF after the official URL moves on (the Judicial Branch reuses one URL for every schedule). The refresh keeps the PDFs of the editions it publishes; the first refresh after this change keeps the current editions' PDFs, even when nothing else changed. Editions acquired before that, including any archived before their PDFs were kept, record their digests and `"retained": false`, and the archive page says so.

### Reading an archived edition

`#/editions` lists the current and archived editions of each source. An archived schedule opens at `#/editions/infractions/<id>` and an archived index at `#/editions/index/<id>/<letter>`. Their statute links open the statute text they were resolved against: the current revision while it is still current, then its archived edition (`#/editions/<year>/t/…`) after a rollover. A citation that did not resolve is shown with "(not resolved)", and one whose statute edition is not archived with "(statute edition not archived)", rather than a link to different text. Current index and infractions lookup, statute pages' related records, and the offline download use only the current editions.

`npm run validate` checks every archived edition: its record, that each file matches its recorded digest, that the archived manifest still describes the recorded edition, that retained PDFs match their digests, and that every file in the source store is named by its digest. An archive is never replaced; a rerun with the same inputs is a no-op, and different bytes stop the run.

To roll back, revert the refresh's merge commit; that removes the archive and restores the earlier edition as current.
