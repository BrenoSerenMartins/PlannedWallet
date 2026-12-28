# PlannedWallet identity and topbar

The desktop header uses three grid tracks: equal flexible side tracks around the navigation's intrinsic width. The brand sits on the left, navigation is centered against the header itself, and notifications/workspace controls sit on the right. Side controls are constrained to their available track. The mobile header uses two tracks and preserves the bottom navigation.

Desktop links pair existing Lucide destination icons with labels and a soft active surface. Keyboard focus retains an explicit 2px ring. At 1051–1199px, labels are hidden visually to keep controls from overflowing; accessible names and focus/hover tooltips remain available.

The PlannedWallet wordmark uses live text. `app/src/shared/brand.ts` supplies UI labels and download names. The owl wallet outline lives in `app/src/shared/branding/owl.ts`. BrandSymbol adds eye cutouts and the introduction blinks once when motion is allowed. Favicon, installation, notification and service worker assets use revision 5.

The public landing page combines a responsive wallet photo with a local savings simulation. The slider allocates part of a fictional monthly surplus to a pocket without reading or writing account data.

Technical namespaces now use `plannedwallet`: npm workspaces, package scripts/lockfile, browser state, application events, service-worker cache, backup payloads, runtime database role, migration-history schema, cron identity and local/hosting manifests. The local Supabase project label is PlannedWallet. Generic `wallet` SQL schema names remain domain vocabulary, not the former brand.

`202611040001_plannedwallet_identity.sql` renames the legacy runtime role and migration-history schema in place and recreates the retention job under its new name. The migration runner executes this idempotent bridge before checking applied versions so existing financial migrations are never replayed. Historical SQL also targets the new role for fresh installations. `db:setup` reapplies the same runtime secret (PostgreSQL may clear MD5 credentials on role rename), verifies the restricted role, and writes the new local connection URL. The user confirmed applying this migration.

Legacy identity strings remain only in transition readers/migration fixtures and in actual external URLs that have not yet been renamed. Browser preferences/workspace selection move to new keys before React initialization, including when an older service worker serves the HTML theme script. Backups tagged with the old format are normalized at validation; all new exports use `plannedwallet`. Hosted legacy runtime usernames are normalized in configuration without changing their password, database, host or query parameters.

The GitHub API was unreachable from the environment; the user confirmed renaming the repository to PlannedWallet. The Git remote and current documentation links now target that repository. The source directory is still mounted at its original path. Hosting manifests use new resource names, but updating a manifest is not proof that an existing external service has been renamed. Domain availability is not confirmed and no domain has been reserved.

`topbar.css` owns the lockup and header presentation. Route, privacy, theme, notification and financial behavior remain unchanged. Motion respects reduced-motion settings. The identity migration must be applied before deploying this version. Production compilation and lint validate the change; local browser execution remains blocked by the environment, so the responsive appearance still needs a browser pass.


Hosting configuration references: [Render Blueprint resource identity](https://render.com/docs/blueprint-spec) and [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/). Resource names and resource IDs are separate; a configuration-file rename does not confirm that a live resource was renamed.
