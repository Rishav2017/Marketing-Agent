import { signIn } from "../actions";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main className="login">
      <div className="brand">markie</div>
      <h1>Sign in</h1>
      {error === "invalid" && <p className="error">Wrong email or password.</p>}
      {error === "no-org" && <p className="error">This account is not a member of any organisation.</p>}
      <form action={signIn} className="stack">
        <label>
          Email
          <input name="email" type="email" required autoComplete="username" />
        </label>
        <label>
          Password
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        <button type="submit">Sign in</button>
      </form>
    </main>
  );
}
