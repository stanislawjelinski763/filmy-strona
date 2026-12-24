async function hashPassword(password) {
  const msgUint8 = new TextEncoder().encode(password);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const { action, name, nick, password } = body;

    // 1. Logowanie Głównego Admina (hasło ze zmiennych Cloudflare)
    if (action === 'admin_login') {
      if (password === env.ADMIN_PASSWORD) {
        return Response.json({
          ok: true,
          user: { name: 'Administrator', nick: 'ADMIN', isAdmin: true, token: password }
        });
      }
      return new Response("Błędne hasło administratora", { status: 401 });
    }

    // 2. Rejestracja zwykłego użytkownika
    if (action === 'register') {
      if (!name || !nick || !password) {
        return new Response("Wypełnij wszystkie pola", { status: 400 });
      }
      const passHash = await hashPassword(password);
      try {
        await env.DB.prepare("INSERT INTO users (name, nick, password_hash) VALUES (?, ?, ?)")
          .bind(name, nick, passHash)
          .run();
        return Response.json({
          ok: true,
          user: { name, nick, isAdmin: false, token: passHash }
        });
      } catch (e) {
        return new Response("Ten nick jest już zajęty!", { status: 400 });
      }
    }

    // 3. Logowanie użytkownika
    if (action === 'login') {
      const passHash = await hashPassword(password);
      const user = await env.DB.prepare("SELECT name, nick, password_hash FROM users WHERE nick = ?")
        .bind(nick)
        .first();

      if (!user || user.password_hash !== passHash) {
        return new Response("Nieprawidłowy nick lub hasło", { status: 401 });
      }

      return Response.json({
        ok: true,
        user: { name: user.name, nick: user.nick, isAdmin: false, token: passHash }
      });
    }

    return new Response("Nieznana akcja", { status: 400 });
  } catch (err) {
    return new Response(err.message, { status: 500 });
  }
}
