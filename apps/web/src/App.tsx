import { useEffect, useState } from "react";
import {
  type AuthUser,
  getCurrentUser,
  logoutUser,
  setUnauthorizedHandler,
} from "./api";
import { EventManagePage } from "./pages/EventManagePage";
import { LoginPage } from "./pages/LoginPage";
import { OrganizerEventsPage } from "./pages/OrganizerEventsPage";
import { type AuthStatus, OrganizerGuard } from "./pages/OrganizerGuard";
import { RegisterPage } from "./pages/RegisterPage";
import { StorefrontPage } from "./pages/StorefrontPage";
import { navigate, onNavigate, usePathname } from "./router";

export function App() {
  const pathname = usePathname();
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setStatus("anonymous");
    });

    let active = true;
    getCurrentUser()
      .then((current) => {
        if (!active) return;
        if (current) {
          setUser(current);
          setStatus("authenticated");
        } else {
          setUser(null);
          setStatus("anonymous");
        }
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
        setStatus("anonymous");
      });

    return () => {
      active = false;
      setUnauthorizedHandler(null);
    };
  }, []);

  const handleAuthSuccess = (authenticatedUser: AuthUser) => {
    setUser(authenticatedUser);
    setStatus("authenticated");
  };

  const handleLogout = async () => {
    try {
      await logoutUser();
    } finally {
      setUser(null);
      setStatus("anonymous");
      navigate("/");
    }
  };

  const isOrganizerRoute =
    pathname === "/organizador" || pathname.startsWith("/organizador/");

  const manageId = /^\/organizador\/eventos\/([^/]+)\/?$/.exec(pathname)?.[1];

  const renderMain = () => {
    if (pathname === "/entrar") {
      return <LoginPage onSuccess={handleAuthSuccess} />;
    }
    if (pathname === "/cadastro") {
      return <RegisterPage onSuccess={handleAuthSuccess} />;
    }
    if (pathname === "/meus-ingressos") {
      if (status === "loading") return null;
      if (!user) {
        return (
          <section>
            <h1>Meus ingressos</h1>
            <p>
              Faça{" "}
              <a href="/entrar" onClick={onNavigate("/entrar")}>
                login
              </a>{" "}
              para consultar seus ingressos.
            </p>
          </section>
        );
      }
      return (
        <section>
          <h1>Meus ingressos</h1>
          <p>Nenhum ingresso comprado ainda.</p>
        </section>
      );
    }
    if (isOrganizerRoute) {
      return (
        <OrganizerGuard status={status} user={user}>
          {manageId ? <EventManagePage id={manageId} /> : <OrganizerEventsPage />}
        </OrganizerGuard>
      );
    }
    return <StorefrontPage />;
  };

  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: "1rem", fontFamily: "system-ui, sans-serif" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #ddd", paddingBottom: "0.75rem", marginBottom: "1.5rem" }}>
        <a href="/" onClick={onNavigate("/")} style={{ fontWeight: 700, textDecoration: "none", color: "inherit" }}>
          Catraca
        </a>
        <nav aria-label="Navegação principal" style={{ display: "flex", gap: "1rem", alignItems: "center" }}>
          <a href="/" onClick={onNavigate("/")}>
            Vitrine
          </a>
          {status === "authenticated" && user?.role === "participant" && (
            <a href="/meus-ingressos" onClick={onNavigate("/meus-ingressos")}>
              Meus ingressos
            </a>
          )}
          {status === "authenticated" && user?.role === "organizer" && (
            <a href="/organizador" onClick={onNavigate("/organizador")}>
              Área do organizador
            </a>
          )}
          {status === "anonymous" && (
            <>
              <a href="/entrar" onClick={onNavigate("/entrar")}>
                Entrar
              </a>
              <a href="/cadastro" onClick={onNavigate("/cadastro")}>
                Criar conta
              </a>
            </>
          )}
          {status === "authenticated" && (
            <button type="button" onClick={handleLogout}>
              Sair
            </button>
          )}
        </nav>
      </header>
      <main>{renderMain()}</main>
    </div>
  );
}
