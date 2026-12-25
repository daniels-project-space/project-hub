"use client";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { ReactNode, useState } from "react";
import { SettingsProvider } from "@/components/settings-provider";
import { TodosProvider } from "@/lib/todos-client";
import { HubTransportProvider } from "@/lib/hub-react";

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () => new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL!),
  );
  return (
    <ConvexProvider client={client}>
      <TodosProvider>
        <HubTransportProvider><SettingsProvider>{children}</SettingsProvider></HubTransportProvider>
      </TodosProvider>
    </ConvexProvider>
  );
}
