# Heartchart market-data policy

A production provider must be permanently free for the exact endpoints, datasets,
features and audience Heartchart ships. Access must work without an account,
registration, API key, subscription, paid upgrade, commercial usage allowance,
per-user fee, exchange licence fee, trial, promotion, or paid RPC, gateway or
indexer. Reasonable technical rate and connection limits are acceptable.
The data must offer meaningful history and reliable ongoing updates.

Public endpoints and public blockchains do not confer public display rights.
Verify the applicable official terms for browser-direct access, public display,
redistribution, stored history, derived data, attribution and geographic
coverage. Limit the implementation to the rights actually established.
Approved delayed and daily sources must show their cadence. A single
observation stays a point on a reference series. Never infer OHLC, volume,
trade-side volume, funding, depth or missing observations.

Before writing an adapter:

1. Identify the exact official endpoints, datasets and controlling terms.
2. Verify authentication, registration, pricing and technical limits.
3. Confirm public display rights and identify conditions on storage,
   redistribution and analytics. Record mandatory credit and geographic limits.
4. Confirm meaningful history, ongoing updates and actual browser connectivity
   from a Heartchart origin without credentials or circumvention.
5. Record evidence, date, scope and verdict in [the audit](provider-audit.md).
6. Implement only approved scope. Add it explicitly to the production registry
   and test discovery, lookup, caches, restores and subscription boundaries.

Use one of six verdicts: Approved, Approved with compatible technical
restrictions, Technically incompatible, Commercially incompatible, Licensing
incompatible, or Unverified. Missing reliable official evidence means
Unverified and exclusion. Apply the same standard to existing providers.
Tests enforce the recorded admission decision and data behavior. Legal
eligibility depends on the official evidence and must be rechecked when the
terms, endpoint, audience or use changes.

Keep data access browser-direct wherever practical. Do not use public CORS
proxies, restricted endpoints, undocumented scraping, quota circumvention or
geographic bypass. A self-hosted gateway, node or indexer requires separate
approval and an assessment of licensing, hardware, storage, network and cost.
Preserve legacy identities and user-created records even when a source loses
admission. Legacy state must never grant admission.
