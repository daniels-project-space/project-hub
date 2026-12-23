import Link from "next/link";
import { ArrowLeft, LockKeyhole } from "lucide-react";
import { notFound } from "next/navigation";
import { privateLocalApp } from "@/lib/private-local-apps";
import { LocalLaunch } from "./local-launch";

export default async function PrivateLocalAppPage({ params }: { params: Promise<{ app: string }> }) {
  const app = privateLocalApp((await params).app);
  if (!app) notFound();
  return <main className="mx-auto max-w-3xl px-5 py-12 sm:px-8">
    <Link href="/" className="inline-flex items-center gap-2 text-sm text-paper-dim hover:text-paper"><ArrowLeft className="h-4 w-4" aria-hidden="true" /> Project Hub</Link>
    <header className="mt-10 border-b border-rule-soft pb-6">
      <p className="text-xs font-mono uppercase text-amber">Private access not verified</p>
      <h1 className="mt-3 font-display text-3xl text-paper sm:text-4xl">{app.name}</h1>
      <p className="mt-3 max-w-2xl text-sm leading-6 text-paper-dim">{app.description}</p>
    </header>
    <section className="py-6" aria-labelledby="access-heading">
      <h2 id="access-heading" className="flex items-center gap-2 font-display text-xl"><LockKeyhole className="h-5 w-5" aria-hidden="true" /> Access status</h2>
      <p className="mt-3 text-sm leading-6 text-paper-dim">The private connection from this device has not been independently verified by Project Hub.</p>
      <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2"><div><dt className="text-paper-faint">VPS web listener</dt><dd className="mt-1 font-mono text-paper">{app.web}</dd></div><div><dt className="text-paper-faint">VPS database listener</dt><dd className="mt-1 font-mono text-paper">{app.database}</dd></div></dl>
      <p className="mt-5 text-sm leading-6 text-paper-dim">These are addresses on the VPS, not public links. On another device, loopback refers to that device. A private connection, separate sign-in and browser-to-database access must be verified before using either app remotely.</p>
      <p className="mt-5 text-sm leading-6 text-paper-dim">On this device, in the Project Hub repository, start the tunnel with a previously verified SSH hostname:</p>
      <pre className="mt-2 overflow-x-auto rounded-md border border-rule-soft p-3 text-xs text-paper"><code>node scripts/private-app-tunnel.mjs USER@VERIFIED_HOSTNAME</code></pre>
      <p className="mt-3 text-xs leading-5 text-paper-faint">The command requires a trusted host key and an existing SSH key or agent. It ignores SSH config aliases, uses port 22, and fails if a required local port cannot be forwarded. It does not verify authenticated sessions.</p>
      <LocalLaunch name={app.name} launchUrl={app.launchUrl} />
    </section>
  </main>;
}
