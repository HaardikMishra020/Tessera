# 0007. Google Sheets connector reads a pasted link via service account or public link

Status: Accepted, 2026-12-18

## Context

An OAuth consent flow is the heaviest part of a Google Sheets integration for both the user and the team. The product owner wants a user to share a sheet and paste its link, with the platform reading it from there.

## Decision

The Google Sheets connector accepts a pasted spreadsheet link and operates in one of two modes chosen by the connection test:

1. **Service account share (recommended).** The user shares the sheet as Viewer with the platform's service account email. Tessera reads it through the Sheets API with service-account credentials, lists tabs for stream discovery and uses Drive modified time for cheap change detection. The sheet stays private.
2. **Anyone with the link.** If the sheet is open to anyone with the link, Tessera reads it with an API key, falling back to the per-tab CSV export URL. The UI warns that the data is reachable by anyone who has the URL.

OAuth is a later addition for organisations that cannot share outside their Google Workspace domain. The connector interface is identical in all three modes; only the credential type differs.

## Consequences

- Zero-friction onboarding for the common case.
- Per-tenant rate limiting is required because Sheets API quota is per Google Cloud project.
- Large sheets are read in ranges, not one call.
- The service account email is a platform setting surfaced in the connector setup screen.
