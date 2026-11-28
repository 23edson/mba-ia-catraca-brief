import { type FormEvent, useState } from "react";
import { ApiError, type AuthUser, registerParticipant } from "../api";
import { navigate, onNavigate } from "../router";

interface RegisterPageProps {
  onSuccess: (user: AuthUser) => void;
}

export function RegisterPage({ onSuccess }: RegisterPageProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await registerParticipant(name, email, password);
      onSuccess(user);
      navigate("/");
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Não foi possível criar a conta. Tente novamente.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section>
      <h1>Criar conta</h1>
      <form onSubmit={handleSubmit} noValidate>
        <div>
          <label htmlFor="register-name">Nome</label>
          <input
            id="register-name"
            name="name"
            type="text"
            autoComplete="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="register-email">E-mail</label>
          <input
            id="register-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="register-password">Senha</label>
          <input
            id="register-password"
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={6}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={submitting}>
          {submitting ? "Criando conta..." : "Criar conta"}
        </button>
      </form>
      <p>
        Já tem conta?{" "}
        <a href="/entrar" onClick={onNavigate("/entrar")}>
          Entrar
        </a>
      </p>
    </section>
  );
}
