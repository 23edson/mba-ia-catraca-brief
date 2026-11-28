import { type ReactNode, useEffect } from "react";
import type { AuthUser } from "../api";
import { navigate } from "../router";

export type AuthStatus = "loading" | "authenticated" | "anonymous";

interface OrganizerGuardProps {
  status: AuthStatus;
  user: AuthUser | null;
  children: ReactNode;
}

export function OrganizerGuard({ status, user, children }: OrganizerGuardProps) {
  useEffect(() => {
    if (status === "anonymous") {
      navigate("/entrar", true);
    }
  }, [status]);

  // Render nothing while verifying session or redirecting visitors so zero organizer UI flashes.
  if (status === "loading" || status === "anonymous" || !user) {
    return null;
  }

  if (user.role !== "organizer") {
    return (
      <section role="alert">
        <h1>Acesso negado</h1>
        <p>Esta área é restrita a organizadores.</p>
      </section>
    );
  }

  return <>{children}</>;
}
