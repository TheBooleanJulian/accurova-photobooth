import { Link } from 'react-router-dom';

/**
 * Cloudflare dashboard link to the photo bucket. `:account` makes the dashboard
 * pick (or ask for) the signed-in account, so no account id is kept in this
 * public repository.
 */
const BUCKET_URL = 'https://dash.cloudflare.com/?to=/:account/r2/default/buckets/accurova-photobooth';

const card = 'flex min-h-16 items-center justify-between gap-4 rounded-xl border bg-panel px-5 text-lg';

/** Operator index for /admin. Protect /admin* with Cloudflare Access (docs/DEPLOYMENT.md §5). */
export function AdminPage() {
  return (
    <main className="mx-auto flex min-h-full max-w-2xl flex-col gap-8 px-6 py-12">
      <header>
        <Link to="/" className="text-sm text-muted underline-offset-4 hover:underline">
          ← Photobooth
        </Link>
        <h1 className="mt-1 text-4xl font-semibold">Admin</h1>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm tracking-widest text-muted uppercase">Booth tools</h2>
        <Link to="/admin/diagnostics" className={`${card} border-line`}>
          <span>Camera diagnostics</span>
          <span className="font-mono text-sm text-muted">/admin/diagnostics</span>
        </Link>
        <Link to="/admin/compose" className={`${card} border-line`}>
          <span>Composite preview</span>
          <span className="font-mono text-sm text-muted">/admin/compose</span>
        </Link>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm tracking-widest text-muted uppercase">Photos</h2>
        <a href={BUCKET_URL} target="_blank" rel="noopener noreferrer" className={`${card} border-accent/60`}>
          <span>Photo bucket (Cloudflare R2) ↗</span>
          <span className="font-mono text-sm text-muted">accurova-photobooth</span>
        </a>
        <p className="text-sm text-muted">
          Publicity copies are in <span className="font-mono">publicity/&lt;date&gt;/</span>; visitors’ 24-hour download
          copies are in <span className="font-mono">results/</span>. Sign in with the Accurova Cloudflare account. For a
          removal request, see docs/PRIVACY.md.
        </p>
      </section>
    </main>
  );
}
