"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";

export function LocalLaunch({ name, launchUrl }: { name: string; launchUrl: string }) {
  const [acknowledged, setAcknowledged] = useState(false);
  return <div className="mt-6 border-t border-rule-soft pt-5">
    <label className="flex items-start gap-3 text-sm leading-6 text-paper-dim">
      <input type="checkbox" className="mt-1" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />
      <span>I started the SSH tunnel on this device with a verified host key and it is still running. I understand another local process could occupy these ports if the tunnel stops.</span>
    </label>
    {acknowledged ? <a href={launchUrl} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-md border border-brass/40 px-4 py-2 text-sm text-paper hover:border-brass"><ExternalLink className="h-4 w-4" aria-hidden="true" /> Open {name} on this device</a> : <span className="mt-4 inline-flex min-h-11 items-center rounded-md border border-rule-soft px-4 py-2 text-sm text-paper-faint">Open {name} on this device</span>}
    <p className="mt-3 text-xs leading-5 text-paper-faint">This confirmation is not a connection check. Verify the correct app and sign in separately; never enter a password into an unexpected page.</p>
  </div>;
}
