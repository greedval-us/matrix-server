# Server layer responsibilities

`config.mts` composes access, gRPC and search settings. Configuration and startup
share the module registry. `core/environment.mts` handles numeric limits and file
secrets. Key whitespace is trimmed. Password files retain spaces and lose only
the final line ending.

`application.mts` assembles infrastructure, authorization, audit and registered
modules. `core/rpc.mts` is the gRPC boundary: it authorizes each request and maps
application failures to public responses. Unexpected failures use generic messages;
dependency details do not become public responses. Existing access-key attribution
remains part of that boundary. A cancelled unary call records one cancellation
even if its handler finishes later. This status describes the RPC. A database
write already in progress may still commit.

`modules/search/search.mts` owns query construction, index status, streaming
and concurrency limits. It takes a request and an optional AbortSignal
and yields results through an async iterator. It does not write to a gRPC call or
perform authorization. Iteration completion, failure or early return releases the
capacity reservation.

`searchPlan.mts` selects the query, page size and shard strategy. `SearchService`
reserves capacity and owns the completion audit. `searchFrames.mts` emits source
metadata and data rows, checking for cancellation after lookups and yields.
Each stream has its own `SearchSources` and `SearchSuggestions`. Source metadata
is read in batches for new tables. Live descriptions apply only when the table
identity matches the published catalog. If MySQL is unavailable, the stream
continues with published descriptions. Field labels travel on the first source.
Suggestions exclude the requested values and retain up to 50 distinct pairs.

`SearchProgress` tracks one stream. A regular search requires a complete index,
confirmation from every engine page and a returned count matching the first
page's total. Later scroll totals can decrease. Sharded searches validate each
batch inside the engine adapter. Final metadata and audit use the same outcome.
A partial stream never confirms that a query found no matches.

`core/streams.mts` owns transport writes, backpressure, stream completion and
cancellation. Search, catalogue and record downloads reuse this boundary. Closing,
cancelling or failing a stream wakes pending drain waits and removes temporary
listeners. Producers receive cancellation and close their resources when iteration
ends. The legacy `MatrixSearchService` export remains a compatibility adapter.

Repositories and infrastructure own storage and dependency access. Record metadata
transactions and attachment cleanup retain their existing confirmed/uncertain-commit
rules; transport refactoring does not move transaction decisions into gRPC handlers.

`OperationalRepository` in `infrastructure/mysql/repository.mts` handles SQL for
workspace resources, search metadata and audit logs. `resourcePolicy.mts` checks
resource names, IDs and writable fields. `core/unsigned.mts` checks canonical decimal
strings across HTTP, records, workspace and access keys. Counters allow zero,
identities start at one and catalog IDs fit in 32 bits. A missing count row is a dependency
failure. An empty table returns a count of zero.

`DeviceAccessRepository` remains the entry point for the gRPC server, web admin
and access key CLI. It owns key management and delegates device authorization
to `DeviceAuthorization`, which owns the connection and transaction for one claim.
`AccessLogReader` and `AccessAnalytics` receive a query executor and share the
filter validation in `access-policy.mts`. The typed mapper in `access-metrics.mts`
converts MySQL aggregate values, preserves string IDs and distinguishes a
missing summary row from an empty period with zero counts.

Within `node/modules/records`, `ControlRepository` coordinates mutations and
retains the public repository API. `RecordReader` builds list and detail queries
and maps database rows. `RecordDatabase.select` checks that the driver returned
an array of row objects. `recordSql` holds shared SQL identifier and identity
helpers. `RecordWriter` builds parameterized inserts, updates,
deletes and attachment replacements from validated input. Locked reads and
their writes share the caller's transaction connection. `RecordDatabase`
translates MySQL errors, checks write responses and owns commit, rollback and
the evidence required before removing staged attachments. If returning a
connection to the pool fails, the connection is discarded and the original
transaction outcome is preserved.

`RecordsService` adapts incoming gRPC calls to `RecordAttachments` and delegates
outgoing flow control to `sendStream`. The attachment workflow takes an
`AttachmentRepository`, an `AttachmentStorage` and a warning callback. It checks
ownership before opening a file. Cancellation during lookup prevents the open,
and cancellation during open releases the source without sending a header.
A cancelled upload discards staged files before metadata publication. Once a
write has started, only a confirmed rollback permits discarding the files.
The records module uses the shared application error codes. The RPC boundary
exposes conflict messages only for application errors and drops internal fields.

`ControlFileStore` implements `AttachmentStorage`. It creates an `UploadBatch`
per call. Each batch checks headers, accounts for byte and file limits and
tracks its own temporary and completed files. A cancelled or failed batch can
clean up its paths even while another upload uses the same directory.

The records table can request attachment counts via `ListRecords.omit_files`.
`ListFiles` reads metadata for one record using the same authorization boundary.
See [control-records.md](control-records.md) for compatibility details.

The web admin entry point in `node/web-admin/public/admin.ts` owns the session,
navigation and links between views. It injects authenticated requests into
`access.ts` for keys and logs, `catalog.ts` for editing and imports,
`fieldLabels.ts` for search labels and `analytics.ts` for analytics and CSV.
The access controller delegates key actions to `accessDialogs.ts` and log
pagination to `accessJournal.ts`. The catalog and field labels use
`pagedList.ts` for search, page selection, focus restoration and cancellation.
Catalog form validation lives in `catalogForm.ts`. The analytics controller
delegates rendering to `analyticsView.ts` and CSV generation to `analyticsCsv.ts`.
Logout aborts the session before resetting the views. Shared DOM helpers and formatters live in
`presentation.ts`. Register browser modules in the static asset map in
`node/web-admin/app.mts`. The architecture tests check imports in core,
application modules, infrastructure and browser code. Modules receive repositories
through injection and cannot import infrastructure or the MySQL driver.

The application injects the workspace and catalog interfaces from
`modules/context.mts`. The MySQL adapter delegates to `WorkspaceRows`,
`CatalogReader` and `OperationalLog`. Device authorization, log reads and
analytics have separate adapters. The records module declares its own
`RecordPool` and `RecordConnection` interfaces in `recordDatabase.mts`.

The admin HTTP layer centralizes request validation and error mapping in
`http.mts`. Catalog routes and upload serialization live in `catalogRoutes.mts`.
The upload reader checks the manifest and supplies bounded byte streams to
`uploadRecords.mts`, which tracks file framing separately from string escaping and
nesting within a record. It validates UTF-8 and JSON before yielding the original text. `accessRoutes.mts`
handles keys, logs and analytics after session validation. The analytics
projection in `analytics.mts` selects fields for public responses.

`modules/releases/publish.mts` checks target and version policy under an exclusive
publication lock. `publicationFiles.mts` stages and syncs files before linking an
immutable artifact and replacing the manifest. The serialized manifest must fit
the same 64 KiB limit used by the reader. Publication, verification and downloads
share the chunk reader in `releaseContent.mts`.

The Manticore client manages transport, timeouts and pagination.
`manticoreResponse.mts` validates search responses, preserves large document IDs
and checks completeness before SQL results reach the search pipeline.

Node.js 24 runs the server's erasable TypeScript directly. Run `npm run typecheck`
to regenerate type-only protobuf bindings in `.cache/proto` and strictly check
all application modules, scripts, TypeScript tests and their fixtures. Node executes
the tests with type stripping, so CI runs both the compiler and the test suite. The browser needs a separate build.
`npm run build:admin` emits browser modules to `build/admin`, preserving
the public JavaScript URLs. Both the admin Docker image and `npm test`
include this build step.
Use `npm test` for server regression checks, including local gRPC/HTTP fixtures.
The Python indexer tests are separate. These tests do not replace validation against
a deployed MySQL/Manticore environment. Publication boundaries and local Git hooks
are described in [publication.md](publication.md).
